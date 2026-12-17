use super::{app, invoke, window};
use crate::database::TlsMode;
use crate::postgres_fixture::PostgresFixture;
use crate::windows::ProjectWindows;
use serde_json::{Value, json};
use tauri::Manager;

#[test]
fn query_grid_and_transaction_commands_share_the_originating_session() {
    let (mut database, setup) = tauri::async_runtime::block_on(PostgresFixture::start());
    tauri::async_runtime::block_on(setup.execute("CREATE TABLE notes (id integer PRIMARY KEY, note text); INSERT INTO notes VALUES (1, 'first'), (2, 'second')".into())).unwrap();
    database.config.ssl_root_cert = Some(database.enable_tls().to_string_lossy().into_owned());
    database.config.tls = TlsMode::VerifyCa;
    let temp = tempfile::tempdir().unwrap();
    let app = app(temp.path());
    let editor = window(&app, "main");
    let workspace = invoke(&editor, "load_workspace", json!({})).unwrap();
    let mut second = workspace["projects"][0].clone();
    second["id"] = json!("observer");
    second["name"] = json!("Observer");
    invoke(
        &editor,
        "create_project",
        json!({"project":second, "separateWindow":true}),
    )
    .unwrap();
    let observer = app
        .get_webview_window(&app.state::<ProjectWindows>().owner("observer").unwrap())
        .unwrap();
    let args = json!({ "config": database.config, "sessionId": "notes-console" });
    let session = invoke(&editor, "connect_database", args.clone()).unwrap();
    let other_session = invoke(&observer, "connect_database", args).unwrap();

    let call = |window, command, mut args: Value| {
        args["sessionId"] = json!("notes-console");
        invoke(window, command, args).unwrap()
    };
    let persisted = || {
        call(
            &observer,
            "execute_query",
            json!({"sql": "SELECT note FROM notes ORDER BY id"}),
        )["statements"][0]["rows"]
            .clone()
    };
    let table = || {
        call(
            &editor,
            "open_table",
            json!({"schema":"public","table":"notes"}),
        )["statements"][0]
            .clone()
    };
    assert_eq!(
        call(&editor, "set_search_path", json!({"searchPath":"public"})),
        json!(["public"])
    );
    let schema = call(&editor, "get_schema", json!({}));
    assert!(
        schema["tables"]
            .as_array()
            .unwrap()
            .iter()
            .any(|table| table["name"] == "notes")
    );
    let original = table();
    let id = &original["edit"]["resultId"];
    call(
        &editor,
        "manage_grid_results",
        json!({"retain":[id],"release":[]}),
    );
    let page = call(
        &editor,
        "grid_page",
        json!({"token":original["page"]["token"],"offset":0,"limit":1,"sort":[{"column":0,"direction":"desc"}]}),
    );
    assert_eq!(page["statements"][0]["rows"][0][1], "second");
    let spec = call(&editor, "describe_grid_result", json!({"resultId":id}));
    let reopened = call(&editor, "restore_grid_result", json!({"spec":spec}));
    assert_eq!(
        reopened["statements"][0]["rows"],
        page["statements"][0]["rows"]
    );
    let edit = json!({"kind":"update","row":0,"values":[{"column":1,"value":{"kind":"value","value":"changed"}}]});
    for commit in [false, true] {
        let ordered = call(
            &editor,
            "grid_page",
            json!({"token":table()["page"]["token"],"offset":0,"limit":2,"sort":[{"column":0,"direction":"asc"}]}),
        );
        let updated = call(
            &editor,
            "submit_grid",
            json!({"token":ordered["statements"][0]["edit"]["token"],"changes":[edit]}),
        );
        assert_eq!(updated["statements"][0]["rows"][0][1], "changed");
        assert_eq!(
            call(&editor, "transaction_status", json!({}))["gridPending"],
            true
        );
        assert_eq!(
            call(&observer, "transaction_status", json!({}))["gridPending"],
            false
        );
        assert_eq!(persisted(), json!([["first"], ["second"]]));
        assert_eq!(
            call(&editor, "finish_transaction", json!({"commit":commit}))["state"],
            "idle"
        );
        let expected = if commit { "changed" } else { "first" };
        assert_eq!(persisted(), json!([[expected], ["second"]]));
    }
    let refreshed = call(&editor, "refresh_grid_result", json!({"resultId":id}));
    assert_eq!(refreshed["statements"][0]["rows"][0][1], "second");
    call(
        &editor,
        "manage_grid_results",
        json!({"release":[id],"retain":[]}),
    );
    assert!(
        invoke(
            &editor,
            "refresh_grid_result",
            json!({"resultId":id,"sessionId":"notes-console"})
        )
        .is_err()
    );
    assert_eq!(call(&editor, "cancel_query", json!({})), false);
    let stale = invoke(&editor,"transform_postgis_geometries",
        json!({"sessionId":"notes-console","connectionId":other_session["sessionId"],"geometries":["SRID=3857;POINT(0 0)"],"targetSrid":4326}),
    ).unwrap_err();
    assert!(
        stale["message"]
            .as_str()
            .unwrap()
            .contains("connection changed")
    );
    let transform_err = invoke(
        &editor,
        "transform_postgis_geometries",
        json!({"sessionId": "notes-console", "connectionId": session["sessionId"], "geometries": ["SRID=3857;POINT(0 0)"], "targetSrid": 4326}),
    )
    .unwrap_err();
    assert!(
        transform_err["message"]
            .as_str()
            .unwrap()
            .contains("PostGIS")
    );
    let tile_err = invoke(
        &editor,
        "fetch_map_tile",
        json!({"provider": "custom", "z": 0, "x": 0, "y": 0}),
    )
    .unwrap_err();
    assert!(
        tile_err["message"]
            .as_str()
            .unwrap()
            .contains("Unsupported")
    );
    call(&editor, "disconnect_database", json!({}));
    assert_eq!(persisted(), json!([["changed"], ["second"]]));
}

#[test]
fn explorer_and_navigation_commands_describe_the_same_postgres_objects() {
    let (database, setup) = tauri::async_runtime::block_on(PostgresFixture::start());
    tauri::async_runtime::block_on(setup.execute("CREATE TABLE topics (id integer PRIMARY KEY, title text); CREATE VIEW topic_titles AS SELECT title FROM topics".into())).unwrap();
    let temp = tempfile::tempdir().unwrap();
    let app = app(temp.path());
    let editor = window(&app, "main");
    let request = |command, mut args: Value| {
        args["config"] = json!(database.config);
        invoke(&editor, command, args)
    };
    let probe = request("test_database_connection", json!({})).unwrap();
    assert_eq!(probe["database"], "postgres");
    let catalog = request("introspect_source", json!({})).unwrap();
    let relation = catalog["tables"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["schema"] == "public" && t["name"] == "topics")
        .unwrap();
    let table = request(
        "introspect_table",
        json!({"schema":"public","table":"topics"}),
    )
    .unwrap();
    assert_eq!(table["columns"], relation["columns"]);
    assert_eq!(table["columns"][1]["name"], "title");
    assert_eq!(
        request(
            "introspect_table",
            json!({"schema":"public","table":"absent"})
        ),
        Ok(Value::Null)
    );
    let snapshot = request("schema_structure", json!({"schema":"public"})).unwrap();
    assert!(
        snapshot["tables"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["name"] == "topics")
    );
    let rows = request(
        "table_comparison_rows",
        json!({"schema":"public","table":"topics"}),
    )
    .unwrap();
    assert_eq!(rows["rows"], json!([]));
    assert_eq!(rows["columns"][1]["name"], "title");
    let target = json!({"schema":"public","name":"topics","kind":"table"});
    let definition = request("get_object_definition", json!({"target":target})).unwrap();
    assert_eq!(definition["target"]["name"], "topics");
    assert!(definition["sql"].as_str().unwrap().contains("CREATE TABLE"));
    let usages = request("get_object_usages", json!({"target":target})).unwrap();
    assert!(
        usages["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|usage| usage["target"]["name"] == "topic_titles")
    );
    let missing = request(
        "get_object_definition",
        json!({"target":{"schema":"public","name":"absent","kind":"table"}}),
    )
    .unwrap_err();
    assert_eq!(missing["code"], "OBJECT_NOT_FOUND");
    let activity = request("server_activity", json!({})).unwrap();
    assert!(
        activity["backends"]
            .as_array()
            .unwrap()
            .iter()
            .any(|backend| backend["database"] == "postgres")
    );
}
