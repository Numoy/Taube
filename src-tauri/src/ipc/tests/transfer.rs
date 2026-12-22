use super::{DialogChoices, app, invoke, window};
use crate::postgres_fixture::{PostgresFixture, postgres_bin};
use serde_json::{Value, json};
use std::fs;
use tauri::Manager;

#[cfg(unix)]
#[test]
fn replacing_csv_preserves_existing_permissions_and_metadata() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let editor = window(&app, "main");
    let path = directory.path().join("private.csv");
    fs::write(&path, "old export").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    let original = fs::metadata(&path).unwrap();

    #[cfg(target_os = "macos")]
    let metadata_command = |command: &str, args: &[&str]| {
        let output = std::process::Command::new(command)
            .args(args)
            .arg(&path)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap()
    };
    #[cfg(target_os = "macos")]
    let original_acl = {
        metadata_command("/bin/chmod", &["+a", "everyone deny execute"]);
        metadata_command(
            "/usr/bin/xattr",
            &["-w", "com.taube.test-note", "preserved"],
        );
        metadata_command("/bin/ls", &["-le"])
            .lines()
            .skip(1)
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };

    app.state::<DialogChoices<&'static str>>()
        .select("Export query results", Some(&path));
    assert_eq!(
        invoke(&editor, "export_csv", json!({"csv":"id\r\n7\r\n"})),
        Ok(json!(true))
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), "id\r\n7\r\n");
    let replaced = fs::metadata(&path).unwrap();
    assert_eq!(replaced.mode() & 0o777, 0o600);
    assert_eq!(replaced.uid(), original.uid());
    assert_eq!(replaced.gid(), original.gid());
    #[cfg(target_os = "macos")]
    {
        assert!(!original_acl.is_empty());
        let replaced_acl = metadata_command("/bin/ls", &["-le"])
            .lines()
            .skip(1)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        assert_eq!(replaced_acl, original_acl);
        assert_eq!(
            metadata_command("/usr/bin/xattr", &["-p", "com.taube.test-note"]),
            "preserved\n"
        );
    }
}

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
    {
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
    let mut invalid = options.clone();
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
    assert_eq!(fs::read_to_string(&path).unwrap(), "id\r\n7\r\n");

    let unchosen = directory.path().join("unchosen.dump");
    fs::write(&unchosen, b"PGDMP\x01\x0e").unwrap();
    let backup_file = json!({"path": &unchosen, "format": "custom", "bytes": 7});
    for (command, args) in [
        (
            "list_backup_contents",
            json!({"file": &backup_file, "toolPath": Value::Null}),
        ),
        (
            "restore_database",
            json!({
                "requestId": "unapproved-backup",
                "config": config,
                "options": {
                    "file": &backup_file,
                    "content": "all",
                    "clean": false,
                    "includeOwner": false,
                    "includePrivileges": false,
                    "toolPath": Value::Null
                }
            }),
        ),
    ] {
        let denied = invoke(&editor, command, args).unwrap_err();
        assert!(
            denied["message"].as_str().unwrap().contains("backup again"),
            "{command}: {denied}"
        );
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let untrusted_bin = directory.path().join("untrusted-bin");
        fs::create_dir_all(&untrusted_bin).unwrap();
        let fake_dump = untrusted_bin.join("pg_dump");
        let fake_restore = untrusted_bin.join("pg_restore");
        let fake_psql = untrusted_bin.join("psql");
        for exe in [&fake_dump, &fake_restore, &fake_psql] {
            fs::write(exe, "#!/bin/sh\nexit 1\n").unwrap();
            fs::set_permissions(exe, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let mut bad_ddl = options.clone();
        bad_ddl["pgDumpPath"] = json!(&fake_dump);
        choices.select("Export DDL", Some(&path));
        let err = invoke(
            &editor,
            "export_ddl",
            json!({"config": config, "options": bad_ddl}),
        )
        .unwrap_err();
        assert!(
            err["message"]
                .as_str()
                .unwrap()
                .contains("trusted installation"),
            "{err}"
        );

        let alias_dir = directory.path().join("alias-bin");
        fs::create_dir_all(&alias_dir).unwrap();
        let symlink_dump = alias_dir.join("pg_dump");
        std::os::unix::fs::symlink("/usr/bin/true", &symlink_dump).unwrap();
        let mut alias_ddl = options.clone();
        alias_ddl["pgDumpPath"] = json!(&symlink_dump);
        choices.select("Export DDL", Some(&path));
        let err = invoke(
            &editor,
            "export_ddl",
            json!({"config": config, "options": alias_ddl}),
        )
        .unwrap_err();
        assert!(
            err["message"]
                .as_str()
                .unwrap()
                .contains("trusted installation"),
            "{err}"
        );

        let writable_restore = alias_dir.join("pg_restore");
        fs::write(&writable_restore, "#!/bin/sh\nexit 1\n").unwrap();
        fs::set_permissions(&writable_restore, fs::Permissions::from_mode(0o777)).unwrap();
        let dir_backup = directory.path().join("dir-backup");
        fs::create_dir_all(&dir_backup).unwrap();
        fs::write(dir_backup.join("toc.dat"), b"PGDMP").unwrap();
        choices.select("Choose PostgreSQL Directory Backup", Some(&dir_backup));
        let approved_dir = invoke(&editor, "choose_backup_directory", json!({})).unwrap();
        let err = invoke(
            &editor,
            "list_backup_contents",
            json!({"file": &approved_dir, "toolPath": &writable_restore}),
        )
        .unwrap_err();
        assert!(
            err["message"]
                .as_str()
                .unwrap()
                .contains("trusted installation"),
            "{err}"
        );

        choices.select("Back Up Database", Some(&path));
        let err = invoke(
            &editor,
            "backup_database",
            json!({"requestId": "untrusted-dump", "config": config, "options": {
                "scope": {"kind": "database"},
                "includeOwner": false,
                "includePrivileges": false,
                "pgDumpPath": &fake_dump,
                "format": "custom",
                "content": "all",
                "globals": false
            }}),
        )
        .unwrap_err();
        assert!(
            err["message"]
                .as_str()
                .unwrap()
                .contains("trusted installation"),
            "{err}"
        );

        choices.select("Choose PostgreSQL Backup", Some(&unchosen));
        let approved = invoke(&editor, "choose_backup_file", json!({})).unwrap();
        let err = invoke(
            &editor,
            "list_backup_contents",
            json!({"file": &approved, "toolPath": &fake_restore}),
        )
        .unwrap_err();
        assert!(
            err["message"]
                .as_str()
                .unwrap()
                .contains("trusted installation"),
            "{err}"
        );

        let plain_backup = directory.path().join("plain.sql");
        fs::write(&plain_backup, "SELECT 1;\n").unwrap();
        choices.select("Choose PostgreSQL Backup", Some(&plain_backup));
        let approved_plain = invoke(&editor, "choose_backup_file", json!({})).unwrap();
        let err = invoke(
            &editor,
            "restore_database",
            json!({
                "requestId": "untrusted-psql",
                "config": config,
                "options": {
                    "file": &approved_plain,
                    "content": "all",
                    "clean": false,
                    "includeOwner": false,
                    "includePrivileges": false,
                    "toolPath": &fake_psql
                }
            }),
        )
        .unwrap_err();
        assert!(
            err["message"]
                .as_str()
                .unwrap()
                .contains("trusted installation"),
            "{err}"
        );
        let mut globals_options = options.clone();
        globals_options["globals"] = json!(true);
        globals_options["export"] = json!({"pgDumpPath": &fake_dump});
        globals_options["pgDumpPath"] = json!(&fake_dump);
        let globals_target = directory.path().join("globals.sql");
        choices.select("Back Up Database", Some(&globals_target));
        let err = invoke(
            &editor,
            "backup_database",
            json!({
                "requestId": "untrusted-pg-dumpall",
                "config": config,
                "options": globals_options
            }),
        )
        .unwrap_err();
        assert!(
            err["message"].as_str().unwrap().contains("pg_dumpall"),
            "{err}"
        );
    }
}

#[test]
fn bulk_import_health_channels_and_client_import_ipc_commands_enforce_boundaries() {
    let (fixture, setup) = tauri::async_runtime::block_on(PostgresFixture::start());
    tauri::async_runtime::block_on(
        setup.execute("CREATE TABLE ipc_items(id int PRIMARY KEY, label text);".into()),
    )
    .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let editor = window(&app, "main");
    let choices = app.state::<DialogChoices<&'static str>>();

    let discovered = invoke(&editor, "discover_local_postgres", json!({})).unwrap();
    assert!(discovered.is_array());

    let parsed = invoke(
        &editor,
        "import_client_text",
        json!({"format": "pgservice", "content": "[analytics]\nhost=localhost\nport=5432\ndbname=app\nuser=u\n"}),
    )
    .unwrap();
    assert_eq!(parsed["sources"].as_array().unwrap().len(), 1);

    let tp_file = directory.path().join("tp.plist");
    fs::write(&tp_file, "<plist><dict><key>Driver</key><string>PostgreSQL</string><key>ServerAddress</key><string>localhost</string></dict></plist>").unwrap();
    let db_file = directory.path().join("db.json");
    fs::write(
        &db_file,
        r#"{"connections":{"1":{"provider":"postgresql","configuration":{"host":"localhost"}}}}"#,
    )
    .unwrap();
    let pga_file = directory.path().join("pga.json");
    fs::write(&pga_file, r#"{"Servers":{"1":{"Host":"localhost"}}}"#).unwrap();
    let pgp_file = directory.path().join("pgpass.txt");
    fs::write(&pgp_file, "localhost:5432:postgres:u:secret\n").unwrap();
    let svc_file = directory.path().join("svc.conf");
    fs::write(&svc_file, "[s]\nhost=localhost\n").unwrap();

    for (format, title, file_path) in [
        ("tableplus", "Import TablePlus Connections.plist", &tp_file),
        ("dbeaver", "Import DBeaver data-sources.json", &db_file),
        ("pgadmin", "Import pgAdmin servers.json", &pga_file),
        ("pgpass", "Import .pgpass file", &pgp_file),
        ("pgservice", "Import pg_service.conf", &svc_file),
    ] {
        choices.select(title, Some(file_path));
        let imported = invoke(&editor, "import_client_file", json!({"format": format})).unwrap();
        assert_eq!(imported["sources"].as_array().unwrap().len(), 1);
    }
    choices.select("Import .pgpass file", None);
    assert_eq!(
        invoke(&editor, "import_client_file", json!({"format": "pgpass"})).unwrap(),
        Value::Null
    );

    let csv_path = directory.path().join("ipc.csv");
    fs::write(&csv_path, "id,label\n1,one\n2,two\n").unwrap();
    let unapproved = invoke(
        &editor,
        "bulk_import_table",
        json!({
            "config": fixture.config,
            "options": {
                "path": csv_path,
                "schema": "public",
                "table": "ipc_items",
                "format": "csv",
                "delimiter": ",",
                "hasHeader": true,
                "nullString": "",
                "columns": ["id", "label"],
                "dryRun": true
            }
        }),
    )
    .unwrap_err();
    assert!(unapproved["message"].as_str().unwrap().contains("again"));

    choices.select("Choose Data File to Import", None);
    assert_eq!(
        invoke(&editor, "choose_bulk_import_file", json!({})).unwrap(),
        Value::Null
    );

    choices.select("Choose Data File to Import", Some(&csv_path));
    let preview = invoke(&editor, "choose_bulk_import_file", json!({})).unwrap();
    assert_eq!(preview["name"], json!("ipc.csv"));

    let imported = invoke(
        &editor,
        "bulk_import_table",
        json!({
            "config": fixture.config,
            "options": {
                "path": csv_path,
                "schema": "public",
                "table": "ipc_items",
                "format": "csv",
                "delimiter": ",",
                "hasHeader": true,
                "nullString": "",
                "columns": ["id", "label"],
                "dryRun": false
            }
        }),
    )
    .unwrap();
    assert_eq!(imported["rows"], json!(2));

    let health = invoke(
        &editor,
        "database_health",
        json!({"config": fixture.config}),
    )
    .unwrap();
    assert!(health["storage"].is_array());

    let subscribed = invoke(
        &editor,
        "start_channel_listener",
        json!({"config": fixture.config, "channel": "ipc_chan"}),
    )
    .unwrap();
    assert_eq!(subscribed, json!(["ipc_chan"]));

    invoke(
        &editor,
        "send_channel_notification",
        json!({"config": fixture.config, "channel": "ipc_chan", "payload": "hi"}),
    )
    .unwrap();

    let after_stop = invoke(
        &editor,
        "stop_channel_listener",
        json!({"channel": "ipc_chan"}),
    )
    .unwrap();
    assert_eq!(after_stop, json!([]));
}
