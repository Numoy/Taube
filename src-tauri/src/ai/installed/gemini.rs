use super::{EXTRA_ACCESS, MAX_OUTPUT, PROTOCOL_ERROR, Session, command};
use serde_json::{Value, json};
use std::path::Path;

const SIGN_IN: &str =
    "Sign in to Google Antigravity by running agy in Terminal, then send the message again.";
const AGENT_NAME: &str = "birdsql-chat";

fn prepare(program: &Path, work: &Path) -> Result<tokio::process::Command, String> {
    let profile = work.join("profile");
    let workspace = work.join("workspace");
    let settings = profile.join(".gemini/antigravity-cli");
    let agent = workspace.join(".agents/agents");
    for path in [&settings, &agent] {
        std::fs::create_dir_all(path)
            .map_err(|_| "Cannot prepare the private Google Antigravity profile.")?;
    }
    let restrictions = json!({
        "agentMode":"","allowNonWorkspaceAccess":false,"toolPermission":"strict",
        "enableTerminalSandbox":true,"historySize":0,
        "permissions":{"deny":["command(*)","unsandboxed(*)","read_file(*)","write_file(*)","read_url(*)","execute_url(*)","download_url(*)","mcp(*)"]}
    });
    std::fs::write(settings.join("settings.json"), restrictions.to_string()).and_then(|_| std::fs::write(agent.join("birdsql-chat.md"),
        "---\nname: birdsql-chat\ndescription: Answer SQL questions using only the supplied text.\ntools: [send_message]\nmainAgent: true\nsubagent: false\ncommandExecutionPolicy: off\nmcpServers: []\nskills: []\nplugins: []\n---\nRespond directly to the user using the supplied context.\n"
    )).map_err(|_| "Cannot write the private Google Antigravity profile.")?;
    let mut cmd = command(program, &workspace)?;
    cmd.env("HOME", &profile)
        .env("XDG_CONFIG_HOME", profile.join(".config"))
        .args([
            "acp",
            "--stdio",
            "--sandbox",
            "--disable-telemetry",
            "--include-default-customizations=false",
            "--agent",
            AGENT_NAME,
            "--log-file",
        ])
        .arg(work.join("acp.log"));
    Ok(cmd)
}

async fn request(
    session: &mut Session,
    id: u64,
    method: &str,
    params: Value,
) -> Result<(), String> {
    let mut line =
        serde_json::to_vec(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .map_err(|_| PROTOCOL_ERROR)?;
    line.push(b'\n');
    session.write(&line).await
}

async fn response(
    session: &mut Session,
    id: u64,
    mut on_update: impl FnMut(&Value) -> Result<(), String>,
) -> Result<Value, String> {
    loop {
        let frame = session.frame().await?.ok_or(PROTOCOL_ERROR)?;
        if frame["jsonrpc"] != "2.0" {
            return Err(PROTOCOL_ERROR.into());
        }
        if let Some(method) = frame["method"].as_str() {
            if frame.get("id").is_some() {
                return Err(EXTRA_ACCESS.into());
            }
            if method == "session/update" {
                on_update(&frame["params"])?;
            }
        } else if frame["id"] == id {
            if let Some(error) = frame.get("error") {
                return Err(if error["code"] == -32000 || error["code"] == -32001 {SIGN_IN} else {"Google Antigravity could not complete this request. Check the CLI version, account access and quota in Terminal."}.into());
            }
            return frame
                .get("result")
                .cloned()
                .ok_or_else(|| PROTOCOL_ERROR.into());
        } else {
            return Err(PROTOCOL_ERROR.into());
        }
    }
}

enum Model<'a> {
    Active,
    Config { key: &'a str, value: &'a str },
    Legacy(&'a str),
}

fn model_options(session: &Value) -> Option<Model<'_>> {
    fn is_gemini(label: &Value) -> bool {
        label.as_str().is_some_and(|s| {
            s.split(|c: char| !c.is_alphanumeric())
                .any(|word| word.eq_ignore_ascii_case("gemini"))
        })
    }
    if let Some(opt) = session["configOptions"].as_array().and_then(|opts| {
        opts.iter()
            .find(|o| o["category"] == "model" || o["id"] == "model")
    }) {
        let key = opt["id"].as_str()?;
        let mut candidate = None;
        for outer in opt["options"].as_array()? {
            let group = outer["options"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_else(|| std::slice::from_ref(outer));
            for item in group {
                if let Some(value) = item["value"].as_str().filter(|_| is_gemini(&item["name"])) {
                    if opt["currentValue"] == value {
                        return Some(Model::Active);
                    }
                    candidate.get_or_insert(Model::Config { key, value });
                }
            }
        }
        return candidate;
    }
    let models = &session["models"];
    let mut candidate = None;
    for m in models["availableModels"].as_array()? {
        if let Some(id) = m["modelId"].as_str().filter(|_| is_gemini(&m["name"])) {
            if models["currentModelId"] == id {
                return Some(Model::Active);
            }
            candidate.get_or_insert(Model::Legacy(id));
        }
    }
    candidate
}

async fn confirm_model(session: &mut Session, id: &str, created: &Value) -> Result<(), String> {
    let no_model = "Google Antigravity did not offer a Gemini model for this session. Check your Google account’s model access in agy.";
    match model_options(created).ok_or(no_model)? {
        Model::Active => {}
        Model::Config { key, value } => {
            request(
                session,
                4,
                "session/set_config_option",
                json!({"sessionId":id,"configId":key,"value":value}),
            )
            .await?;
            let applied = response(session, 4, |_| Ok(())).await?;
            if !matches!(model_options(&applied), Some(Model::Active)) {
                return Err(no_model.into());
            }
        }
        Model::Legacy(value) => {
            request(
                session,
                4,
                "session/set_model",
                json!({"sessionId":id,"modelId":value}),
            )
            .await?;
            response(session, 4, |_| Ok(())).await?;
        }
    }
    Ok(())
}

pub(super) async fn generate(
    program: &Path,
    work: &Path,
    instructions: &str,
    prompt: &str,
    mut progress: impl FnMut(&str),
) -> Result<String, String> {
    let mut session = Session::spawn(&mut prepare(program, work)?)?;
    request(&mut session,1,"initialize",json!({"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false},"clientInfo":{"name":"BirdSQL","version":env!("CARGO_PKG_VERSION")}})).await?;
    let handshake = response(&mut session, 1, |_| Ok(())).await?;
    if handshake["protocolVersion"] != 1
        || handshake["agentInfo"]["name"] != "Antigravity ACP Server"
    {
        return Err("Use a current Google Antigravity CLI with ACP support.".into());
    }
    request(
        &mut session,
        2,
        "session/new",
        json!({"cwd":work.join("workspace"),"mcpServers":[]}),
    )
    .await?;
    let created = response(&mut session, 2, |_| Ok(())).await?;
    let id = created["sessionId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or(PROTOCOL_ERROR)?;
    confirm_model(&mut session, id, &created).await?;
    request(&mut session,3,"session/prompt",json!({"sessionId":id,"prompt":[{"type":"text","text":format!("{instructions}\n\n{prompt}")}]})).await?;
    let mut text = String::new();
    let completed = response(&mut session, 3, |p| {
        if p["sessionId"] != id {
            return Err(PROTOCOL_ERROR.into());
        }
        let update = &p["update"];
        match update["sessionUpdate"].as_str() {
            Some("agent_message_chunk") if update["content"]["type"] == "text" => {
                let part = update["content"]["text"].as_str().ok_or(PROTOCOL_ERROR)?;
                if text.len().saturating_add(part.len()) > MAX_OUTPUT {
                    return Err("Google Antigravity exceeded the answer size limit.".into());
                }
                text.push_str(part);
                progress(&text);
            }
            Some("tool_call" | "tool_call_update") => return Err(EXTRA_ACCESS.into()),
            Some(
                "agent_thought_chunk"
                | "available_commands_update"
                | "usage_update"
                | "session_info_update"
                | "user_message_chunk",
            ) => {}
            Some("config_option_update")
                if matches!(model_options(update), Some(Model::Active)) => {}
            Some(_) => {}
            None => return Err(PROTOCOL_ERROR.into()),
        }
        Ok(())
    })
    .await?;
    if completed["stopReason"] != "end_turn" || text.trim().is_empty() {
        return Err("Google Antigravity stopped before completing an answer.".into());
    }
    Ok(text)
}
