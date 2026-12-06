use crate::assistant::Cancellation;
use serde_json::Value;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

mod claude;
mod codex;
mod gemini;
#[cfg(test)]
mod tests;

const MAX_FRAME: usize = 512 * 1024;
const MAX_INPUT: usize = 1024 * 1024;
const MAX_OUTPUT: usize = 256 * 1024;
const PROTOCOL_ERROR: &str =
    "The installed assistant returned an unexpected response. Update its CLI and try again.";
const EXTRA_ACCESS: &str =
    "The installed assistant requested tools outside this text-only chat. The request was stopped.";

fn executable(path: &Path) -> bool {
    std::fs::metadata(path)
        .is_ok_and(|info| info.is_file() && info.permissions().mode() & 0o111 != 0)
}

fn node_bins(user: &Path) -> Vec<PathBuf> {
    let mut installed = Vec::new();
    for (root, suffix) in [
        (".nvm/versions/node", "bin"),
        (".local/share/fnm/node-versions", "installation/bin"),
        (
            "Library/Application Support/fnm/node-versions",
            "installation/bin",
        ),
        (".asdf/installs/nodejs", "bin"),
        (".local/share/mise/installs/node", "bin"),
    ] {
        let Ok(entries) = std::fs::read_dir(user.join(root)) else {
            continue;
        };
        for entry in entries.take(256).flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let parts = name.trim_start_matches('v').split('.').collect::<Vec<_>>();
            if let [major, minor, patch] = parts.as_slice()
                && let (Ok(major), Ok(minor), Ok(patch)) = (
                    major.parse::<u32>(),
                    minor.parse::<u32>(),
                    patch.parse::<u32>(),
                )
            {
                installed.push(((major, minor, patch), entry.path().join(suffix)));
            }
        }
    }
    installed.sort_by_key(|(version, _)| std::cmp::Reverse(*version));
    installed.into_iter().map(|(_, path)| path).collect()
}

pub(crate) fn detect(provider: &str) -> Option<PathBuf> {
    let names: &[&str] = match provider {
        "codex" => &["codex"],
        "gemini" => &["agy", "antigravity"],
        "claude" => &["claude"],
        _ => return None,
    };
    let user = std::env::home_dir();
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(user) = &user {
        for suffix in [
            ".local/bin",
            ".antigravity/antigravity-cli/bin",
            ".volta/bin",
            ".npm-global/bin",
            ".local/share/pnpm",
        ] {
            dirs.push(user.join(suffix));
        }
    }
    if let Some(user) = &user {
        dirs.extend(node_bins(user));
    }
    if provider == "codex" {
        for path in [
            "/Applications/Codex.app/Contents/Resources",
            "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS",
        ] {
            dirs.push(PathBuf::from(path));
        }
    }
    dirs.iter()
        .flat_map(|dir| names.iter().map(|name| dir.join(name)))
        .find(|path| executable(path))
}

fn command(program: &Path, work: &Path) -> Result<Command, String> {
    let bin = program
        .parent()
        .ok_or("Cannot locate the assistant executable.")?;
    let search = std::env::join_paths([
        bin,
        Path::new("/opt/homebrew/bin"),
        Path::new("/usr/local/bin"),
        Path::new("/usr/bin"),
        Path::new("/bin"),
    ])
    .map_err(|_| "Cannot prepare the assistant executable path.")?;
    let mut cmd = Command::new(program);
    cmd.env_clear()
        .env("PATH", search)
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

struct Session {
    child: Child,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
    group: nix::unistd::Pid,
    bytes: usize,
    reaped: bool,
}

impl Drop for Session {
    fn drop(&mut self) {
        if !self.reaped && !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = nix::sys::signal::killpg(self.group, nix::sys::signal::Signal::SIGKILL);
        }
    }
}

impl Session {
    fn spawn(command: &mut Command) -> Result<Self, String> {
        let mut child = command
            .spawn()
            .map_err(|_| "Could not start the installed assistant. Check its installation.")?;
        let group = nix::unistd::Pid::from_raw(
            i32::try_from(child.id().ok_or(PROTOCOL_ERROR)?).map_err(|_| PROTOCOL_ERROR)?,
        );
        let input = child.stdin.take();
        let output = BufReader::new(child.stdout.take().ok_or(PROTOCOL_ERROR)?);
        Ok(Self {
            child,
            input,
            output,
            group,
            bytes: 0,
            reaped: false,
        })
    }

    async fn wait_success(&mut self) -> bool {
        let status = self.child.wait().await;
        if status.is_ok() {
            self.reaped = true;
        }
        status.is_ok_and(|status| status.success())
    }

    async fn write(&mut self, data: &[u8]) -> Result<(), String> {
        let pipe = self.input.as_mut().ok_or(PROTOCOL_ERROR)?;
        pipe.write_all(data).await.map_err(|_| PROTOCOL_ERROR)?;
        pipe.flush().await.map_err(|_| PROTOCOL_ERROR.into())
    }

    async fn frame(&mut self) -> Result<Option<Value>, String> {
        let mut line = Vec::new();
        let count = (&mut self.output)
            .take((MAX_FRAME + 1) as u64)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| PROTOCOL_ERROR)?;
        if count == 0 {
            return Ok(None);
        }
        self.bytes += count;
        if count > MAX_FRAME || self.bytes > 4 * MAX_FRAME {
            return Err("The installed assistant exceeded the response size limit.".into());
        }
        serde_json::from_slice(&line)
            .map(Some)
            .map_err(|_| PROTOCOL_ERROR.into())
    }
}

pub(super) fn private_chat_workspace() -> Result<tempfile::TempDir, String> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("birdsql-chat-");
    #[cfg(unix)]
    builder.permissions(std::fs::Permissions::from_mode(0o700));
    builder
        .tempdir()
        .map_err(|_| "Cannot prepare a private assistant workspace.".to_string())
}

pub(crate) async fn generate(
    provider: &str,
    instructions: &str,
    prompt: &str,
    canceled: &Cancellation,
    progress: impl FnMut(&str),
) -> Result<String, String> {
    canceled.check()?;
    if instructions.len().saturating_add(prompt.len()) > MAX_INPUT {
        return Err("The selected context is too large for this assistant.".into());
    }
    if !matches!(provider, "codex" | "gemini" | "claude") {
        return Err("Choose Claude Code, Codex, or Google Antigravity for installed chat.".into());
    }
    let program = detect(provider)
        .ok_or("Install the selected assistant’s command-line tool and sign in from Terminal.")?;
    let work = private_chat_workspace()?;
    let run = async {
        match provider {
            "codex" => codex::generate(&program, work.path(), instructions, prompt, progress).await,
            "claude" => {
                claude::generate(&program, work.path(), instructions, prompt, progress).await
            }
            _ => gemini::generate(&program, work.path(), instructions, prompt, progress).await,
        }
    };
    tokio::select! {
        biased;
        _ = canceled.wake.notified() => Err("Operation canceled.".into()),
        _ = tokio::time::sleep(Duration::from_secs(180)) => Err("The installed assistant timed out.".into()),
        result = run => { canceled.check()?; result }
    }
}

pub(crate) async fn check_auth(provider: &str, program: &Path) -> (Option<bool>, Option<String>) {
    let mut builder = tempfile::Builder::new();
    builder.prefix("birdsql-auth-");
    #[cfg(unix)]
    builder.permissions(std::fs::Permissions::from_mode(0o700));
    let Ok(work) = builder.tempdir() else {
        return (None, None);
    };
    match provider {
        "claude" => claude::auth_status(program, work.path()).await,
        "codex" => codex::auth_status(program, work.path()).await,
        "gemini" => (None, Some("Uses agy Terminal sign-in".into())),
        _ => (None, None),
    }
}
