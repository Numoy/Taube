use super::*;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::test::MockRuntime;

#[derive(Default)]
pub(super) struct SqlFileChoices(Mutex<Option<(SqlFileDialog, Option<PathBuf>)>>);

impl SqlFileChoices {
    fn select(&self, dialog: SqlFileDialog, path: Option<&Path>) {
        let previous = self
            .0
            .lock()
            .unwrap()
            .replace((dialog, path.map(Path::to_owned)));
        assert!(
            previous.is_none(),
            "Previous SQL file choice was not consumed"
        );
    }

    pub(super) fn take(&self, dialog: SqlFileDialog) -> Option<PathBuf> {
        let (expected, path) = self
            .0
            .lock()
            .unwrap()
            .take()
            .expect("Unexpected SQL file dialog");
        assert_eq!(dialog, expected);
        path
    }
}

pub(super) fn app(directory: &Path) -> tauri::App<MockRuntime> {
    let mut context = application_context();
    context.config_mut().identifier = "local.birdsql.ipc-tests".into();
    context.config_mut().app.app_directories_override = Some(
        tauri::utils::config::AppDirectoriesOverride::Root(directory.to_owned()),
    );
    tauri::test::mock_builder()
        .manage(SqlFileChoices::default())
        .manage(ProjectWindows::default())
        .invoke_handler(tauri::generate_handler![
            open_sql_file,
            save_sql_file,
            close_database_session,
            database_session_statuses,
            create_project,
            open_project_window,
        ])
        .build(context)
        .unwrap()
}

pub(super) fn window(app: &tauri::App<MockRuntime>, label: &str) -> WebviewWindow<MockRuntime> {
    tauri::WebviewWindowBuilder::new(app, label, Default::default())
        .build()
        .unwrap()
}

pub(super) fn invoke(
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
    let choices = app.state::<SqlFileChoices>();
    let path = directory.path().join("query.sql");
    let sql = "SELECT '水';";
    choices.select(SqlFileDialog::Save, Some(&path));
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
    choices.select(SqlFileDialog::Open, Some(&path));
    assert_eq!(
        invoke(&window, "open_sql_file", json!({})),
        Ok(json!({"path": path, "name": "query.sql", "sql": updated}))
    );

    std::fs::write(&path, [0xff]).unwrap();
    choices.select(SqlFileDialog::Open, Some(&path));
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
    let choices = app.state::<SqlFileChoices>();
    let path = directory.path().join("query.sql");
    let original = "SELECT '鳥';\r\nSELECT 2;";
    std::fs::write(&path, format!("\u{feff}{original}")).unwrap();
    choices.select(SqlFileDialog::Open, Some(&path));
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
        choices.select(SqlFileDialog::Save, Some(&alias));
        assert!(invoke(&second, "save_sql_file", save_as.clone()).is_err());
        assert_eq!(std::fs::read_to_string(&alias).unwrap(), first_draft);
    }
    let copy = directory.path().join("copy.sql");
    choices.select(SqlFileDialog::Save, Some(&copy));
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
    let choices = app.state::<SqlFileChoices>();
    let path = directory.path().join("keep.sql");
    std::fs::write(&path, "SELECT 1;").unwrap();
    choices.select(SqlFileDialog::Open, None);
    assert_eq!(
        invoke(&window, "open_sql_file", json!({"path": path})),
        Ok(Value::Null)
    );
    choices.select(SqlFileDialog::Save, None);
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
