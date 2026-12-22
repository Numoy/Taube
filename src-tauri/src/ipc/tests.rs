mod assistant_commands;
mod authorization;
mod database;
mod transfer;

use crate::ipc::files::WorkspaceDialog;
use crate::windows::ProjectWindows;
use crate::*;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::WebviewWindow;
use tauri::test::MockRuntime;

pub(super) struct DialogChoices<D>(Mutex<Option<(D, Option<PathBuf>)>>);

pub(super) type WorkspaceChoices = DialogChoices<WorkspaceDialog>;

impl<D> Default for DialogChoices<D> {
    fn default() -> Self {
        Self(Mutex::default())
    }
}

impl<D: PartialEq + std::fmt::Debug> DialogChoices<D> {
    pub(super) fn select(&self, dialog: D, path: Option<&Path>) {
        let previous = self
            .0
            .lock()
            .unwrap()
            .replace((dialog, path.map(Path::to_owned)));
        assert!(previous.is_none(), "Previous file choice was not consumed");
    }

    pub(super) fn take(&self, dialog: D) -> Option<PathBuf> {
        let (expected, path) = self
            .0
            .lock()
            .unwrap()
            .take()
            .expect("Unexpected file dialog");
        assert_eq!(dialog, expected);
        path
    }
}

pub(crate) fn app(directory: &Path) -> tauri::App<MockRuntime> {
    let mut context = application_context();
    context.config_mut().identifier = "local.taube.ipc-tests".into();
    context.config_mut().app.app_directories_override = Some(
        tauri::utils::config::AppDirectoriesOverride::Root(directory.to_owned()),
    );
    tauri::test::mock_builder()
        .manage(assistant::Assistant::default())
        .manage(ai::cloud::CloudState::default())
        .manage(ai::grants::Grants::default())
        .manage(StartupImportError::default())
        .manage(completion_learning::CompletionLearning::default())
        .manage(project_sql::ProjectSqlFolders::default())
        .manage(ipc::files::AuthorizedSqlPaths::default())
        .manage(ipc::transfers::AuthorizedBackupPaths::default())
        .manage(ipc::imports::DiscoveredDataGripPaths::default())
        .manage(WorkspaceChoices::default())
        .manage(DialogChoices::<&'static str>::default())
        .manage(pg_tools::ToolOperations::default())
        .manage(ProjectWindows::default())
        .manage(updates::Updates::default())
        .manage(map_tiles::MapTileCache::default())
        .manage(crate::database::ChannelListeners::default())
        .invoke_handler(tauri::generate_handler![
            ipc::assistant::assistant_status,
            ipc::assistant::download_assistant_model,
            ipc::assistant::remove_assistant_model,
            ipc::assistant::cancel_assistant,
            ipc::assistant::generate_query,
            ipc::assistant::ai_inline,
            ipc::assistant::ai_chat,
            ipc::assistant::ai_cloud_status,
            ipc::assistant::configure_ai_cloud,
            ai::grants::installed_assistant_status,
            ai::grants::configure_installed_assistant,
            ipc::files::add_project_sql_folder,
            ipc::files::remove_project_sql_folder,
            ipc::files::project_sql_files,
            ipc::files::read_project_sql_file,
            ipc::files::export_project_package,
            ipc::files::import_project_package,
            ipc::files::open_sql_file,
            ipc::files::save_sql_file,
            ipc::transfers::choose_ssh_key,
            ipc::transfers::export_ddl,
            ipc::transfers::backup_database,
            ipc::transfers::choose_backup_file,
            ipc::transfers::choose_backup_directory,
            ipc::transfers::list_backup_contents,
            ipc::transfers::restore_database,
            ipc::transfers::cancel_database_tool,
            ipc::transfers::export_result,
            ipc::transfers::cancel_result_export,
            ipc::transfers::choose_bulk_import_file,
            ipc::transfers::bulk_import_table,
            ipc::transfers::export_csv,
            ipc::queries::connect_database,
            ipc::queries::disconnect_database,
            ipc::queries::execute_query,
            ipc::queries::get_schema,
            ipc::queries::test_database_connection,
            ipc::queries::introspect_source,
            ipc::queries::introspect_table,
            ipc::queries::schema_structure,
            ipc::queries::table_comparison_rows,
            ipc::queries::get_object_definition,
            ipc::queries::get_object_usages,
            ipc::queries::server_activity,
            ipc::queries::database_health,
            ipc::queries::start_channel_listener,
            ipc::queries::stop_channel_listener,
            ipc::queries::send_channel_notification,
            ipc::queries::open_table,
            ipc::queries::grid_page,
            ipc::queries::manage_grid_results,
            ipc::queries::refresh_grid_result,
            ipc::queries::describe_grid_result,
            ipc::queries::restore_grid_result,
            ipc::queries::submit_grid,
            ipc::queries::transaction_status,
            ipc::queries::finish_transaction,
            ipc::queries::set_search_path,
            ipc::queries::cancel_query,
            ipc::queries::transform_postgis_geometries,
            ipc::queries::fetch_map_tile,
            ipc::queries::close_database_session,
            ipc::queries::database_session_statuses,
            ipc::imports::discover_datagrip,
            ipc::imports::discover_local_postgres,
            ipc::imports::import_client_file,
            ipc::imports::import_client_text,
            ipc::imports::import_datagrip_file,
            ipc::imports::import_datagrip_xml,
            ipc::imports::import_datagrip_credentials,
            ipc::lifecycle::update_status,
            ipc::lifecycle::install_update,
            ipc::lifecycle::request_quit,
            ipc::lifecycle::quit_ready,
            ipc::workspace::load_credentials,
            ipc::workspace::save_credentials,
            ipc::workspace::delete_credentials,
            ipc::workspace::load_profiles,
            ipc::workspace::save_profiles,
            ipc::workspace::load_completion_learning,
            ipc::workspace::record_completion_selection,
            ipc::workspace::configure_completion_learning,
            ipc::workspace::load_workspace,
            ipc::workspace::save_workspace,
            ipc::workspace::switch_project,
            ipc::workspace::rename_project,
            ipc::workspace::create_project,
            ipc::workspace::remove_project,
            ipc::workspace::open_project_window,
        ])
        .build(context)
        .unwrap()
}

pub(crate) fn window(app: &tauri::App<MockRuntime>, label: &str) -> WebviewWindow<MockRuntime> {
    tauri::WebviewWindowBuilder::new(app, label, Default::default())
        .build()
        .unwrap()
}

pub(crate) fn invoke(
    window: &WebviewWindow<MockRuntime>,
    cmd: &str,
    args: Value,
) -> Result<Value, Value> {
    tauri::test::get_ipc_response(
        window,
        tauri::webview::InvokeRequest {
            cmd: cmd.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: tauri::ipc::InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.into(),
        },
    )
    .map(|response| response.deserialize().unwrap())
}

#[test]
fn sql_open_and_save_return_the_renderer_contract_and_preserve_utf8() {
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let window = window(&app, "main");
    let choices = app.state::<WorkspaceChoices>();
    let path = directory.path().join("query.sql");
    let sql = "SELECT '水';";
    choices.select(WorkspaceDialog::Save, Some(&path));
    assert_eq!(
        invoke(&window, "save_sql_file", json!({"path": null, "sql": sql})),
        Ok(json!({"path": path, "name": "query.sql"}))
    );
    assert_eq!(std::fs::read_to_string(&path).unwrap(), sql);

    let updated = "SELECT 'é';";
    assert_eq!(
        invoke(
            &window,
            "save_sql_file",
            json!({"path": path, "sql": updated})
        ),
        Ok(json!({"path": path, "name": "query.sql"}))
    );
    assert_eq!(std::fs::read_to_string(&path).unwrap(), updated);
    choices.select(WorkspaceDialog::Open, Some(&path));
    assert_eq!(
        invoke(&window, "open_sql_file", json!({})),
        Ok(json!({"path": path, "name": "query.sql", "sql": updated}))
    );

    std::fs::write(&path, [0xff]).unwrap();
    choices.select(WorkspaceDialog::Open, Some(&path));
    assert_eq!(
        invoke(&window, "open_sql_file", json!({})),
        Err(json!("The selected SQL file must use UTF-8 text encoding."))
    );
}

#[test]
fn stale_sql_file_saves_preserve_both_windows_edits() {
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let first = window(&app, "main");
    let second = window(&app, "project-files");
    let choices = app.state::<WorkspaceChoices>();
    let path = directory.path().join("query.sql");
    let original = "SELECT '鳥';\r\nSELECT 2;";
    std::fs::write(&path, format!("\u{feff}{original}")).unwrap();
    choices.select(WorkspaceDialog::Open, Some(&path));
    let opened = invoke(&first, "open_sql_file", json!({})).unwrap();
    assert_eq!(opened["sql"], original);
    let baseline = json!({"path": path, "sql": opened["sql"]});
    let normalized = json!({"path": path, "sql": original.replace("\r\n", "\n")});
    let first_draft = "SELECT 'first draft';";
    let second_draft = "SELECT 'second draft';";
    invoke(
        &first,
        "save_sql_file",
        json!({"path": path, "sql": first_draft, "baseline": normalized}),
    )
    .unwrap();
    let stale = json!({"path": path, "sql": second_draft, "baseline": baseline});
    assert!(invoke(&second, "save_sql_file", stale.clone()).is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), first_draft);

    let save_as = json!({"path": null, "sql": second_draft, "baseline": baseline});
    #[cfg(unix)]
    {
        let alias = directory.path().join("alias.sql");
        std::os::unix::fs::symlink(&path, &alias).unwrap();
        choices.select(WorkspaceDialog::Save, Some(&alias));
        assert!(invoke(&second, "save_sql_file", save_as.clone()).is_err());
        assert_eq!(std::fs::read_to_string(&alias).unwrap(), first_draft);
    }
    let copy = directory.path().join("copy.sql");
    choices.select(WorkspaceDialog::Save, Some(&copy));
    invoke(&second, "save_sql_file", save_as).unwrap();
    assert_eq!(std::fs::read_to_string(&copy).unwrap(), second_draft);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), first_draft);
    std::fs::remove_file(&path).unwrap();
    assert!(invoke(&second, "save_sql_file", stale).is_err());
    assert!(!path.exists());
}

#[test]
fn sql_dialog_cancellation_returns_null_without_touching_a_file() {
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let window = window(&app, "project-files");
    let choices = app.state::<WorkspaceChoices>();
    let path = directory.path().join("keep.sql");
    std::fs::write(&path, "SELECT 1;").unwrap();
    choices.select(WorkspaceDialog::Open, None);
    assert_eq!(
        invoke(&window, "open_sql_file", json!({"path": path})),
        Ok(Value::Null)
    );
    choices.select(WorkspaceDialog::Save, None);
    assert_eq!(
        invoke(
            &window,
            "save_sql_file",
            json!({"path": null, "sql": "SELECT 2;"})
        ),
        Ok(Value::Null)
    );
    assert!(choices.0.lock().unwrap().is_none());
    assert_eq!(std::fs::read_to_string(path).unwrap(), "SELECT 1;");
}

#[test]
fn save_rejects_invalid_arguments_and_unwritable_destinations() {
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let window = window(&app, "main");
    let path = directory.path().join("keep.sql");
    std::fs::write(&path, "SELECT 1;").unwrap();
    for args in [json!({"path":path}), json!({"path":path,"sql":7})] {
        let error = invoke(&window, "save_sql_file", args).unwrap_err();
        assert!(
            error.as_str().unwrap().contains("invalid args `sql`"),
            "{error}"
        );
    }
    assert_eq!(
        invoke(
            &window,
            "save_sql_file",
            json!({"path":"relative.sql","sql":"SELECT 2;"})
        ),
        Err(json!("Select an absolute SQL file path."))
    );
    assert_eq!(
        invoke(
            &window,
            "save_sql_file",
            json!({"path":null,"sql":"x".repeat(sql_files::SQL_FILE_LIMIT + 1)})
        ),
        Err(json!("SQL files must be 2 MiB or smaller."))
    );
    assert_eq!(
        invoke(
            &window,
            "save_sql_file",
            json!({"path":directory.path(),"sql":"SELECT 2;"})
        ),
        Err(json!("Select a regular SQL file."))
    );
    assert_eq!(std::fs::read_to_string(path).unwrap(), "SELECT 1;");
}

#[test]
fn session_commands_use_the_invoking_project_window() {
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let main = window(&app, "main");
    let second = window(&app, "project-second");
    let state = app.state::<ProjectWindows>();
    state.bind(main.label(), "first").unwrap();
    state.bind(second.label(), "second").unwrap();
    for label in [main.label(), second.label()] {
        state
            .open_database_session(label, Some("same-console"))
            .unwrap();
    }
    let ids = |window| {
        invoke(window, "database_session_statuses", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|status| status.get("sessionId").unwrap().clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&main), [Value::Null, json!("same-console")]);
    assert_eq!(ids(&second), [Value::Null, json!("same-console")]);
    assert_eq!(
        invoke(
            &second,
            "close_database_session",
            json!({"sessionId":"same-console"})
        ),
        Ok(Value::Null)
    );
    assert_eq!(ids(&second), [Value::Null]);
    assert_eq!(ids(&main), [Value::Null, json!("same-console")]);
}

#[test]
fn windows_outside_the_workspace_capability_cannot_save_sql_files() {
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let unlisted = window(&app, "unlisted");
    let path = directory.path().join("query.sql");
    let error = invoke(
        &unlisted,
        "save_sql_file",
        json!({"path": path, "sql":"SELECT 1;"}),
    )
    .unwrap_err();
    let message = error.as_str().unwrap();
    assert!(
        message.contains("save_sql_file") && message.contains("not allowed"),
        "{message}"
    );
    assert!(!path.exists());
}

#[test]
fn autocomplete_selection_settings_persist_across_app_instances() {
    let temp = tempfile::tempdir().unwrap();
    let select = json!({
        "scope":"00000000000000000000000000000001", "context":"00000000000000000000000000000002",
        "candidate":"00000000000000000000000000000003", "selectionId":"00000000000000000000000000000004"
    });
    let saved = {
        let app = app(temp.path());
        let editor = window(&app, "main");
        let result = invoke(&editor, "record_completion_selection", select.clone()).unwrap();
        assert_eq!(
            result["contexts"][0]["recent"],
            json!([select["candidate"]])
        );
        assert_eq!(
            invoke(&editor, "record_completion_selection", select.clone()).unwrap(),
            result
        );
        result
    };
    let app = app(temp.path());
    let editor = window(&app, "main");
    assert_eq!(
        invoke(&editor, "load_completion_learning", json!({})).unwrap(),
        saved
    );
    let disabled = invoke(
        &editor,
        "configure_completion_learning",
        json!({"enabled":false, "reset":true}),
    )
    .unwrap();
    assert_eq!(disabled["enabled"], false);
    assert_eq!(disabled["contexts"], json!([]));
    assert_eq!(
        invoke(&editor, "record_completion_selection", select).unwrap(),
        disabled
    );
}

#[test]
fn workspace_commands_recover_from_startup_failure_and_preserve_project_drafts() {
    let temp = tempfile::tempdir().unwrap();
    let app = app(temp.path());
    let editor = window(&app, "main");
    *app.state::<StartupImportError>().0.lock().unwrap() = Some("fixture import error".into());
    assert!(
        invoke(&editor, "load_workspace", json!({}))
            .unwrap_err()
            .as_str()
            .unwrap()
            .contains("fixture import error")
    );
    let mut workspace = invoke(&editor, "load_workspace", json!({})).unwrap();
    let first = workspace["activeProjectId"].clone();
    workspace["projects"][0]["tabs"][0]["sql"] = json!("SELECT 'draft';");
    let saved = invoke(&editor, "save_workspace", json!({"workspace":workspace})).unwrap();
    assert_eq!(saved["projects"][0]["tabs"][0]["sql"], "SELECT 'draft';");
    let mut second = saved["projects"][0].clone();
    second["id"] = json!("second");
    second["name"] = json!("Another workspace");
    invoke(
        &editor,
        "create_project",
        json!({"project":second,"separateWindow":false}),
    )
    .unwrap();
    let renamed = invoke(&editor, "rename_project", json!({"name":"Second project"})).unwrap();
    assert_eq!(
        renamed["projects"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == "second")
            .unwrap()["name"],
        "Second project"
    );
    assert!(invoke(&editor, "switch_project", json!({"id":"missing"})).is_err());
    let back = invoke(&editor, "switch_project", json!({"id":first})).unwrap();
    assert_eq!(back["activeProjectId"], first);
    assert_eq!(back["projects"][0]["tabs"][0]["sql"], "SELECT 'draft';");
    let mut invalid = back.clone();
    invalid["activeProjectId"] = json!("missing");
    assert!(invoke(&editor, "save_workspace", json!({"workspace":invalid})).is_err());
    assert_eq!(invoke(&editor, "load_workspace", json!({})).unwrap(), back);
}

#[test]
fn file_index_commands_follow_folder_ownership_and_removal() {
    let temp = tempfile::tempdir().unwrap();
    let app = app(temp.path());
    let editor = window(&app, "main");
    let choices = app.state::<WorkspaceChoices>();
    let root = temp.path().join("queries");
    std::fs::create_dir(&root).unwrap();
    let path = root.join("report.sql");
    std::fs::write(&path, "SELECT '水';").unwrap();
    choices.select(WorkspaceDialog::SqlFolder, None);
    assert_eq!(
        invoke(&editor, "add_project_sql_folder", json!({})).unwrap()["files"],
        json!([])
    );
    choices.select(WorkspaceDialog::SqlFolder, Some(&root));
    let added = invoke(&editor, "add_project_sql_folder", json!({})).unwrap();
    let canonical = path.canonicalize().unwrap();
    assert_eq!(added["files"][0]["path"], json!(canonical));
    let read = invoke(&editor, "read_project_sql_file", json!({"path":canonical})).unwrap();
    assert_eq!(read["sql"], "SELECT '水';");
    let snapshot = invoke(
        &editor,
        "project_sql_files",
        json!({"openPaths":[canonical]}),
    )
    .unwrap();
    assert_eq!(snapshot["files"], added["files"]);
    assert_eq!(
        snapshot["aliases"][canonical.to_str().unwrap()],
        json!(canonical)
    );
    let removed = invoke(
        &editor,
        "remove_project_sql_folder",
        json!({"path":root.canonicalize().unwrap()}),
    )
    .unwrap();
    assert_eq!(removed["roots"], json!([]));
    assert!(invoke(&editor, "read_project_sql_file", json!({"path":canonical})).is_err());
    assert!(
        invoke(
            &editor,
            "save_sql_file",
            json!({"path": canonical, "sql": "SELECT 'revoked';", "baseline": {"path": canonical, "sql": "SELECT '水';"}})
        )
        .is_err()
    );
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "SELECT '水';");
}

#[test]
fn portable_project_commands_round_trip_reviewed_settings_and_handle_cancellation() {
    let temp = tempfile::tempdir().unwrap();
    let app = app(temp.path());
    let editor = window(&app, "main");
    let choices = app.state::<WorkspaceChoices>();
    let workspace = invoke(&editor, "load_workspace", json!({})).unwrap();
    let mut project = workspace["projects"][0].clone();
    project["tabs"][0]["sql"] = json!("SELECT 42;");
    project["tabs"][0]["path"] = json!("/private/query.sql");
    let package = json!({"format":"taube-project","version":1,"project":project,"preferences":{"theme":"dark","ignored":"private"}});
    let path = temp.path().join("workspace.taube");
    choices.select(WorkspaceDialog::ExportProject, None);
    assert_eq!(
        invoke(
            &editor,
            "export_project_package",
            json!({"package":package})
        ),
        Ok(json!(false))
    );
    choices.select(WorkspaceDialog::ExportProject, Some(&path));
    assert_eq!(
        invoke(
            &editor,
            "export_project_package",
            json!({"package":package})
        ),
        Ok(json!(true))
    );
    choices.select(WorkspaceDialog::ImportProject, None);
    assert_eq!(
        invoke(&editor, "import_project_package", json!({})),
        Ok(Value::Null)
    );
    choices.select(WorkspaceDialog::ImportProject, Some(&path));
    let imported = invoke(&editor, "import_project_package", json!({})).unwrap();
    assert_eq!(imported["project"]["tabs"][0]["sql"], "SELECT 42;");
    assert!(imported["project"]["tabs"][0]["path"].is_null());
    assert_eq!(imported["preferences"], json!({"theme":"dark"}));
    std::fs::write(&path, "invalid").unwrap();
    choices.select(WorkspaceDialog::ImportProject, Some(&path));
    assert!(invoke(&editor, "import_project_package", json!({})).is_err());
}

#[test]
fn imported_connection_profiles_persist_without_passwords() {
    let temp = tempfile::tempdir().unwrap();
    let app = app(temp.path());
    let editor = window(&app, "main");
    assert_eq!(invoke(&editor, "load_profiles", json!({})), Ok(json!([])));
    let xml = include_str!("../../tests/fixtures/datagrip-project.xml");
    let mut result = invoke(&editor, "import_datagrip_xml", json!({"xml":xml})).unwrap();
    let sources = result["sources"].as_array_mut().unwrap();
    assert_eq!(sources.len(), 1);
    assert_eq!(sources[0]["config"]["database"], "sales report");
    sources[0]["config"]["password"] = json!("temporary fixture value");
    let saved = invoke(&editor, "save_profiles", json!({"profiles":sources})).unwrap();
    assert_eq!(saved[0]["config"]["password"], "");
    assert_eq!(invoke(&editor, "load_profiles", json!({})), Ok(saved));
    assert!(
        !std::fs::read_to_string(profiles_path(app.handle()).unwrap())
            .unwrap()
            .contains("temporary fixture value")
    );
}

#[test]
fn credential_requests_must_match_a_saved_source_in_the_invoking_project() {
    let temp = tempfile::tempdir().unwrap();
    let app = app(temp.path());
    let editor = window(&app, "main");
    let mut workspace = invoke(&editor, "load_workspace", json!({})).unwrap();
    let xml = include_str!("../../tests/fixtures/datagrip-project.xml");
    let imported = invoke(&editor, "import_datagrip_xml", json!({"xml":xml})).unwrap();
    let source = &imported["sources"][0];
    workspace["projects"][0]["profiles"] = json!([source]);
    invoke(&editor, "save_workspace", json!({"workspace":workspace})).unwrap();
    let mut config = source["config"].clone();
    config["database"] = json!("other_database");
    let mismatched = json!({"profileId":source["id"], "config":config, "secrets":{"password":"","sshPassword":"","sshPassphrase":""}});
    let expected = "The credential target differs from the saved data source. Apply the connection settings first.";
    for command in ["load_credentials", "save_credentials"] {
        assert_eq!(
            invoke(&editor, command, mismatched.clone()),
            Err(json!(expected))
        );
    }
    let mut project = workspace["projects"][0].clone();
    project["id"] = json!("empty");
    project["name"] = json!("Empty");
    project["profiles"] = json!([]);
    invoke(
        &editor,
        "create_project",
        json!({"project":project,"separateWindow":false}),
    )
    .unwrap();
    assert_eq!(
        invoke(
            &editor,
            "delete_credentials",
            json!({"profileId":source["id"]})
        ),
        Err(json!(
            "Save this data source in the current project before storing its credentials."
        ))
    );
    assert_eq!(
        invoke(
            &editor,
            "import_datagrip_credentials",
            json!({"profileIds": []})
        ),
        Err(json!("Choose between 1 and 1,000 saved DataGrip sources."))
    );
}

#[test]
fn lifecycle_quit_coordination_handles_multi_window_cancellation_and_update_guard() {
    let temp = tempfile::tempdir().unwrap();
    let app = app(temp.path());
    let main = window(&app, "main");
    let second = window(&app, "project-second");
    invoke(&main, "load_workspace", json!({})).unwrap();

    let err = invoke(&main, "install_update", json!({})).unwrap_err();
    assert!(err.as_str().unwrap().contains("Download and verify"));

    assert_eq!(invoke(&main, "request_quit", json!({})), Ok(Value::Null));
    let id = {
        let windows = app.state::<ProjectWindows>();
        let mut quit = windows.quit.lock().unwrap();
        let next = quit.start(
            std::collections::BTreeSet::from(["main".into()]),
            crate::shutdown::Purpose::Quit,
        );
        assert!(next.is_err());
        1_u64
    };
    assert_eq!(
        invoke(&main, "quit_ready", json!({"saved": true, "requestId": id})),
        Ok(Value::Null)
    );
    assert_eq!(
        invoke(
            &second,
            "quit_ready",
            json!({"saved": false, "requestId": id})
        ),
        Ok(Value::Null)
    );
    assert_eq!(invoke(&main, "request_quit", json!({})), Ok(Value::Null));
    assert_eq!(
        invoke(&main, "quit_ready", json!({"saved": false, "requestId": 2})),
        Ok(Value::Null)
    );
    crate::ipc::lifecycle::shutdown_progress(
        app.handle(),
        crate::shutdown::Progress::Canceled(crate::shutdown::Purpose::Update),
    );
    assert_eq!(
        invoke(&main, "update_status", json!({})).unwrap()["phase"],
        "ready"
    );
}
