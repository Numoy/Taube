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
elif scenario == "missing_update":
    send({"method":"session/update","params":{"sessionId":"fixture","update":{}}})
    result(chat,{"stopReason":"end_turn"})
else:
    send({"method":"session/update","params":{"sessionId":"fixture","update":{"sessionUpdate":"future_event"}}})
    for text in ["SELECT ", "1;"]:
        send({"method":"session/update","params":{"sessionId":"fixture","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}}})
    result(chat,{"stopReason":"end_turn"})
"#;

#[tokio::test]
async fn google_negotiates_a_gemini_model_and_streams_only_the_assistant_answer() {
    for scenario in [
        "normal",
        "switch",
        "wrong model",
        "permission",
        "oversized",
        "missing_update",
    ] {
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
                "missing_update" => assert_eq!(err, PROTOCOL_ERROR),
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

#[tokio::test]
async fn claude_streams_deltas_reads_stdin_only_and_rejects_tool_use() {
    let dir = tempfile::tempdir().unwrap();
    let exe = fixture(
        dir.path(),
        r#"#!/bin/sh
for arg in "$@"; do
    case "$arg" in *synthetic*) exit 9 ;; esac
done
case " $* " in
    *" -p "*|*" --print "*) ;;
    *) exit 10 ;;
esac
case " $* " in
    *" --output-format stream-json "*) ;;
    *) exit 11 ;;
esac
case " $* " in
    *" --no-session-persistence "*) ;;
    *) exit 12 ;;
esac
case " $* " in
    *" --strict-mcp-config "*) ;;
    *) exit 13 ;;
esac
/bin/cat > received
scenario=$(/bin/cat scenario)
if [ "$scenario" = "stream" ]; then
    echo '{"type":"system","subtype":"init"}'
    echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"SELECT "}}}'
    echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"1;"}}}'
    echo '{"type":"result","is_error":false,"result":"SELECT 1;"}'
    exit 0
fi
if [ "$scenario" = "fallback" ]; then
    echo '{"type":"assistant","message":{"content":[{"type":"text","text":"SELECT 2;"}]}}'
    echo '{"type":"result","is_error":false,"result":""}'
    exit 0
fi
if [ "$scenario" = "tool" ]; then
    echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{}}]}}'
    exit 0
fi
if [ "$scenario" = "auth" ]; then
    echo '{"type":"result","is_error":true,"result":"Not logged in. Please run claude auth login."}'
    exit 1
fi
"#,
    );
    std::fs::write(dir.path().join("scenario"), "stream").unwrap();
    let mut streamed = Vec::new();
    let answer = claude::generate(&exe, dir.path(), "SQL rules", QUESTION, |text| {
        streamed.push(text.to_string());
    })
    .await
    .unwrap();
    assert_eq!(answer, "SELECT 1;");
    assert_eq!(streamed, ["SELECT ", "SELECT 1;"]);
    assert_eq!(
        std::fs::read_to_string(dir.path().join("received")).unwrap(),
        QUESTION
    );

    std::fs::write(dir.path().join("scenario"), "fallback").unwrap();
    let mut fallback_streamed = Vec::new();
    let fallback = claude::generate(&exe, dir.path(), "", QUESTION, |text| {
        fallback_streamed.push(text.to_string());
    })
    .await
    .unwrap();
    assert_eq!(fallback, "SELECT 2;");
    assert_eq!(fallback_streamed, ["SELECT 2;"]);

    std::fs::write(dir.path().join("scenario"), "tool").unwrap();
    let tool_err = claude::generate(&exe, dir.path(), "", QUESTION, |_| {})
        .await
        .unwrap_err();
    assert_eq!(tool_err, EXTRA_ACCESS);

    std::fs::write(dir.path().join("scenario"), "auth").unwrap();
    let auth_err = claude::generate(&exe, dir.path(), "", QUESTION, |_| {})
        .await
        .unwrap_err();
    assert!(auth_err.contains("claude auth login"), "{auth_err}");
}

#[tokio::test]
async fn claude_auth_status_parses_logged_in_state_and_filters_environment() {
    for key in [
        "PGPASSWORD",
        "BIRDSQL_CREDENTIAL_BROKER",
        "TAURI_SIGNING_PRIVATE_KEY",
        "DATABASE_URL",
        "GITHUB_TOKEN",
        "SSH_AUTH_SOCK",
        "CLAUDE_PROJECT_DIR",
    ] {
        assert!(!claude::cli_environment(key), "{key}");
    }
    for key in [
        "HOME",
        "ANTHROPIC_API_KEY",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "AWS_PROFILE",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "CLAUDE_CODE_USE_FOUNDRY",
        "AZURE_TENANT_ID",
    ] {
        assert!(claude::cli_environment(key), "{key}");
    }

    let dir = tempfile::tempdir().unwrap();
    let exe = fixture(
        dir.path(),
        r#"#!/bin/sh
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
    cat status.json
    exit 0
fi
exit 1
"#,
    );
    std::fs::write(dir.path().join("status.json"), r#"{"loggedIn":true}"#).unwrap();
    assert_eq!(
        claude::auth_status(&exe, dir.path()).await,
        (Some(true), Some("Signed in".into()))
    );
    std::fs::write(dir.path().join("status.json"), r#"{"loggedIn":false}"#).unwrap();
    assert_eq!(
        claude::auth_status(&exe, dir.path()).await,
        (
            Some(false),
            Some("Run claude auth login in Terminal".into())
        )
    );
}

#[tokio::test]
async fn claude_auth_handles_cli_banners_invalid_output_missing_binaries_and_timeouts() {
    let dir = tempfile::tempdir().unwrap();
    let exe = fixture(dir.path(), "#!/bin/sh\ncat status.txt\n");
    for (output, expected) in [
        ("CLI notice\n{\"loggedIn\":true}\n", Some(true)),
        ("CLI notice\n{\"loggedIn\":false}\n", Some(false)),
        ("CLI notice\n{\"loggedIn\":null}\n", None),
        ("CLI notice\n{malformed}\n", None),
        ("No status available", None),
        ("} invalid {", None),
    ] {
        std::fs::write(dir.path().join("status.txt"), output).unwrap();
        assert_eq!(claude::auth_status(&exe, dir.path()).await.0, expected);
    }
    assert_eq!(
        claude::auth_status(&dir.path().join("missing"), dir.path())
            .await
            .0,
        None
    );
    let slow = fixture(dir.path(), "#!/bin/sh\nsleep 10\n");
    let status = tokio::time::timeout(
        Duration::from_secs(5),
        claude::auth_status(&slow, dir.path()),
    )
    .await
    .unwrap();
    assert_eq!(status.0, None);
}

#[tokio::test]
async fn claude_rejects_failed_or_empty_results_without_exposing_provider_details() {
    let dir = tempfile::tempdir().unwrap();
    let exe = fixture(
        dir.path(),
        "#!/bin/sh\ncat >/dev/null\ncat reply.jsonl\ncat error.txt >&2\nexit \"$(cat exit-code)\"\n",
    );
    for (frames, stderr, exit, expected) in [
        (
            r#"{"type":"result","is_error":true,"errors":["Quota exceeded","fixture-secret"]}"#,
            "",
            "1",
            "account limits",
        ),
        (
            r#"{"type":"result","is_error":true}"#,
            "",
            "0",
            "account limits",
        ),
        ("", "Unauthorized fixture-secret", "1", "claude auth login"),
        (
            r#"{"type":"result","result":"SELECT 1;"}"#,
            "fixture-secret",
            "1",
            "Update Claude Code",
        ),
        ("", "fixture-secret", "0", "Update Claude Code"),
        (
            r#"{"type":"result","result":""}"#,
            "fixture-secret",
            "0",
            "account limits",
        ),
    ] {
        std::fs::write(dir.path().join("reply.jsonl"), frames).unwrap();
        std::fs::write(dir.path().join("error.txt"), stderr).unwrap();
        std::fs::write(dir.path().join("exit-code"), exit).unwrap();
        let error = claude::generate(&exe, dir.path(), "", QUESTION, |_| {})
            .await
            .unwrap_err();
        assert!(error.contains(expected), "Expected {expected}: {error}");
        assert!(!error.contains("fixture-secret"), "{error}");
    }
}

#[tokio::test]
async fn claude_accepts_final_only_answers_without_exposing_thinking_blocks() {
    let dir = tempfile::tempdir().unwrap();
    let exe = fixture(
        dir.path(),
        r#"#!/bin/sh
cat >/dev/null
echo '{"type":"stream_event","event":{"type":"message_start"}}'
echo '{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"private reasoning"}]}}'
echo '{"type":"result","result":"SELECT 3;"}'
"#,
    );
    let mut streamed = Vec::new();
    let answer = claude::generate(&exe, dir.path(), "", QUESTION, |text| {
        streamed.push(text.to_string());
    })
    .await
    .unwrap();
    assert_eq!(answer, "SELECT 3;");
    assert_eq!(streamed, ["SELECT 3;"]);
}

#[tokio::test]
async fn claude_bounds_streamed_assistant_and_result_text() {
    let dir = tempfile::tempdir().unwrap();
    let exe = fixture(dir.path(), "#!/bin/sh\ncat >/dev/null\ncat reply.jsonl\n");
    let part = "x".repeat(MAX_OUTPUT / 2 + 1);
    let stream = serde_json::json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":part}}});
    let assistant = serde_json::json!({"type":"assistant","message":{"content":[{"type":"text","text":part},{"type":"text","text":part}]}});
    let result = serde_json::json!({"type":"result","result":"x".repeat(MAX_OUTPUT + 1)});
    for frames in [
        format!("{stream}\n{stream}"),
        assistant.to_string(),
        result.to_string(),
    ] {
        std::fs::write(dir.path().join("reply.jsonl"), format!("{frames}\n")).unwrap();
        let mut streamed = Vec::new();
        let error = claude::generate(&exe, dir.path(), "", QUESTION, |text| {
            streamed.push(text.len());
        })
        .await
        .unwrap_err();
        assert!(error.contains("answer size limit"), "{error}");
        assert!(streamed.iter().all(|length| *length <= MAX_OUTPUT));
    }
}

#[tokio::test]
async fn codex_caches_capability_probes_across_turns() {
    let dir = tempfile::tempdir().unwrap();
    let exe = fixture(
        dir.path(),
        r#"#!/bin/sh
if [ "$1" = login ]; then
    echo "Logged in using ChatGPT" >&2
    exit 0
fi
case "$*" in
    "exec --help") echo x >> "$(dirname "$0")/probe_count"; echo "--strict-config --ignore-user-config --ignore-rules --ephemeral --json"; exit 0 ;;
    *"features list") echo "shell_tool stable true"; exit 0 ;;
    "app-server "*) echo '{"configRequirements":{"requirements":null}}'; exit 0 ;;
esac
/bin/cat > /dev/null
echo '{"type":"item.completed","item":{"type":"agent_message","text":"SELECT 1;"}}'
echo '{"type":"turn.completed","usage":{}}'
"#,
    );
    assert_eq!(
        codex::generate(&exe, dir.path(), "", QUESTION, |_| {})
            .await
            .unwrap(),
        "SELECT 1;"
    );
    assert_eq!(
        codex::generate(&exe, dir.path(), "", QUESTION, |_| {})
            .await
            .unwrap(),
        "SELECT 1;"
    );
    let count = std::fs::read_to_string(dir.path().join("probe_count"))
        .unwrap()
        .lines()
        .count();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn executable_node_bins_and_generate_input_guards_behave_deterministically() {
    let dir = tempfile::tempdir().unwrap();
    let plain = dir.path().join("plain");
    std::fs::write(&plain, "echo hi").unwrap();
    assert!(!executable(&plain));
    assert!(!executable(&dir.path().join("missing")));
    let run = fixture(dir.path(), "#!/bin/sh\nexit 0\n");
    assert!(executable(&run));

    let nvm = dir.path().join(".nvm/versions/node");
    std::fs::create_dir_all(nvm.join("v18.19.0/bin")).unwrap();
    std::fs::create_dir_all(nvm.join("v22.4.1/bin")).unwrap();
    std::fs::create_dir_all(nvm.join("not-semver/bin")).unwrap();
    let bins = node_bins(dir.path());
    assert_eq!(
        bins,
        vec![nvm.join("v22.4.1/bin"), nvm.join("v18.19.0/bin")]
    );

    let canceled = Cancellation::default();
    let oversized = "x".repeat(MAX_INPUT + 1);
    assert!(
        generate("codex", &oversized, "", &canceled, |_| {})
            .await
            .is_err()
    );
    assert!(
        generate("unknown", "hi", "sql", &canceled, |_| {})
            .await
            .is_err()
    );
    canceled.cancel();
    assert_eq!(
        generate("codex", "hi", "sql", &canceled, |_| {})
            .await
            .unwrap_err(),
        "Operation canceled."
    );
}

#[tokio::test]
async fn check_auth_reports_claude_codex_gemini_and_unknown_providers() {
    let dir = tempfile::tempdir().unwrap();
    let claude_script = dir.path().join("claude-fixture");
    std::fs::write(&claude_script, "#!/bin/sh\necho '{\"loggedIn\":true}'\n").unwrap();
    std::fs::set_permissions(&claude_script, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(
        check_auth("claude", &claude_script).await,
        (Some(true), Some("Signed in".into()))
    );

    let codex_script = dir.path().join("codex-fixture");
    std::fs::write(
        &codex_script,
        "#!/bin/sh\necho 'Logged in using ChatGPT' >&2\nexit 0\n",
    )
    .unwrap();
    std::fs::set_permissions(&codex_script, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(
        check_auth("codex", &codex_script).await,
        (Some(true), Some("Signed in with ChatGPT".into()))
    );

    let codex_unauth = dir.path().join("codex-unauth-fixture");
    std::fs::write(
        &codex_unauth,
        "#!/bin/sh\necho 'Not logged in' >&2\nexit 1\n",
    )
    .unwrap();
    std::fs::set_permissions(&codex_unauth, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(
        check_auth("codex", &codex_unauth).await,
        (Some(false), Some("Run codex login in Terminal".into()))
    );

    assert_eq!(
        check_auth("gemini", &codex_script).await,
        (None, Some("Uses agy Terminal sign-in".into()))
    );
    assert_eq!(check_auth("other", &codex_script).await, (None, None));
}

#[tokio::test]
async fn codex_handles_streaming_updates_outdated_cli_and_protocol_errors() {
    let outdated_dir = tempfile::tempdir().unwrap();
    let outdated = fixture(
        outdated_dir.path(),
        r#"#!/bin/sh
if [ "$1" = login ]; then
    echo "Logged in using ChatGPT" >&2
    exit 0
fi
case "$*" in
    "exec --help") echo "--ephemeral"; exit 0 ;;
    *"features list") echo "shell_tool stable true"; exit 0 ;;
    "app-server "*) echo '{"configRequirements":{"requirements":null}}'; exit 0 ;;
esac
exit 1
"#,
    );
    let err = codex::generate(&outdated, outdated_dir.path(), "", QUESTION, |_| {})
        .await
        .unwrap_err();
    assert!(err.contains("Update Codex CLI"), "{err}");

    let probe_fail_dir = tempfile::tempdir().unwrap();
    let probe_fail = fixture(
        probe_fail_dir.path(),
        r#"#!/bin/sh
if [ "$1" = login ]; then
    echo "Logged in using ChatGPT" >&2
    exit 0
fi
exit 1
"#,
    );
    assert!(
        codex::generate(&probe_fail, probe_fail_dir.path(), "", QUESTION, |_| {})
            .await
            .is_err()
    );

    let stream_dir = tempfile::tempdir().unwrap();
    let stream_exe = fixture(
        stream_dir.path(),
        r#"#!/usr/bin/env python3
import os, pathlib, sys
root = pathlib.Path(sys.argv[0]).parent
args = " ".join(sys.argv[1:])
if sys.argv[1:] == ["login", "status"]:
    print("Logged in using ChatGPT", file=sys.stderr)
    sys.exit(0)
if args == "exec --help":
    print("--strict-config --ignore-user-config --ignore-rules --ephemeral --json")
    sys.exit(0)
if "features list" in args:
    print("shell_tool stable true")
    sys.exit(0)
if args.startswith("app-server "):
    print('{"configRequirements":{"requirements":null}}')
    sys.exit(0)
sys.stdin.read()
scenario = (root / "scenario").read_text()
if scenario == "ok":
    print('{"type":"custom.notice"}', flush=True)
    print('{"type":"item.updated","item":{"type":"agent_message","text":"SELECT "}}', flush=True)
    print('{"type":"item.completed","item":{"type":"agent_message","text":"SELECT 1;"}}', flush=True)
    print('{"type":"turn.completed","usage":{}}', flush=True)
elif scenario == "oversized":
    import json
    print(json.dumps({"type":"item.updated","item":{"type":"agent_message","text":"a" * 270000}}), flush=True)
elif scenario == "missing_text":
    print('{"type":"item.completed","item":{"type":"agent_message"}}', flush=True)
elif scenario == "missing_type":
    print('{}', flush=True)
"#,
    );

    std::fs::write(stream_dir.path().join("scenario"), "ok").unwrap();
    let mut updates = Vec::new();
    let ok = codex::generate(&stream_exe, stream_dir.path(), "", QUESTION, |chunk| {
        updates.push(chunk.to_string())
    })
    .await
    .unwrap();
    assert_eq!(ok, "SELECT 1;");
    assert_eq!(updates, ["SELECT ", "SELECT 1;"]);

    std::fs::write(stream_dir.path().join("scenario"), "oversized").unwrap();
    let size_err = codex::generate(&stream_exe, stream_dir.path(), "", QUESTION, |_| {})
        .await
        .unwrap_err();
    assert!(size_err.contains("size limit"), "{size_err}");

    std::fs::write(stream_dir.path().join("scenario"), "missing_text").unwrap();
    assert_eq!(
        codex::generate(&stream_exe, stream_dir.path(), "", QUESTION, |_| {})
            .await
            .unwrap_err(),
        PROTOCOL_ERROR
    );

    std::fs::write(stream_dir.path().join("scenario"), "missing_type").unwrap();
    assert_eq!(
        codex::generate(&stream_exe, stream_dir.path(), "", QUESTION, |_| {})
            .await
            .unwrap_err(),
        PROTOCOL_ERROR
    );
}

#[tokio::test]
async fn claude_drains_large_stderr_without_sigpipe_or_deadlock() {
    let dir = tempfile::tempdir().unwrap();
    let exe = fixture(
        dir.path(),
        r#"#!/usr/bin/env python3
import sys
if len(sys.argv) >= 3 and sys.argv[1] == "auth" and sys.argv[2] == "status":
    sys.stderr.write("verbose auth notice\n" * 5000)
    sys.stderr.flush()
    print('{"loggedIn": true}')
    sys.exit(0)
sys.stdin.read()
sys.stderr.write("verbose debug log\n" * 6000)
sys.stderr.flush()
print('{"type":"result","is_error":false,"result":"SELECT 1;"}', flush=True)
"#,
    );
    assert_eq!(claude::auth_status(&exe, dir.path()).await.0, Some(true));
    let mut streamed = String::new();
    let reply = claude::generate(&exe, dir.path(), "", QUESTION, |chunk| {
        streamed = chunk.to_string();
    })
    .await
    .unwrap();
    assert_eq!(reply, "SELECT 1;");
    assert_eq!(streamed, "SELECT 1;");
}

#[test]
fn private_chat_workspace_uses_restricted_permissions() {
    let dir = super::private_chat_workspace().unwrap();
    let name = dir.path().file_name().unwrap().to_str().unwrap();
    assert!(name.starts_with("birdsql-chat-"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(dir.path()).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o700);
    }
}
