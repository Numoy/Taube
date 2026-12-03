use super::{EXTRA_ACCESS, MAX_OUTPUT, PROTOCOL_ERROR, Session, command};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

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
        || !session.child.wait().await.is_ok_and(|s| s.success())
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
    if out.len() > 128 * 1024 || !session.child.wait().await.is_ok_and(|s| s.success()) {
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

async fn exec(program: &Path, work: &Path) -> Result<Command, String> {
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
    let mut account_policy = base(program, work)?;
    account_policy.args(["app-server", "--print-startup-config"]);
    let (help, inventory, _, summary) = tokio::try_join!(
        inspect(&mut help),
        inspect(&mut inventory),
        inspect(&mut config_probe),
        inspect(&mut account_policy)
    )?;
    check_requirements(&summary)?;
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
            "Update Codex CLI. This version cannot enforce BirdSQL’s text-only settings.".into(),
        );
    }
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
    for feature in OPTIONAL_FEATURES {
        if inventory
            .lines()
            .any(|line| line.split_whitespace().next() == Some(*feature))
        {
            cmd.arg("--disable").arg(feature);
        }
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
    let mut session = Session::spawn(&mut exec(program, work).await?)?;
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
                    Some("agent_message") if frame["type"] == "item.completed" => {
                        let text = frame["item"]["text"].as_str().ok_or(PROTOCOL_ERROR)?;
                        if text.len() > MAX_OUTPUT {
                            return Err("Codex exceeded the answer size limit.".into());
                        }
                        answer = Some(text.to_owned());
                    }
                    Some("agent_message" | "reasoning") => {}
                    _ => return Err(EXTRA_ACCESS.into()),
                }
            }
            Some("turn.completed") => complete = true,
            Some("turn.failed" | "error") => return Err(UPGRADE.into()),
            _ => return Err(PROTOCOL_ERROR.into()),
        }
    }
    if !complete || !session.child.wait().await.is_ok_and(|s| s.success()) {
        return Err(UPGRADE.into());
    }
    let answer = answer.filter(|v| !v.trim().is_empty()).ok_or(UPGRADE)?;
    progress(&answer);
    Ok(answer)
}
