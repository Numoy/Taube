use super::{app, invoke, window};
use serde_json::{Value, json};
use tauri::Manager;

#[test]
fn cloud_settings_share_consent_across_windows_and_restart_without_the_session_key() {
    let directory = tempfile::tempdir().unwrap();
    let instance = app(directory.path());
    let first = window(&instance, "main");
    let second = window(&instance, "project-settings");
    let defaults = invoke(&first, "ai_cloud_status", json!({})).unwrap();
    assert_eq!(defaults["config"]["enabled"], false);
    assert_eq!(defaults["config"]["approvedForSqlSchema"], false);
    assert_eq!(defaults["sessionKeyPresent"], false);
    let mut config = defaults["config"].clone();
    config["baseUrl"] = json!("https://ai.invalid/v1");
    config["model"] = json!("fixture-sql");
    config["enabled"] = json!(true);
    let save = |config: &Value, revision: &Value, session_key: Option<&str>| {
        json!({
            "config":config, "expectedRevision":revision, "sessionApiKey":session_key
        })
    };
    let denied = invoke(
        &first,
        "configure_ai_cloud",
        save(&config, &defaults["revision"], None),
    );
    assert_eq!(
        denied,
        Err(json!(
            "Approve sending SQL and schema context before enabling cloud AI."
        ))
    );
    assert_eq!(
        invoke(&second, "ai_cloud_status", json!({})),
        Ok(defaults.clone())
    );
    config["approvedForSqlSchema"] = json!(true);
    let saved = invoke(
        &first,
        "configure_ai_cloud",
        save(&config, &defaults["revision"], Some("test-session-only")),
    )
    .unwrap();
    assert_eq!(saved["config"], config);
    assert_eq!(saved["sessionKeyPresent"], true);
    assert_eq!(
        invoke(&second, "ai_cloud_status", json!({})),
        Ok(saved.clone())
    );
    let stale = invoke(
        &second,
        "configure_ai_cloud",
        save(&defaults["config"], &defaults["revision"], Some("")),
    );
    assert!(
        stale
            .unwrap_err()
            .as_str()
            .unwrap()
            .contains("changed in another window")
    );
    assert_eq!(invoke(&first, "ai_cloud_status", json!({})), Ok(saved));
    drop((first, second, instance));
    let restarted = app(directory.path());
    let restored = invoke(&window(&restarted, "main"), "ai_cloud_status", json!({})).unwrap();
    assert_eq!(restored["config"], config);
    assert_eq!(restored["sessionKeyPresent"], false);
    let disk = std::fs::read(
        restarted
            .path()
            .app_data_dir()
            .unwrap()
            .join("ai-cloud.json"),
    )
    .unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&disk).unwrap(), config);
}

#[test]
fn model_removal_uses_the_invoking_window_for_request_cancellation() {
    let directory = tempfile::tempdir().unwrap();
    let instance = app(directory.path());
    let first = window(&instance, "main");
    let other = window(&instance, "project-models");
    let model = crate::assistant::catalog().remove(0);
    let storage = crate::assistant::directory(instance.handle()).unwrap();
    let path = storage.join(&model.filename);
    std::fs::write(&path, b"incomplete-fixture").unwrap();
    let listed = |result: Value| {
        result["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == model.id)
            .unwrap()
            .clone()
    };
    let initial = invoke(&first, "assistant_status", json!({})).unwrap();
    assert_eq!(initial["busy"], false);
    let partial = listed(initial);
    assert_eq!(
        (partial["present"].as_bool(), partial["ready"].as_bool()),
        (Some(true), Some(false))
    );
    let id = "remove-fixture-01";
    let request = json!({"requestId":id,"modelId":model.id});
    invoke(&first, "cancel_assistant", json!({"requestId":id})).unwrap();
    assert_eq!(
        invoke(&first, "remove_assistant_model", request.clone()),
        Err(json!("Operation canceled."))
    );
    assert_eq!(std::fs::read(&path).unwrap(), b"incomplete-fixture");
    invoke(&first, "cancel_assistant", json!({"requestId":id})).unwrap();
    assert_eq!(
        invoke(&other, "remove_assistant_model", request),
        Ok(Value::Null)
    );
    assert!(!path.exists());
    let current = invoke(&first, "assistant_status", json!({})).unwrap();
    assert_eq!(current["busy"], false);
    assert_eq!(listed(current)["present"], false);
    assert_eq!(
        invoke(
            &other,
            "download_assistant_model",
            json!({"requestId":"download-fixture-01","modelId":"unsupported-fixture-model"})
        ),
        Err(json!("Choose a supported local model."))
    );
}

#[test]
fn query_generation_rejects_disconnected_schema_and_missing_fix_diagnostics_before_inference() {
    let directory = tempfile::tempdir().unwrap();
    let instance = app(directory.path());
    let caller = window(&instance, "main");
    invoke(&caller, "load_workspace", json!({})).unwrap();
    let mut request = json!({
        "automatic":false, "prompt":"Fix the selected query", "foreignKeys":[],
        "tables":[], "currentSql":"SELECT", "searchPath":["public"], "mode":"fix"
    });
    let error = |request: &Value| {
        invoke(&caller, "generate_query", json!({
            "requestId":"query-fixture-01", "modelId":"unsupported-fixture-model", "request":request
        })).unwrap_err()["message"].as_str().unwrap().to_owned()
    };
    assert_eq!(
        error(&request),
        "Fix SQL requires an explicitly included database diagnostic."
    );
    request["errorContext"] = json!("fixture diagnostic");
    request["tables"] = json!([{"schema":"public","name":"fixture","kind":"table","columns":[]}]);
    assert_eq!(
        error(&request),
        "Connect to the selected data source before generating SQL for its tables."
    );
    request["connectionId"] = json!("closed-fixture");
    assert_eq!(
        error(&request),
        "The database connection changed. Reopen the query assistant."
    );
    request["connectionId"] = Value::Null;
    request["tables"] = json!([]);
    assert_eq!(error(&request), "Choose a supported local model.");
}

#[test]
fn installed_assistant_commands_share_grants_and_reject_stale_revisions() {
    let directory = tempfile::tempdir().unwrap();
    let instance = app(directory.path());
    let first = window(&instance, "main");
    let second = window(&instance, "project-installed");

    let initial = invoke(&first, "installed_assistant_status", json!({})).unwrap();
    assert_eq!(initial["revision"], 0);
    assert_eq!(initial["providers"].as_array().unwrap().len(), 3);

    let saved = invoke(
        &first,
        "configure_installed_assistant",
        json!({"provider":"claude","approved":true,"expectedRevision":0}),
    )
    .unwrap();
    assert_eq!(saved["revision"], 1);
    let claude = saved["providers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "claude")
        .unwrap();
    assert_eq!(claude["approved"], true);

    assert_eq!(
        invoke(&second, "installed_assistant_status", json!({})).unwrap(),
        saved
    );

    let stale = invoke(
        &second,
        "configure_installed_assistant",
        json!({"provider":"claude","approved":false,"expectedRevision":0}),
    )
    .unwrap_err();
    assert!(
        stale
            .as_str()
            .unwrap()
            .contains("changed in another window"),
        "{stale}"
    );
}

#[test]
fn ai_chat_dispatches_local_and_cloud_external_modes() {
    let directory = tempfile::tempdir().unwrap();
    let instance = app(directory.path());
    let caller = window(&instance, "main");
    invoke(&caller, "load_workspace", json!({})).unwrap();
    let request = json!({
        "messages":[{"role":"user","content":"Explain SELECT 1"}],
        "currentSql":"SELECT 1;",
        "selectedSql":false,
        "errorContext":null,
        "planContext":null,
        "tables":[],
        "foreignKeys":[],
        "searchPath":["public"],
        "connectionId":null
    });

    let local_err = invoke(
        &caller,
        "ai_chat",
        json!({
            "requestId":"chat-local-01",
            "provider":{"kind":"local","modelId":"unsupported-fixture-model"},
            "request":request
        }),
    )
    .unwrap_err();
    assert_eq!(
        local_err["message"],
        "Choose a supported downloaded local model."
    );

    let defaults = invoke(&caller, "ai_cloud_status", json!({})).unwrap();
    let mut config = defaults["config"].clone();
    config["baseUrl"] = json!("https://ai.invalid/v1");
    config["model"] = json!("fixture-sql");
    config["enabled"] = json!(true);
    config["approvedForSqlSchema"] = json!(true);
    invoke(
        &caller,
        "configure_ai_cloud",
        json!({
            "config":config,
            "expectedRevision":defaults["revision"],
            "sessionApiKey":"fixture-session-key"
        }),
    )
    .unwrap();

    let cloud_err = invoke(
        &caller,
        "ai_chat",
        json!({
            "requestId":"chat-cloud-01",
            "provider":{"kind":"cloud"},
            "request":request
        }),
    )
    .unwrap_err();
    assert!(
        cloud_err["message"].is_string(),
        "unexpected cloud error shape: {cloud_err}"
    );

    let installed_err = invoke(
        &caller,
        "ai_chat",
        json!({
            "requestId":"chat-installed-01",
            "provider":{"kind":"installed","provider":"claude","revision":99},
            "request":request
        }),
    )
    .unwrap_err();
    assert!(
        installed_err["message"]
            .as_str()
            .unwrap()
            .contains("Review and approve this installed assistant"),
        "{installed_err}"
    );

    let inline_request = json!({
        "prefix":"SELECT ",
        "suffix":"",
        "tables":[],
        "foreignKeys":[],
        "searchPath":["public"],
        "connectionId":null
    });
    let inline_installed_err = invoke(
        &caller,
        "ai_inline",
        json!({
            "requestId":"inline-installed-01",
            "provider":{"kind":"installed","provider":"claude","revision":0},
            "request":inline_request
        }),
    )
    .unwrap_err();
    assert_eq!(
        inline_installed_err["message"],
        "Installed assistants are available for explicit chat requests only."
    );

    let inline_cloud_err = invoke(
        &caller,
        "ai_inline",
        json!({
            "requestId":"inline-cloud-01",
            "provider":{"kind":"cloud"},
            "request":inline_request
        }),
    )
    .unwrap_err();
    assert!(
        inline_cloud_err["message"].is_string(),
        "unexpected inline cloud error shape: {inline_cloud_err}"
    );
}
