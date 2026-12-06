use super::{EXTRA_ACCESS, MAX_OUTPUT, Session};
use serde_json::Value;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

const SIGN_IN: &str =
    "Sign in to Claude Code by running claude auth login in Terminal, then send the message again.";
const CLI_ERROR: &str = "Claude Code could not complete this request. Check your sign-in and account limits in Terminal.";
const UPDATE_CLI: &str = "Claude Code could not complete this request. Update Claude Code and check your sign-in in Terminal.";

pub(super) fn cli_environment(name: &str) -> bool {
    matches!(
        name,
        "HOME"
            | "USER"
            | "LOGNAME"
            | "SHELL"
            | "PATH"
            | "LANG"
            | "TMPDIR"
            | "TMP"
            | "TEMP"
            | "SystemRoot"
            | "USERPROFILE"
            | "APPDATA"
            | "LOCALAPPDATA"
            | "HTTP_PROXY"
            | "HTTPS_PROXY"
            | "NO_PROXY"
            | "ALL_PROXY"
            | "http_proxy"
            | "https_proxy"
            | "no_proxy"
            | "all_proxy"
            | "SSL_CERT_FILE"
            | "SSL_CERT_DIR"
            | "NODE_EXTRA_CA_CERTS"
            | "NODE_USE_SYSTEM_CA"
            | "REQUESTS_CA_BUNDLE"
            | "CLAUDE_CONFIG_DIR"
            | "CLAUDE_CODE_OAUTH_TOKEN"
            | "XDG_CONFIG_HOME"
            | "XDG_CACHE_HOME"
            | "XDG_DATA_HOME"
            | "XDG_RUNTIME_DIR"
    ) || [
        "LC_",
        "ANTHROPIC_",
        "CLAUDE_CODE_USE_",
        "CLAUDE_CODE_CLIENT_",
        "AWS_",
        "GOOGLE_",
        "GCLOUD_",
        "CLOUDSDK_",
        "VERTEX_",
        "AZURE_",
        "FOUNDRY_",
    ]
    .iter()
    .any(|prefix| name.starts_with(prefix))
}

pub(super) fn base_command(program: &Path, work: &Path) -> Result<Command, String> {
    let mut cmd = Command::new(program);
    cmd.env_clear();
    for (name, value) in std::env::vars_os() {
        if name.to_str().is_some_and(cli_environment) {
            cmd.env(name, value);
        }
    }
    let inherited_path = std::env::var_os("PATH").unwrap_or_default();
    let paths = program
        .parent()
        .into_iter()
        .map(Path::to_owned)
        .chain(std::env::split_paths(&inherited_path).filter(|path| path.is_absolute()))
        .chain(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(Into::into));
    let search = std::env::join_paths(paths)
        .map_err(|_| "Cannot prepare the Claude Code executable path.")?;
    cmd.env("PATH", search)
        .env("LANG", "en_US.UTF-8")
        .env("TMPDIR", work)
        .current_dir(work)
        .process_group(0)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    Ok(cmd)
}

fn parse_auth_json(bytes: &[u8]) -> Option<bool> {
    if let Ok(value) = serde_json::from_slice::<Value>(bytes)
        && let Some(logged_in) = value.get("loggedIn").and_then(Value::as_bool)
    {
        return Some(logged_in);
    }
    let text = String::from_utf8_lossy(bytes);
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    if end < start {
        return None;
    }
    serde_json::from_str::<Value>(&text[start..=end])
        .ok()
        .and_then(|value| value.get("loggedIn").and_then(Value::as_bool))
}

pub(super) async fn auth_status(program: &Path, work: &Path) -> (Option<bool>, Option<String>) {
    let Ok(mut cmd) = base_command(program, work) else {
        return (None, Some("Uses Claude Code sign-in".into()));
    };
    cmd.args(["auth", "status", "--json"])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    let Ok(mut session) = Session::spawn(&mut cmd) else {
        return (None, Some("Uses Claude Code sign-in".into()));
    };
    let stdout_task = async {
        let mut out = Vec::new();
        let _ = (&mut session.output)
            .take(16 * 1024)
            .read_to_end(&mut out)
            .await;
        let _ = session.wait_success().await;
        out
    };
    match tokio::time::timeout(Duration::from_secs(3), stdout_task).await {
        Ok(out) => match parse_auth_json(&out) {
            Some(true) => (Some(true), Some("Signed in".into())),
            Some(false) => (
                Some(false),
                Some("Run claude auth login in Terminal".into()),
            ),
            None => (None, Some("Uses Claude Code sign-in".into())),
        },
        Err(_) => (None, Some("Uses Claude Code sign-in".into())),
    }
}

fn looks_like_auth_error(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    [
        "not logged in",
        "please log in",
        "claude auth login",
        "unauthorized",
        "authentication",
        "login",
        "auth",
        "401",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

pub(super) async fn generate(
    program: &Path,
    work: &Path,
    instructions: &str,
    prompt: &str,
    mut progress: impl FnMut(&str),
) -> Result<String, String> {
    let mut cmd = base_command(program, work)?;
    cmd.args([
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--no-session-persistence",
        "--tools",
        "",
        "--strict-mcp-config",
        "--disallowedTools",
        "mcp__*",
        "--disable-slash-commands",
    ]);
    if !instructions.trim().is_empty() {
        cmd.arg("--system-prompt").arg(instructions);
    }
    cmd.stderr(Stdio::piped());
    let mut session = Session::spawn(&mut cmd)?;
    let stderr_handle = session.child.stderr.take().map(|mut stderr| {
        tokio::spawn(async move {
            let mut buf = Vec::new();
            let mut chunk = [0_u8; 8192];
            while let Ok(read) = stderr.read(&mut chunk).await {
                if read == 0 {
                    break;
                }
                let available = 4096_usize.saturating_sub(buf.len());
                buf.extend_from_slice(&chunk[..read.min(available)]);
            }
            buf
        })
    });
    session.write(prompt.as_bytes()).await?;
    drop(session.input.take());

    let mut streamed = String::new();
    let mut assistant_text = String::new();
    let mut result_text = String::new();
    let mut complete = false;

    while let Some(frame) = session.frame().await? {
        match frame["type"].as_str() {
            Some("stream_event") => {
                let event = &frame["event"];
                if event["type"] == "content_block_delta"
                    && event["delta"]["type"] == "text_delta"
                    && let Some(part) = event["delta"]["text"].as_str()
                {
                    if streamed.len().saturating_add(part.len()) > MAX_OUTPUT {
                        return Err("Claude Code exceeded the answer size limit.".into());
                    }
                    streamed.push_str(part);
                    progress(&streamed);
                }
            }
            Some("assistant") => {
                if let Some(items) = frame["message"]["content"].as_array() {
                    for item in items {
                        match item["type"].as_str() {
                            Some("tool_use") => return Err(EXTRA_ACCESS.into()),
                            Some("text") => {
                                if let Some(part) = item["text"].as_str() {
                                    if assistant_text.len().saturating_add(part.len()) > MAX_OUTPUT
                                    {
                                        return Err(
                                            "Claude Code exceeded the answer size limit.".into()
                                        );
                                    }
                                    assistant_text.push_str(part);
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
            Some("result") => {
                if frame["is_error"] == true {
                    let detail = frame["result"]
                        .as_str()
                        .map(str::to_owned)
                        .or_else(|| {
                            frame["errors"].as_array().map(|errors| {
                                errors
                                    .iter()
                                    .filter_map(Value::as_str)
                                    .collect::<Vec<_>>()
                                    .join(" ")
                            })
                        })
                        .unwrap_or_default();
                    return Err(if looks_like_auth_error(&detail) {
                        SIGN_IN
                    } else {
                        CLI_ERROR
                    }
                    .into());
                }
                if let Some(text) = frame["result"].as_str() {
                    if text.len() > MAX_OUTPUT {
                        return Err("Claude Code exceeded the answer size limit.".into());
                    }
                    result_text = text.to_owned();
                }
                complete = true;
            }
            _ => {}
        }
    }

    let ok = session.wait_success().await;
    let stderr_bytes = match stderr_handle {
        Some(handle) => handle.await.unwrap_or_default(),
        None => Vec::new(),
    };
    if !complete || !ok {
        let stderr_text = String::from_utf8_lossy(&stderr_bytes);
        return Err(if looks_like_auth_error(&stderr_text) {
            SIGN_IN
        } else {
            UPDATE_CLI
        }
        .into());
    }

    let answer = if !streamed.trim().is_empty() {
        streamed
    } else if !result_text.trim().is_empty() {
        progress(&result_text);
        result_text
    } else if !assistant_text.trim().is_empty() {
        progress(&assistant_text);
        assistant_text
    } else {
        return Err(CLI_ERROR.into());
    };
    Ok(answer)
}
