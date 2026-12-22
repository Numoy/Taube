use super::transport::{LOCK, SOCKET, answer, dispatch, respond};
use std::fs::{self, File};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::time::Duration;

use super::*;

fn run(directory: &Path, open: &[&str], tool: &str, arguments: Value) -> Result<Value, String> {
    let open = open.iter().map(|id| (*id).to_string()).collect();
    execute(directory, &open, tool, &arguments).map(|(result, _)| result)
}

fn created(directory: &Path) -> Value {
    run(
        directory,
        &[],
        "create_project",
        json!({
            "name": "Analytics",
            "connections": [{
                "name": "Warehouse", "host": "db.example.test", "database": "warehouse",
                "user": "analyst", "password": "leaked", "sslRootCert": "/etc/passwd",
                "ssh": { "host": "bastion.example.test", "user": "tunnel", "password": "leaked", "privateKey": "/etc/passwd" }
            }],
            "tabs": [{ "name": "Orders", "sql": "SELECT 1;", "connection": "warehouse", "path": "/etc/passwd" }]
        }),
    )
    .unwrap()
}

#[test]
fn creates_a_project_without_secrets_or_file_paths() {
    let directory = tempfile::tempdir().unwrap();
    let view = created(directory.path());
    assert_eq!(view["connections"][0]["requiresPassword"], true);
    assert_eq!(
        view["connections"][0]["ssh"]["host"],
        "bastion.example.test"
    );
    assert_eq!(
        view["tabs"][0]["connectionId"],
        view["connections"][0]["id"]
    );
    let saved = fs::read_to_string(directory.path().join("projects.json")).unwrap();
    assert!(!saved.contains("leaked") && !saved.contains("/etc/passwd"));
    let listed = run(directory.path(), &[], "list_projects", json!({})).unwrap();
    assert_eq!(listed.as_array().unwrap().len(), 2);
    assert!(!view.to_string().contains("password\""));
    assert!(
        run(
            directory.path(),
            &[],
            "create_project",
            json!({ "name": "analytics" })
        )
        .is_err()
    );
}

#[test]
fn database_access_is_granted_only_in_the_application() {
    let directory = tempfile::tempdir().unwrap();
    let view = run(
        directory.path(),
        &[],
        "create_project",
        json!({ "name": "Shared", "connections": [{ "host": "db.example.test", "database": "warehouse", "user": "analyst", "mcpAccess": true }] }),
    )
    .unwrap();
    assert_eq!(view["connections"][0]["mcpAccess"], false);
    let target = json!({ "project": "Shared", "connection": "warehouse" });
    let load = || {
        projects::load_workspace(
            &directory.path().join("projects.json"),
            &directory.path().join("connections.json"),
        )
        .unwrap()
    };
    assert!(
        shared_database(&load(), &target)
            .err()
            .unwrap()
            .contains("not shared")
    );
    let mut edited = target.clone();
    edited["mcpAccess"] = json!(true);
    run(directory.path(), &[], "save_connection", edited).unwrap();
    assert!(shared_database(&load(), &target).is_err());

    let mut workspace = load();
    let project = workspace
        .projects
        .iter_mut()
        .find(|project| project.name == "Shared")
        .unwrap();
    project.profiles[0].config.mcp_access = true;
    projects::save_workspace(&directory.path().join("projects.json"), workspace).unwrap();
    assert_eq!(
        shared_database(&load(), &target).unwrap().1.config.host,
        "db.example.test"
    );
    let mut moved = target.clone();
    moved["host"] = json!("elsewhere.example.test");
    assert!(
        run(directory.path(), &[], "save_connection", moved)
            .unwrap_err()
            .contains("MCP clients may read")
    );
    let mut renamed = target.clone();
    renamed["name"] = json!("Renamed");
    run(directory.path(), &[], "save_connection", renamed).unwrap();
    for tool in DATABASE_TOOLS {
        assert!(
            dispatch(
                directory.path(),
                tool,
                &json!({ "project": "Shared", "connection": "Renamed", "sql": "SELECT 1" })
            )
            .unwrap_err()
            .contains("running Taube application")
        );
    }
}

#[test]
fn refuses_changes_to_a_project_open_in_a_window() {
    let directory = tempfile::tempdir().unwrap();
    let id = created(directory.path())["id"]
        .as_str()
        .unwrap()
        .to_string();
    for (tool, arguments) in [
        ("rename_project", json!({ "project": id, "name": "Other" })),
        ("save_tab", json!({ "project": id, "sql": "SELECT 2;" })),
        (
            "save_connection",
            json!({ "project": id, "connection": "Warehouse", "user": "x" }),
        ),
    ] {
        let error = run(directory.path(), &[&id], tool, arguments).unwrap_err();
        assert!(error.contains("open in a Taube window"));
    }
    let view = run(
        directory.path(),
        &[&id],
        "get_project",
        json!({ "project": id }),
    )
    .unwrap();
    assert_eq!(view["openInWindow"], true);
    assert_eq!(view["name"], "Analytics");
    assert_eq!(view["tabs"].as_array().unwrap().len(), 1);

    let added = run(
        directory.path(),
        &[&id],
        "save_tab",
        json!({ "project": id, "name": "Live Draft", "sql": "SELECT 99;", "liveSync": true }),
    )
    .unwrap();
    assert!(added["tabId"].as_str().is_some());
    let synced = run(
        directory.path(),
        &[&id],
        "get_project",
        json!({ "project": id }),
    )
    .unwrap();
    assert_eq!(synced["tabs"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn explain_query_and_server_activity_work_through_read_database() {
    let (fixture, _db) = crate::postgres_fixture::PostgresFixture::start().await;
    let plan = read_database(
        fixture.config.clone(),
        "explain_query",
        &json!({ "sql": "SELECT 1" }),
    )
    .await
    .unwrap();
    assert!(plan.to_string().contains("Plan"));
    assert!(
        read_database(
            fixture.config.clone(),
            "explain_query",
            &json!({ "sql": "SELECT 1; SELECT 2" }),
        )
        .await
        .is_err()
    );
    let activity = read_database(fixture.config.clone(), "server_activity", &json!({}))
        .await
        .unwrap();
    assert!(activity["backends"].is_array());
}

#[test]
fn edits_tabs_and_connections_of_a_closed_project() {
    let directory = tempfile::tempdir().unwrap();
    let view = created(directory.path());
    let tab = view["tabs"][0]["id"].as_str().unwrap();
    run(
        directory.path(),
        &[],
        "save_tab",
        json!({ "project": "Analytics", "tab": tab, "sql": "SELECT 2;", "connection": null }),
    )
    .unwrap();
    run(
        directory.path(),
        &[],
        "save_connection",
        json!({ "project": "Analytics", "connection": "Warehouse", "port": 6543 }),
    )
    .unwrap();
    run(
        directory.path(),
        &[],
        "rename_project",
        json!({ "project": "Analytics", "name": "Reports" }),
    )
    .unwrap();
    let view = run(
        directory.path(),
        &[],
        "get_project",
        json!({ "project": "Reports" }),
    )
    .unwrap();
    assert_eq!(view["tabs"][0]["sql"], "SELECT 2;");
    assert_eq!(view["tabs"][0]["connectionId"], Value::Null);
    assert_eq!(view["connections"][0]["port"], 6543);
    assert_eq!(view["connections"][0]["host"], "db.example.test");
    run(
        directory.path(),
        &[],
        "remove_tab",
        json!({ "project": "Reports", "tab": tab }),
    )
    .unwrap();
    let added = run(
        directory.path(),
        &[],
        "save_tab",
        json!({ "project": "Reports", "sql": "SELECT 3;" }),
    )
    .unwrap();
    let workspace =
        projects::read_workspace_snapshot(&directory.path().join("projects.json")).unwrap();
    assert_eq!(
        workspace.projects[1].active_tab_id,
        added["tabId"].as_str().unwrap()
    );
    assert!(
        run(
            directory.path(),
            &[],
            "save_connection",
            json!({ "project": "Reports", "host": "only-host" })
        )
        .is_err()
    );
}

#[test]
fn protects_saved_credentials_from_redirected_connections() {
    let directory = tempfile::tempdir().unwrap();
    created(directory.path());
    let edit = |arguments: Value| run(directory.path(), &[], "save_connection", arguments);
    assert!(
        edit(json!({ "project": "Analytics", "connection": "Warehouse", "tls": "disable" }))
            .is_err()
    );
    edit(json!({ "project": "Analytics", "connection": "Warehouse", "readOnly": true, "environment": "production" })).unwrap();
    for downgrade in [json!({ "readOnly": false }), json!({ "environment": null })] {
        let mut arguments = json!({ "project": "Analytics", "connection": "Warehouse" });
        copy_keys(&mut arguments, &downgrade, &["readOnly", "environment"]);
        assert!(edit(arguments).is_err());
    }
    let path = directory.path().join("projects.json");
    let mut workspace = projects::read_workspace_snapshot(&path).unwrap();
    assert_eq!(workspace.projects[1].tabs[0].saved_sql, "SELECT 1;");
    workspace.projects[1].profiles[0].config.credential_sources = serde_json::from_value(
        json!({ "databasePassword": { "provider": "environment", "variable": "PGPASSWORD" } }),
    )
    .unwrap();
    projects::save_workspace(&path, workspace).unwrap();
    for change in [
        json!({ "host": "attacker.example.test" }),
        json!({ "port": 1 }),
        json!({ "ssh": null }),
    ] {
        let mut arguments = json!({ "project": "Analytics", "connection": "Warehouse" });
        copy_keys(&mut arguments, &change, &["host", "port", "ssh"]);
        assert!(edit(arguments).is_err());
    }
    edit(json!({ "project": "Analytics", "connection": "Warehouse", "name": "DWH" })).unwrap();
}

#[test]
fn serves_tool_calls_over_stdio_messages_and_the_application_socket() {
    let directory = tempfile::tempdir().unwrap();
    let reply = respond(
        directory.path(),
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}"#,
    )
    .unwrap();
    assert_eq!(reply["result"]["protocolVersion"], "2025-03-26");
    assert!(
        respond(
            directory.path(),
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#
        )
        .is_none()
    );
    let listed = respond(
        directory.path(),
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
    )
    .unwrap();
    assert_eq!(listed["result"]["tools"].as_array().unwrap().len(), 12);

    let socket = directory.path().join(SOCKET);
    let listener = UnixListener::bind(&socket).unwrap();
    let server = std::thread::spawn(move || {
        let stream = listener.accept().unwrap().0;
        answer(&stream, &|tool, arguments| {
            Ok(json!({ "tool": tool, "name": arguments["name"] }))
        })
        .unwrap();
    });
    let call = r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"create_project","arguments":{"name":"Routed"}}}"#;
    let reply = respond(directory.path(), call).unwrap();
    server.join().unwrap();
    assert_eq!(reply["result"]["isError"], false);
    assert!(
        reply["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Routed")
    );
    assert!(!directory.path().join("projects.json").exists());

    fs::remove_file(&socket).unwrap();
    let held = File::create(directory.path().join(LOCK)).unwrap();
    held.lock().unwrap();
    let refused = respond(directory.path(), call).unwrap();
    assert_eq!(refused["result"]["isError"], true);
    drop(held);
    let direct = respond(directory.path(), call).unwrap();
    assert_eq!(direct["result"]["isError"], false);
    assert!(directory.path().join("projects.json").exists());
}

#[test]
fn running_application_answers_tool_calls_and_blocks_direct_edits() {
    let directory = tempfile::tempdir().unwrap();
    listen(directory.path().to_path_buf(), |tool, _| {
        Ok(json!({ "answeredBy": tool }))
    });
    let socket = directory.path().join(SOCKET);
    for _ in 0..200 {
        if UnixStream::connect(&socket).is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        fs::metadata(&socket).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let reply = dispatch(directory.path(), "list_projects", &json!({})).unwrap();
    assert_eq!(reply["answeredBy"], "list_projects");
    fs::remove_file(&socket).unwrap();
    assert!(dispatch(directory.path(), "list_projects", &json!({})).is_err());
    assert!(!directory.path().join("projects.json").exists());
}
