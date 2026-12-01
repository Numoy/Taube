use super::*;
use nix::sys::signal::kill;
use nix::unistd::Pid;
use std::os::unix::fs::PermissionsExt;

const QUESTION: &str = "Inspect the synthetic rank history: SELECT 'rank';";

fn fixture(dir: &Path, text: &str) -> PathBuf {
    let path = dir.join("assistant-fixture");
    std::fs::write(&path, text).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    path
}

#[tokio::test]
async fn codex_uses_stdin_and_only_returns_a_completed_agent_message() {
    let dir = tempfile::tempdir().unwrap();
    let exe = fixture(
        dir.path(),
        r#"#!/bin/sh
if [ "$1" = login ]; then
    echo "Logged in using ChatGPT" >&2
    exit 0
fi
case "$*" in
    "exec --help") echo "--strict-config --ignore-user-config --ignore-rules --ephemeral --json"; exit 0 ;;
    *"features list") echo "shell_tool stable true"; exit 0 ;;
    "app-server "*) echo '{"configRequirements":{"requirements":null}}'; exit 0 ;;
esac
case "$*" in *"synthetic rank"*) exit 4 ;; esac
for flag in --ephemeral --ignore-user-config --ignore-rules --strict-config; do
    case " $* " in *" $flag "*) ;; *) exit 5 ;; esac
done
/bin/cat > received
echo '{"type":"thread.started","thread_id":"fixture"}'
echo '{"type":"turn.started"}'
echo '{"type":"item.completed","item":{"type":"reasoning","text":"internal"}}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"SELECT 1;"}}'
echo '{"type":"turn.completed","usage":{}}'
"#,
    );
    let mut streamed = String::new();
    let result = codex::generate(&exe, dir.path(), "Use this context", QUESTION, |t| {
        streamed.push_str(t)
    })
    .await
    .unwrap();
    assert_eq!(streamed, "SELECT 1;");
    assert_eq!(result, streamed);
    assert_eq!(
        std::fs::read_to_string(dir.path().join("received")).unwrap(),
        format!("Use this context\n\n{QUESTION}")
    );
}

#[tokio::test]
async fn codex_checks_login_before_delivering_the_question() {
    let dir = tempfile::tempdir().unwrap();
    let exe = fixture(
        dir.path(),
        r#"#!/bin/sh
if [ "$1" = login ]; then
    echo "API key configured - synthetic" >&2
    exit 0
fi
/bin/cat > received
"#,
    );
    let err = codex::generate(&exe, dir.path(), "", QUESTION, |_| {})
        .await
        .unwrap_err();
    assert!(err.contains("codex login"));
    assert!(!dir.path().join("received").exists());
}

const GOOGLE: &str = r#"#!/usr/bin/env python3
import json, os, pathlib, sys
root = pathlib.Path(__file__).parent
scenario = (root / "scenario").read_text()
def request(method):
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    message = json.loads(line)
    assert message["method"] == method
    return message
def send(data):
    print(json.dumps({"jsonrpc":"2.0", **data}), flush=True)
def result(message, data):
    send({"id":message["id"], "result":data})
assert "--include-default-customizations=false" in sys.argv
assert "--sandbox" in sys.argv and "--dangerously-skip-permissions" not in sys.argv
assert "SELECT" not in str(sys.argv)
settings = json.loads((pathlib.Path(os.environ["HOME"])/".gemini/antigravity-cli/settings.json").read_text())
assert "command(*)" in settings["permissions"]["deny"] and settings["toolPermission"] == "strict"
init = request("initialize")
assert init["params"]["clientCapabilities"]["terminal"] is False
result(init,{"protocolVersion":1,"agentInfo":{"name":"Antigravity ACP Server"}})
session = request("session/new")
assert session["params"]["mcpServers"] == []
label = "Unrelated model" if scenario in ("wrong model","switch") else "Gemini Flash"
options = [{"value":"m1","name":label}]
if scenario == "switch":
    options.append({"value":"gem","name":"Gemini Pro"})
result(session,{"sessionId":"fixture","configOptions":[{"id":"model","currentValue":"m1","options":options}]})
if scenario == "switch":
    switch=request("session/set_config_option")
    assert switch["params"]["value"] == "gem"
    result(switch,{"configOptions":[{"id":"model","currentValue":"gem","options":options}]})
chat = request("session/prompt")
(root/"received").write_text(chat["params"]["prompt"][0]["text"])
if scenario == "permission":
    send({"id":100,"method":"session/request_permission","params":{}})
elif scenario == "oversized":
    print("x" * 550000,flush=True)
else:
    for text in ["SELECT ", "1;"]:
        send({"method":"session/update","params":{"sessionId":"fixture","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}}})
    result(chat,{"stopReason":"end_turn"})
"#;

#[tokio::test]
async fn google_negotiates_a_gemini_model_and_streams_only_the_assistant_answer() {
    for scenario in ["normal", "switch", "wrong model", "permission", "oversized"] {
        let dir = tempfile::tempdir().unwrap();
        let exe = fixture(dir.path(), GOOGLE);
        std::fs::write(dir.path().join("scenario"), scenario).unwrap();
        let mut streamed = Vec::new();
        let result = gemini::generate(&exe, dir.path(), "SQL only", QUESTION, |text| {
            streamed.push(text.to_string())
        })
        .await;
        if matches!(scenario, "normal" | "switch") {
            assert_eq!(result.unwrap(), "SELECT 1;");
            assert_eq!(streamed, ["SELECT ", "SELECT 1;"]);
            assert_eq!(
                std::fs::read_to_string(dir.path().join("received")).unwrap(),
                format!("SQL only\n\n{QUESTION}")
            );
        } else {
            let err = result.unwrap_err();
            assert!(streamed.is_empty());
            match scenario {
                "wrong model" => {
                    assert!(err.contains("Gemini model"));
                    assert!(!dir.path().join("received").exists());
                }
                "permission" => assert_eq!(err, EXTRA_ACCESS),
                "oversized" => assert!(err.contains("size limit")),
                _ => unreachable!(),
            }
        }
    }
}

#[tokio::test]
async fn dropping_a_session_also_terminates_its_subprocess() {
    let dir = tempfile::tempdir().unwrap();
    let exe = fixture(
        dir.path(),
        "#!/bin/sh\n/bin/sleep 120 &\necho \"$!\"\nwait\n",
    );
    let mut session = Session::spawn(&mut command(&exe, dir.path()).unwrap()).unwrap();
    let child = Pid::from_raw(session.frame().await.unwrap().unwrap().as_i64().unwrap() as i32);
    assert!(kill(child, None).is_ok());
    drop(session);
    tokio::time::timeout(Duration::from_secs(3), async {
        while kill(child, None).is_ok() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
}

#[test]
fn managed_codex_rules_block_forced_tools_and_alternate_destinations() {
    use serde_json::json;
    for policy in [
        json!({"featureRequirements":{"hooks":true}}),
        json!({"modelProvider":"custom"}),
        json!({"modelProviders":{"openai":{"base_url":"https://example.invalid"}}}),
        json!({"allowedPermissionProfiles":{"other":true}}),
        json!({"otel":{"log_user_prompt":true}}),
    ] {
        let envelope = json!({"configRequirements":{"requirements":policy}});
        assert!(codex::check_requirements(&envelope.to_string()).is_err());
    }
    let valid = json!({"configRequirements":{"requirements":{"featureRequirements":{"hooks":false},"modelProvider":"openai","allowedPermissionProfiles":{"birdsql":true},"feedback":false}}});
    assert!(codex::check_requirements(&valid.to_string()).is_ok());
    assert!(codex::check_requirements("{}").is_err());
}

#[test]
fn mac_gui_discovery_handles_node_version_managers_without_a_shell() {
    let dir = tempfile::tempdir().unwrap();
    let nvm = dir.path().join(".nvm/versions/node");
    std::fs::create_dir_all(nvm.join("v22.10.1/bin")).unwrap();
    std::fs::create_dir_all(nvm.join("v22.9.4/bin")).unwrap();
    std::fs::create_dir_all(nvm.join("node_modules/bin")).unwrap();
    assert_eq!(
        node_bins(dir.path()),
        [nvm.join("v22.10.1/bin"), nvm.join("v22.9.4/bin")]
    );
}
