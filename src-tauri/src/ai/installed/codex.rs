use super::{EXTRA_ACCESS, MAX_OUTPUT, PROTOCOL_ERROR, Session, command};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

type ProbeCacheKey = (PathBuf, u64, Option<SystemTime>);
static PROBE_CACHE: OnceLock<Mutex<HashMap<ProbeCacheKey, Vec<String>>>> = OnceLock::new();

const SIGN_IN: &str =
    "Sign in with ChatGPT using codex login in Terminal, then send the message again.";
const UPGRADE: &str = "Codex could not complete the text-only request. Update the Codex CLI and check your ChatGPT access and quota.";

fn base(program: &Path, work: &Path) -> Result<Command, String> {
    let mut cmd = command(program, work)?;
    let user = std::env::home_dir().ok_or("Cannot locate your Codex sign-in.")?;
    let store = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| user.join(".codex"));
    if !store.is_absolute() {
        return Err("Use an absolute CODEX_HOME for your Codex installation.".into());
    }
    cmd.env("HOME", user).env("CODEX_HOME", store);
    Ok(cmd)
}

async fn signed_in(program: &Path, work: &Path) -> Result<(), String> {
    let mut cmd = base(program, work)?;
    cmd.args(["login", "status"]).stderr(Stdio::piped());
    let mut session = Session::spawn(&mut cmd)?;
    drop(session.input.take());
    let mut status = Vec::new();
    session
        .child
        .stderr
        .take()
        .ok_or(PROTOCOL_ERROR)?
        .take(8192)
        .read_to_end(&mut status)
        .await
        .map_err(|_| SIGN_IN)?;
    if status.len() >= 8192
        || !session.wait_success().await
        || !String::from_utf8_lossy(&status).lines().any(|line| {
            matches!(
                line.trim(),
                "Logged in using ChatGPT" | "Logged in with ChatGPT"
            )
        })
    {
        return Err(SIGN_IN.into());
    }
    Ok(())
}

pub(super) async fn auth_status(program: &Path, work: &Path) -> (Option<bool>, Option<String>) {
    match tokio::time::timeout(Duration::from_secs(3), signed_in(program, work)).await {
        Ok(Ok(())) => (Some(true), Some("Signed in with ChatGPT".into())),
        Ok(Err(_)) => (Some(false), Some("Run codex login in Terminal".into())),
        Err(_) => (None, Some("Uses codex login in Terminal".into())),
    }
}

const SETTINGS: &[&str] = &[
    r#"approval_policy="never""#,
    r#"default_permissions="birdsql""#,
    r#"permissions.birdsql.filesystem={":root"="deny"}"#,
    "permissions.birdsql.network.enabled=false",
    r#"model_provider="openai""#,
    r#"chatgpt_base_url="https://chatgpt.com/backend-api/""#,
    r#"web_search="disabled""#,
    "project_doc_max_bytes=0",
    r#"instructions="Use only the text provided by BirdSQL.""#,
    "tools.experimental_request_user_input.enabled=false",
    "skills.include_instructions=false",
    "skills.bundled.enabled=false",
    "agents.enabled=false",
    r#"shell_environment_policy.inherit="none""#,
    "analytics.enabled=false",
    r#"otel.exporter="none""#,
    r#"otel.trace_exporter="none""#,
    r#"otel.metrics_exporter="none""#,
];
const OPTIONAL_FEATURES: &[&str] = &[
    "goals",
    "apps",
    "plugins",
    "hooks",
    "shell_tool",
    "unified_exec",
    "computer_use",
    "browser_use",
    "in_app_browser",
    "view_image",
    "image_generation",
    "skill_search",
    "skill_mcp_dependency_install",
    "workspace_dependencies",
    "memories",
    "multi_agent_v2",
    "code_mode",
    "system_proxy_fallback",
    "in_app_local_automation",
];

fn configure(cmd: &mut Command) {
    for setting in SETTINGS {
        cmd.arg("-c").arg(setting);
    }
}

async fn inspect(cmd: &mut Command) -> Result<String, String> {
    let mut session = Session::spawn(cmd)?;
    drop(session.input.take());
    let mut out = Vec::new();
    (&mut session.output)
        .take(128 * 1024 + 1)
        .read_to_end(&mut out)
        .await
        .map_err(|_| UPGRADE)?;
    if out.len() > 128 * 1024 || !session.wait_success().await {
        return Err(UPGRADE.into());
    }
    String::from_utf8(out).map_err(|_| UPGRADE.into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Startup {
    config_requirements: RequirementsEnvelope,
}

#[derive(Deserialize)]
struct RequirementsEnvelope {
    requirements: Option<Requirements>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Requirements {
    feature_requirements: Option<BTreeMap<String, bool>>,
    model_provider: Option<String>,
    model_providers: Option<BTreeMap<String, ProviderRequirements>>,
    default_permissions: Option<String>,
    allowed_permission_profiles: Option<BTreeMap<String, bool>>,
    allowed_approval_policies: Option<Vec<serde_json::Value>>,
    chatgpt_base_url: Option<String>,
    otel: Option<TelemetryRequirements>,
}

#[derive(Deserialize)]
struct ProviderRequirements {
    base_url: Option<String>,
}

#[derive(Deserialize)]
struct TelemetryRequirements {
    log_user_prompt: Option<bool>,
    log_agent_responses: Option<bool>,
}

pub(super) fn check_requirements(envelope: &str) -> Result<(), String> {
    let startup: Startup = serde_json::from_str(envelope).map_err(|_| UPGRADE)?;
    let Some(policy) = startup.config_requirements.requirements else {
        return Ok(());
    };
    let forces_tools = policy.feature_requirements.as_ref().is_some_and(|flags| {
        OPTIONAL_FEATURES
            .iter()
            .any(|key| flags.get(*key) == Some(&true))
    });
    let alternate_provider = policy
        .model_provider
        .as_deref()
        .is_some_and(|p| p != "openai")
        || policy
            .chatgpt_base_url
            .as_deref()
            .is_some_and(|u| u.trim_end_matches('/') != "https://chatgpt.com/backend-api")
        || policy
            .model_providers
            .as_ref()
            .and_then(|p| p.get("openai"))
            .and_then(|p| p.base_url.as_deref())
            .is_some_and(|u| {
                !matches!(
                    u.trim_end_matches('/'),
                    "https://chatgpt.com/backend-api/codex" | "https://api.openai.com/v1"
                )
            });
    let incompatible_permissions = policy
        .default_permissions
        .as_deref()
        .is_some_and(|p| p != "birdsql")
        || policy
            .allowed_permission_profiles
            .as_ref()
            .is_some_and(|p| p.get("birdsql") != Some(&true))
        || policy
            .allowed_approval_policies
            .as_ref()
            .is_some_and(|p| !p.iter().any(|v| v == "never"));
    let records_text = policy
        .otel
        .is_some_and(|o| o.log_user_prompt == Some(true) || o.log_agent_responses == Some(true));
    if forces_tools || alternate_provider || incompatible_permissions || records_text {
        return Err("Your organization’s Codex policy conflicts with BirdSQL’s text-only chat settings. Use a provider approved by your administrator.".into());
    }
    Ok(())
}

fn cache_key(program: &Path) -> Option<ProbeCacheKey> {
    let meta = std::fs::metadata(program).ok()?;
    Some((program.to_path_buf(), meta.len(), meta.modified().ok()))
}

async fn exec(program: &Path, work: &Path) -> Result<Command, String> {
    let key = cache_key(program);
    let cached = key.as_ref().and_then(|key| {
        PROBE_CACHE
            .get()
            .and_then(|cache| cache.lock().ok())
            .and_then(|cache| cache.get(key).cloned())
    });
    let mut account_policy = base(program, work)?;
    account_policy.args(["app-server", "--print-startup-config"]);
    let (disabled_features, summary) = if let Some(features) = cached {
        (features, inspect(&mut account_policy).await?)
    } else {
        let probe_dir = work.join("compatibility");
        std::fs::create_dir(&probe_dir).map_err(|_| UPGRADE)?;
        let probe = || -> Result<Command, String> {
            let mut cmd = command(program, &probe_dir)?;
            cmd.env("HOME", &probe_dir).env("CODEX_HOME", &probe_dir);
            Ok(cmd)
        };
        let mut help = probe()?;
        help.args(["exec", "--help"]);
        let mut inventory = probe()?;
        inventory.args(["features", "list"]);
        let mut config_probe = probe()?;
        config_probe.args(["app-server", "--strict-config", "--print-startup-config"]);
        configure(&mut config_probe);
        let (help, inventory, _, summary) = tokio::try_join!(
            inspect(&mut help),
            inspect(&mut inventory),
            inspect(&mut config_probe),
            inspect(&mut account_policy)
        )?;
        if ![
            "--strict-config",
            "--ignore-user-config",
            "--ignore-rules",
            "--ephemeral",
            "--json",
        ]
        .iter()
        .all(|flag| help.contains(flag))
            || !inventory
                .lines()
                .any(|line| line.split_whitespace().next() == Some("shell_tool"))
        {
            return Err(
                "Update Codex CLI. This version cannot enforce BirdSQL’s text-only settings."
                    .into(),
            );
        }
        let features: Vec<String> = OPTIONAL_FEATURES
            .iter()
            .filter(|feature| {
                inventory
                    .lines()
                    .any(|line| line.split_whitespace().next() == Some(**feature))
            })
            .map(|feature| (*feature).to_owned())
            .collect();
        if let Some(key) = key {
            let cache = PROBE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
            if let Ok(mut guard) = cache.lock() {
                guard.insert(key, features.clone());
            }
        }
        (features, summary)
    };
    check_requirements(&summary)?;
    let mut cmd = base(program, work)?;
    cmd.args([
        "exec",
        "--strict-config",
        "--ignore-user-config",
        "--ignore-rules",
        "--ephemeral",
        "--skip-git-repo-check",
        "--json",
        "--color",
        "never",
    ]);
    configure(&mut cmd);
    for feature in &disabled_features {
        cmd.arg("--disable").arg(feature);
    }
    cmd.arg("-");
    Ok(cmd)
}

pub(super) async fn generate(
    program: &Path,
    work: &Path,
    instructions: &str,
    prompt: &str,
    mut progress: impl FnMut(&str),
) -> Result<String, String> {
    signed_in(program, work).await?;
    let mut cmd = exec(program, work).await?;
    let mut session = Session::spawn(&mut cmd)?;
    session
        .write(format!("{instructions}\n\n{prompt}").as_bytes())
        .await?;
    drop(session.input.take());
    let mut answer = None;
    let mut complete = false;
    while let Some(frame) = session.frame().await? {
        match frame["type"].as_str() {
            Some("thread.started" | "turn.started") => {}
            Some("item.started" | "item.updated" | "item.completed") => {
                match frame["item"]["type"].as_str() {
                    Some("agent_message") => {
                        if let Some(text) = frame["item"]["text"].as_str() {
                            if text.len() > MAX_OUTPUT {
                                return Err("Codex exceeded the answer size limit.".into());
                            }
                            if frame["type"] == "item.completed" {
                                answer = Some(text.to_owned());
                            } else if !text.is_empty() {
                                progress(text);
                            }
                        } else if frame["type"] == "item.completed" {
                            return Err(PROTOCOL_ERROR.into());
                        }
                    }
                    Some("reasoning") => {}
                    _ => return Err(EXTRA_ACCESS.into()),
                }
            }
            Some("turn.completed") => complete = true,
            Some("turn.failed" | "error") => return Err(UPGRADE.into()),
            Some(_) => {}
            None => return Err(PROTOCOL_ERROR.into()),
        }
    }
    if !complete || !session.wait_success().await {
        return Err(UPGRADE.into());
    }
    let answer = answer.filter(|v| !v.trim().is_empty()).ok_or(UPGRADE)?;
    progress(&answer);
    Ok(answer)
}
