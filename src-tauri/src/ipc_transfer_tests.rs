use crate::ipc_tests::{DialogChoices, app, invoke, window};
use crate::postgres_fixture::{PostgresFixture, postgres_bin};
use serde_json::{Value, json};
use std::fs;
use tauri::Manager;

#[test]
fn ddl_result_and_archive_exports_keep_the_selected_scope_and_restore_into_the_chosen_database() {
    let (fixture, setup) = tauri::async_runtime::block_on(PostgresFixture::start());
    tauri::async_runtime::block_on(setup.execute(
        "CREATE TABLE birds(id int PRIMARY KEY, species text); INSERT INTO birds VALUES (1,'tern'),(2,'auk'); CREATE TABLE sightings(id int)".into()
    )).unwrap();
    tauri::async_runtime::block_on(setup.execute("CREATE DATABASE archive_target".into())).unwrap();
    let mut target = fixture.config.clone();
    target.database = "archive_target".into();
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let editor = window(&app, "main");
    invoke(&editor, "load_workspace", json!({})).unwrap();
    let choices = app.state::<DialogChoices<&'static str>>();
    let options = json!({
        "scope":{"kind":"table","schema":"public","table":"birds"},
        "includeOwner":false,"includePrivileges":false,"pgDumpPath":postgres_bin().join("pg_dump")
    });
    let ddl_path = directory.path().join("bird schema.sql");
    choices.select("Export DDL", Some(&ddl_path));
    let ddl = invoke(
        &editor,
        "export_ddl",
        json!({"config": fixture.config, "options":options}),
    )
    .unwrap();
    let sql = fs::read_to_string(&ddl_path).unwrap();
    assert_eq!(ddl["path"], json!(ddl_path));
    assert_eq!(ddl["bytes"], json!(sql.len()));
    assert!(sql.contains("CREATE TABLE public.birds"));
    assert!(!sql.contains("sightings"));
    assert!(!sql.contains("tern"));

    let console = |id, command, mut args: Value| {
        args["sessionId"] = json!(id);
        invoke(&editor, command, args).unwrap()
    };
    console(
        "source",
        "connect_database",
        json!({"config": fixture.config}),
    );
    let rows = console(
        "source",
        "execute_query",
        json!({"sql":"SELECT species FROM birds ORDER BY id"}),
    );
    let export = json!({
        "exportId":"birds-export", "format":"csv", "scope":"all",
        "token":rows["statements"][0]["exportToken"]
    });
    let csv_path = directory.path().join("chosen.csv");
    choices.select("Export Query Results", Some(&csv_path));
    let csv = console("source", "export_result", json!({"request": export}));
    assert_eq!(csv["rows"], 2);
    assert_eq!(csv["path"], json!(csv_path));
    assert_eq!(
        fs::read_to_string(&csv_path).unwrap(),
        "species\r\ntern\r\nauk\r\n"
    );
    assert_eq!(
        console(
            "source",
            "cancel_result_export",
            json!({"exportId":"birds-export"})
        ),
        false
    );

    let mut backup = options;
    backup["format"] = json!("custom");
    backup["content"] = json!("all");
    let archive = directory.path().join("selected.dump");
    choices.select("Back Up Database", Some(&archive));
    let saved = invoke(
        &editor,
        "backup_database",
        json!({
            "config":fixture.config,"options":backup,"requestId":"backup-birds"
        }),
    )
    .unwrap();
    choices.select("Choose PostgreSQL Backup", Some(&archive));
    let file = invoke(&editor, "choose_backup_file", json!({})).unwrap();
    assert_eq!(file["bytes"], saved["bytes"]);
    assert_eq!(file["path"], json!(archive));
    assert_eq!(file["format"], "custom");
    let restore_tool = postgres_bin().join("pg_restore");
    let entries = invoke(
        &editor,
        "list_backup_contents",
        json!({"file": file, "toolPath": restore_tool}),
    )
    .unwrap();
    let entries = entries.as_array().unwrap();
    assert!(entries.iter().any(|entry| {
        entry["label"]
            .as_str()
            .unwrap()
            .contains("TABLE DATA public birds ")
    }));
    assert!(
        !entries
            .iter()
            .any(|entry| entry["label"].as_str().unwrap().contains("sightings"))
    );

    console("observer", "connect_database", json!({"config":target}));
    let restore = json!({
        "config":target,"requestId":"restore-birds",
        "options":{"file":file,"content":"all","clean":false,"includeOwner":false,"includePrivileges":false,"toolPath":restore_tool}
    });
    console("source", "execute_query", json!({"sql":"BEGIN"}));
    let denied = invoke(&editor, "restore_database", restore.clone()).unwrap_err();
    assert!(
        denied["message"]
            .as_str()
            .unwrap()
            .to_lowercase()
            .contains("transaction"),
        "{denied}"
    );
    console("source", "finish_transaction", json!({"commit":false}));
    invoke(&editor, "restore_database", restore).unwrap();
    let observed = console(
        "observer",
        "execute_query",
        json!({"sql":"SELECT species FROM birds ORDER BY id"}),
    );
    assert_eq!(
        observed["statements"][0]["rows"],
        json!([["tern"], ["auk"]])
    );
    let unrelated = console(
        "observer",
        "execute_query",
        json!({"sql":"SELECT to_regclass('public.sightings')"}),
    );
    assert_eq!(unrelated["statements"][0]["rows"], json!([[null]]));
}

#[test]
fn canceled_transfer_choosers_return_the_renderer_contract_and_errors_leave_destination_intact() {
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let editor = window(&app, "main");
    invoke(&editor, "load_workspace", json!({})).unwrap();
    let choices = app.state::<DialogChoices<&'static str>>();
    let config = json!({"name":"Offline","host":"127.0.0.1","port":1,"database":"fixture","user":"test","password":"","tls":"disable"});
    let options = json!({"scope":{"kind":"database"},"includeOwner":false,"includePrivileges":false,"format":"custom","content":"all"});
    for (title, command, args) in [
        ("Choose SSH private key", "choose_ssh_key", json!({})),
        ("Choose PostgreSQL Backup", "choose_backup_file", json!({})),
        (
            "Choose PostgreSQL Directory Backup",
            "choose_backup_directory",
            json!({}),
        ),
        (
            "Export DDL",
            "export_ddl",
            json!({"config":config,"options":options}),
        ),
        (
            "Back Up Database",
            "backup_database",
            json!({"requestId":"canceled","config":config,"options":options}),
        ),
        (
            "Export Query Results",
            "export_result",
            json!({"request":{"exportId":"canceled","scope":"loaded","format":"csv","columns":["id"],"rows":[["1"]]}}),
        ),
    ] {
        choices.select(title, None);
        assert_eq!(invoke(&editor, command, args), Ok(Value::Null), "{command}");
    }
    assert_eq!(
        invoke(
            &editor,
            "cancel_database_tool",
            json!({"requestId":"canceled"})
        ),
        Ok(json!(false))
    );
    let other = window(&app, "project-observer");
    let operations = app.state::<crate::pg_tools::ToolOperations>();
    let running = operations
        .start(editor.label(), "in-progress".into())
        .unwrap();
    for (window, id, canceled) in [
        (&other, "in-progress", false),
        (&editor, "earlier-operation", false),
        (&editor, "in-progress", true),
    ] {
        assert_eq!(
            invoke(window, "cancel_database_tool", json!({"requestId":id})),
            Ok(json!(canceled))
        );
        assert_eq!(*running.cancelled.borrow(), canceled);
    }
    choices.select("Export query results", None);
    assert_eq!(
        invoke(&editor, "export_csv", json!({"csv":"unwritten"})),
        Ok(json!(false))
    );
    let path = directory.path().join("kept.csv");
    choices.select("Export query results", Some(&path));
    assert_eq!(
        invoke(&editor, "export_csv", json!({"csv":"id\r\n7\r\n"})),
        Ok(json!(true))
    );
    let mut invalid = options;
    invalid["pgDumpPath"] = json!(directory.path().join("missing").join("pg_dump"));
    choices.select("Export DDL", Some(&path));
    let error = invoke(
        &editor,
        "export_ddl",
        json!({"config":config,"options":invalid}),
    )
    .unwrap_err();
    assert!(
        error["message"].as_str().unwrap().contains("pg_dump"),
        "{error}"
    );
    assert_eq!(fs::read_to_string(path).unwrap(), "id\r\n7\r\n");
}
