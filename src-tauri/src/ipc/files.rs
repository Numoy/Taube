#[cfg(test)]
use super::tests as ipc_tests;
use super::workspace::{profiles_path, workspace_path};
use crate::{portable_project, project_sql, sql_files, windows::ProjectWindows};
use tauri::{Manager, Runtime, State, WebviewWindow};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;

fn project_sql_path<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("project-sql-folders.json"))
        .map_err(|error| error.to_string())
}
fn sql_project<R: Runtime>(
    app: &tauri::AppHandle<R>,
    window: &WebviewWindow<R>,
    state: &ProjectWindows,
) -> Result<String, String> {
    Ok(state
        .load(&workspace_path(app)?, &profiles_path(app)?, window.label())?
        .active_project_id)
}
#[tauri::command]
pub(crate) async fn project_sql_files<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    open_paths: Option<Vec<String>>,
) -> Result<project_sql::ProjectSqlFiles, String> {
    let _operation = state.operations.lock().await;
    let project = sql_project(&app, &window, &state)?;
    let path = project_sql_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<project_sql::ProjectSqlFolders>().snapshot(
            &path,
            &project,
            &open_paths.unwrap_or_default(),
        )
    })
    .await
    .map_err(|_| "Project SQL folder scanning could not finish.".to_string())?
}
#[tauri::command]
pub(crate) async fn add_project_sql_folder<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
) -> Result<project_sql::ProjectSqlFiles, String> {
    let project = {
        let _operation = state.operations.lock().await;
        sql_project(&app, &window, &state)?
    };
    let chooser = app.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        choose_workspace_file(&chooser, WorkspaceDialog::SqlFolder)
    })
    .await
    .map_err(|_| "The SQL folder chooser could not finish.".to_string())?;
    let _operation = state.operations.lock().await;
    if sql_project(&app, &window, &state)? != project {
        return Err("The project changed while choosing its SQL folder.".into());
    }
    let path = project_sql_path(&app)?;
    let selected = selected?;
    tauri::async_runtime::spawn_blocking(move || {
        let folders = app.state::<project_sql::ProjectSqlFolders>();
        if let Some(root) = selected {
            folders.add(&path, &project, &root)
        } else {
            folders.snapshot(&path, &project, &[])
        }
    })
    .await
    .map_err(|_| "The project SQL folder could not be added.".to_string())?
}
#[tauri::command]
pub(crate) async fn remove_project_sql_folder<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    path: String,
) -> Result<project_sql::ProjectSqlFiles, String> {
    let _operation = state.operations.lock().await;
    let project = sql_project(&app, &window, &state)?;
    let settings = project_sql_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<project_sql::ProjectSqlFolders>()
            .remove(&settings, &project, &path)
    })
    .await
    .map_err(|_| "The project SQL folder could not be removed.".to_string())?
}
#[tauri::command]
pub(crate) async fn read_project_sql_file<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    path: String,
) -> Result<project_sql::ProjectSqlRead, String> {
    let _operation = state.operations.lock().await;
    let project = sql_project(&app, &window, &state)?;
    let settings = project_sql_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<project_sql::ProjectSqlFolders>().read(
            &settings,
            &project,
            std::path::Path::new(&path),
        )
    })
    .await
    .map_err(|_| "The project SQL file could not be read.".to_string())?
}

#[tauri::command]
pub(crate) async fn export_project_package<R: Runtime>(
    app: tauri::AppHandle<R>,
    package: portable_project::PortableProject,
) -> Result<bool, String> {
    let bytes = portable_project::encode(package)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = choose_workspace_file(&app, WorkspaceDialog::ExportProject)? else {
            return Ok(false);
        };
        portable_project::write(&path, &bytes)?;
        Ok(true)
    })
    .await
    .map_err(|_| "Project export could not finish.".to_string())?
}

#[tauri::command]
pub(crate) async fn import_project_package<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<portable_project::PortableProject>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = choose_workspace_file(&app, WorkspaceDialog::ImportProject)? else {
            return Ok(None);
        };
        portable_project::read(&path).map(Some)
    })
    .await
    .map_err(|_| "Project import could not finish.".to_string())?
}

#[derive(Debug, PartialEq)]
pub(crate) enum WorkspaceDialog {
    Open,
    Save,
    SqlFolder,
    ExportProject,
    ImportProject,
}

fn choose_workspace_file<R: Runtime>(
    app: &tauri::AppHandle<R>,
    dialog: WorkspaceDialog,
) -> Result<Option<std::path::PathBuf>, String> {
    #[cfg(test)]
    if let Some(choices) = app.try_state::<ipc_tests::WorkspaceChoices>() {
        return Ok(choices.take(dialog));
    }
    let picker = app.dialog().file();
    let (selected, unavailable) = match dialog {
        WorkspaceDialog::SqlFolder => (
            picker
                .set_title("Add project SQL folder")
                .blocking_pick_folder(),
            "The selected SQL folder is unavailable.",
        ),
        WorkspaceDialog::ExportProject => (
            picker
                .set_title("Export BirdSQL project")
                .set_file_name("project.birdsql")
                .add_filter("BirdSQL project", &["birdsql"])
                .blocking_save_file(),
            "The project destination is unavailable.",
        ),
        WorkspaceDialog::ImportProject => (
            picker
                .set_title("Import BirdSQL project")
                .add_filter("BirdSQL project", &["birdsql", "json"])
                .blocking_pick_file(),
            "The project file is unavailable.",
        ),
        WorkspaceDialog::Open => (
            picker
                .add_filter("SQL", &["sql"])
                .set_title("Open SQL file")
                .blocking_pick_file(),
            "The selected SQL file is unavailable.",
        ),
        WorkspaceDialog::Save => (
            picker
                .add_filter("SQL", &["sql"])
                .set_title("Save SQL file")
                .set_file_name("query.sql")
                .blocking_save_file(),
            "The selected SQL destination is unavailable.",
        ),
    };
    selected
        .map(|file| file.into_path().map_err(|_| unavailable.to_string()))
        .transpose()
}

#[tauri::command]
pub(crate) async fn open_sql_file<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<sql_files::SqlFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        choose_workspace_file(&app, WorkspaceDialog::Open)?
            .map(|path| sql_files::read(&path))
            .transpose()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn save_sql_file<R: Runtime>(
    app: tauri::AppHandle<R>,
    path: Option<String>,
    sql: String,
    baseline: Option<sql_files::SqlFileBaseline>,
) -> Result<Option<sql_files::SavedSqlFile>, String> {
    if sql.len() > sql_files::SQL_FILE_LIMIT {
        return Err("SQL files must be 2 MiB or smaller.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let selected = match path {
            Some(path) => Some(std::path::PathBuf::from(path)),
            None => choose_workspace_file(&app, WorkspaceDialog::Save)?,
        };
        selected
            .map(|path| sql_files::write(&path, &sql, baseline.as_ref()))
            .transpose()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) fn copy_text(app: tauri::AppHandle, text: String) -> Result<(), String> {
    if text.len() > 30_000_000 {
        return Err("This selection is too large to copy.".into());
    }
    app.clipboard()
        .write_text(text)
        .map_err(|_| "The selection could not be copied to the clipboard.".to_string())
}

#[tauri::command]
pub(crate) fn read_text(app: tauri::AppHandle) -> Result<String, String> {
    let value = app
        .clipboard()
        .read_text()
        .map_err(|_| "Could not read text from the clipboard.".to_string())?;
    if value.len() > 2 * 1024 * 1024 {
        return Err("Clipboard text exceeds the 2 MiB limit.".into());
    }
    Ok(value)
}
