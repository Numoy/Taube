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
        json!({"path": unauthorized, "sql": "SELECT 1;", "baseline": Value::Null}),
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
            json!({"path": "relative.sql", "sql": "SELECT 1;", "baseline": Value::Null}),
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
            json!({"path": &folder, "sql": "SELECT 1;", "baseline": Value::Null}),
        )
        .unwrap_err(),
        json!("Select a regular SQL file.")
    );

    let mut workspace = invoke(&editor, "load_workspace", json!({})).unwrap();
    let project_id = workspace["activeProjectId"].as_str().unwrap().to_owned();
    workspace["projects"][0]["tabs"][0]["path"] = json!(unauthorized);
    assert!(invoke(&editor, "save_workspace", json!({"workspace": workspace})).is_err());
    assert!(
        invoke(
            &editor,
            "save_sql_file",
            json!({"path": unauthorized, "sql": "SELECT 2;", "baseline": Value::Null}),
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
            "baseline": {"path": &folder_file, "sql": "SELECT 10;"}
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
                "path": &folder_file,
                "sql": "SELECT 12;",
                "baseline": {"path": &folder_file, "sql": "SELECT 11;"}
            }),
        )
        .is_err()
    );
    assert_eq!(fs::read_to_string(&folder_file).unwrap(), "SELECT 11;");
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

#[test]
fn unapproved_tab_paths_cannot_be_persisted_or_granted_by_reloading_or_switching_projects() {
    let directory = tempfile::tempdir().unwrap();
    let host = app(directory.path());
    let editor = window(&host, "main");
    let path = directory.path().join("unapproved.sql");
    fs::write(&path, "SELECT 'original';").unwrap();
    let original = invoke(&editor, "load_workspace", json!({})).unwrap();
    let original_id = original["activeProjectId"].clone();
    let mut changed = original.clone();
    changed["projects"][0]["tabs"][0]["path"] = json!(path);
    assert!(invoke(&editor, "save_workspace", json!({"workspace": changed})).is_err());
    assert_eq!(
        invoke(&editor, "load_workspace", json!({})).unwrap(),
        original
    );

    let mut project = changed["projects"][0].clone();
    project["id"] = json!("other");
    project["name"] = json!("Other");
    assert!(
        invoke(
            &editor,
            "create_project",
            json!({"project": project, "separateWindow": false})
        )
        .is_err()
    );
    project["tabs"][0]["path"] = Value::Null;
    invoke(
        &editor,
        "create_project",
        json!({"project": project, "separateWindow": false}),
    )
    .unwrap();
    invoke(&editor, "switch_project", json!({"id": original_id})).unwrap();
    invoke(&editor, "load_workspace", json!({})).unwrap();
    let save = json!({"path": path, "sql": "SELECT 'draft';", "baseline": Value::Null});
    assert_eq!(
        invoke(&editor, "save_sql_file", save.clone()),
        Err(json!("Use Save As to choose this SQL file destination."))
    );
    drop(editor);
    drop(host);

    let restarted = app(directory.path());
    let editor = window(&restarted, "main");
    let reloaded = invoke(&editor, "load_workspace", json!({})).unwrap();
    assert!(
        reloaded["projects"]
            .as_array()
            .unwrap()
            .iter()
            .all(|project| project["tabs"][0]["path"].is_null())
    );
    assert_eq!(
        invoke(&editor, "save_sql_file", save),
        Err(json!("Use Save As to choose this SQL file destination."))
    );
    assert_eq!(fs::read_to_string(path).unwrap(), "SELECT 'original';");
}

#[test]
fn legacy_and_native_chosen_sql_paths_survive_workspace_saves_and_restart() {
    let directory = tempfile::tempdir().unwrap();
    let host = app(directory.path());
    let legacy_path = directory.path().join("legacy.sql");
    fs::write(&legacy_path, "SELECT 'legacy';").unwrap();
    let mut legacy = projects::default_workspace(Vec::new());
    legacy.projects[0].tabs[0].path = Some(legacy_path.to_string_lossy().into_owned());
    legacy.projects[0].tabs[0].sql = "SELECT 'unsaved legacy draft';".into();
    projects::save_workspace(
        &ipc::workspace::workspace_path(host.handle()).unwrap(),
        legacy,
    )
    .unwrap();
    let editor = window(&host, "main");
    let mut workspace = invoke(&editor, "load_workspace", json!({})).unwrap();
    assert_eq!(
        workspace["projects"][0]["tabs"][0]["sql"],
        "SELECT 'unsaved legacy draft';"
    );
    fs::remove_file(&legacy_path).unwrap();
    invoke(&editor, "save_workspace", json!({"workspace": workspace})).unwrap();
    let selected = directory.path().join("selected.sql");
    fs::write(&selected, "SELECT 'selected';").unwrap();
    host.state::<WorkspaceChoices>()
        .select(WorkspaceDialog::Open, Some(&selected));
    invoke(&editor, "open_sql_file", json!({})).unwrap();
    workspace["projects"][0]["tabs"][0]["path"] = json!(selected);
    invoke(&editor, "save_workspace", json!({"workspace": workspace})).unwrap();
    drop(editor);
    drop(host);

    let restarted = app(directory.path());
    let editor = window(&restarted, "main");
    let reloaded = invoke(&editor, "load_workspace", json!({})).unwrap();
    assert_eq!(reloaded["projects"][0]["tabs"][0]["path"], json!(selected));
    invoke(&editor, "save_sql_file", json!({"path": selected, "sql": "SELECT 'saved';", "baseline": {"path": selected, "sql": "SELECT 'selected';"}})).unwrap();
    assert_eq!(fs::read_to_string(selected).unwrap(), "SELECT 'saved';");
}
