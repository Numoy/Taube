use super::*;
use serde_json::{Value, json};
use std::fs;
use tauri::Manager;

#[test]
fn sql_and_datagrip_ipc_commands_enforce_path_authorization_and_project_cleanup() {
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let editor = window(&app, "main");
    let choices = app.state::<WorkspaceChoices>();
    let datagrip_choices = app.state::<DialogChoices<&'static str>>();

    let unauthorized = directory.path().join("unauthorized.sql");
    fs::write(&unauthorized, "-- untouched").unwrap();
    let error = invoke(
        &editor,
        "save_sql_file",
        json!({"path": unauthorized, "sql": "SELECT 1;", "expected": Value::Null}),
    )
    .unwrap_err();
    assert_eq!(
        error,
        json!("Use Save As to choose this SQL file destination.")
    );
    assert_eq!(fs::read_to_string(&unauthorized).unwrap(), "-- untouched");

    assert_eq!(
        invoke(
            &editor,
            "save_sql_file",
            json!({"path": "relative.sql", "sql": "SELECT 1;", "expected": Value::Null}),
        )
        .unwrap_err(),
        json!("Select an absolute SQL file path.")
    );

    let folder = directory.path().join("sql-scripts");
    fs::create_dir_all(&folder).unwrap();
    assert_eq!(
        invoke(
            &editor,
            "save_sql_file",
            json!({"path": &folder, "sql": "SELECT 1;", "expected": Value::Null}),
        )
        .unwrap_err(),
        json!("Select a regular SQL file.")
    );

    let mut workspace = invoke(&editor, "load_workspace", json!({})).unwrap();
    let project_id = workspace["activeProjectId"].as_str().unwrap().to_owned();
    workspace["projects"][0]["tabs"][0]["path"] = json!(unauthorized);
    invoke(&editor, "save_workspace", json!({"workspace": workspace})).unwrap();
    assert!(
        invoke(
            &editor,
            "save_sql_file",
            json!({"path": unauthorized, "sql": "SELECT 2;", "expected": Value::Null}),
        )
        .is_err()
    );

    let folder_file = folder.join("report.sql");
    fs::write(&folder_file, "SELECT 10;").unwrap();
    choices.select(WorkspaceDialog::SqlFolder, Some(&folder));
    invoke(
        &editor,
        "add_project_sql_folder",
        json!({"projectId": &project_id}),
    )
    .unwrap();
    let read_back = invoke(
        &editor,
        "read_project_sql_file",
        json!({"projectId": &project_id, "path": &folder_file}),
    )
    .unwrap();
    assert_eq!(read_back["sql"], "SELECT 10;");
    invoke(
        &editor,
        "save_sql_file",
        json!({
            "path": &folder_file,
            "sql": "SELECT 11;",
            "expected": {"path": &folder_file, "sql": "SELECT 10;"}
        }),
    )
    .unwrap();
    assert_eq!(fs::read_to_string(&folder_file).unwrap(), "SELECT 11;");

    let other_file = folder.join("other.sql");
    fs::write(&other_file, "SELECT 20;").unwrap();
    invoke(
        &editor,
        "save_sql_file",
        json!({
            "path": &other_file,
            "sql": "SELECT 21;",
            "baseline": Value::Null
        }),
    )
    .unwrap();
    assert_eq!(fs::read_to_string(&other_file).unwrap(), "SELECT 21;");

    let mut second = invoke(&editor, "load_workspace", json!({})).unwrap()["projects"][0].clone();
    second["id"] = json!("second-project");
    second["name"] = json!("Second");
    second["tabs"][0]["path"] = Value::Null;
    invoke(
        &editor,
        "create_project",
        json!({"project": second, "separateWindow": false}),
    )
    .unwrap();
    invoke(&editor, "switch_project", json!({"id": &project_id})).unwrap();
    invoke(&editor, "remove_project", json!({})).unwrap();
    assert!(
        invoke(
            &editor,
            "save_sql_file",
            json!({
                "path": &other_file,
                "sql": "SELECT 22;",
                "baseline": {"path": &other_file, "sql": "SELECT 21;"}
            }),
        )
        .is_err()
    );
    assert!(
        invoke(
            &editor,
            "read_project_sql_file",
            json!({"path": &folder_file}),
        )
        .is_err()
    );
    assert!(
        app.state::<crate::project_sql::ProjectSqlFolders>()
            .snapshot(
                &crate::ipc::files::project_sql_path(app.handle()).unwrap(),
                &project_id,
                &[],
            )
            .unwrap()
            .roots
            .is_empty()
    );

    let xml_path = directory.path().join("sources.xml");
    fs::write(
        &xml_path,
        include_str!("../../../tests/fixtures/datagrip-project.xml"),
    )
    .unwrap();
    assert!(invoke(&editor, "import_datagrip_file", json!({"path": &xml_path}),).is_err());
    datagrip_choices.select("Import DataGrip data sources", Some(&xml_path));
    let imported = invoke(
        &editor,
        "import_datagrip_file",
        json!({"path": Value::Null}),
    )
    .unwrap();
    assert_eq!(imported["sources"].as_array().unwrap().len(), 1);
}

#[test]
fn lifecycle_status_and_project_rename_commands_behave_consistently() {
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let editor = window(&app, "main");
    let status = invoke(&editor, "update_status", json!({})).unwrap();
    assert_eq!(status["phase"], "idle");

    invoke(&editor, "load_workspace", json!({})).unwrap();
    let renamed = invoke(
        &editor,
        "rename_project",
        json!({"name": "Renamed Project"}),
    )
    .unwrap();
    assert_eq!(renamed["projects"][0]["name"], "Renamed Project");
}
