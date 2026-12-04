#[cfg(test)]
use super::tests as ipc_tests;
use super::workspace::{profiles_path, workspace_path};
use crate::{
    portable_project, project_sql,
    projects::{ProjectWorkspace, WorkspaceState},
    sql_files,
    windows::ProjectWindows,
};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Manager, Runtime, State, WebviewWindow};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub(crate) struct AuthorizedSqlPaths(Mutex<HashSet<PathBuf>>);

fn normalized_sql_path(path: &Path) -> PathBuf {
    if let Ok(canonical) = path.canonicalize() {
        return canonical;
    }
    if let Some((parent, name)) = path
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .zip(path.file_name())
    {
        return parent.join(name);
    }
    path.to_owned()
}

impl AuthorizedSqlPaths {
    pub(crate) fn allow(&self, path: &Path) {
        if let Ok(mut paths) = self.0.lock() {
            paths.insert(normalized_sql_path(path));
        }
    }

    pub(crate) fn is_allowed(&self, path: &Path) -> bool {
        let candidate = normalized_sql_path(path);
        self.0.lock().is_ok_and(|paths| paths.contains(&candidate))
    }
}

pub(crate) fn authorize_workspace_tabs<R: Runtime>(
    app: &tauri::AppHandle<R>,
    workspace: &WorkspaceState,
) {
    if let Some(authorized) = app.try_state::<AuthorizedSqlPaths>() {
        for project in &workspace.projects {
            for tab in &project.tabs {
                if let Some(path) = &tab.path {
                    authorized.allow(Path::new(path));
                }
            }
        }
    }
}

pub(crate) fn validate_project_tab_paths<R: Runtime>(
    app: &tauri::AppHandle<R>,
    project: &ProjectWorkspace,
) -> Result<(), String> {
    let authorized = app.state::<AuthorizedSqlPaths>();
    let folders = app.state::<project_sql::ProjectSqlFolders>();
    for path in project.tabs.iter().filter_map(|tab| tab.path.as_deref()) {
        let path = Path::new(path);
        if !authorized.is_allowed(path)
            && !folders.allows_sql_write(&project_sql_path(app)?, &project.id, path)?
        {
            return Err(
                "Open the SQL file or use Save As before attaching its path to a project.".into(),
            );
        }
    }
    Ok(())
}

pub(crate) fn project_sql_path<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<std::path::PathBuf, String> {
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
        let read = app.state::<project_sql::ProjectSqlFolders>().read(
            &settings,
            &project,
            std::path::Path::new(&path),
        )?;
        app.state::<AuthorizedSqlPaths>()
            .allow(Path::new(&read.file.path));
        Ok(read)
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
            .map(|path| {
                let opened = sql_files::read(&path)?;
                app.state::<AuthorizedSqlPaths>().allow(&path);
                Ok(opened)
            })
            .transpose()
    })
    .await
    .map_err(|error| error.to_string())?
}

fn save_path_authorized<R: Runtime>(app: &tauri::AppHandle<R>, label: &str, path: &Path) -> bool {
    if app.state::<AuthorizedSqlPaths>().is_allowed(path) {
        return true;
    }
    let Some(projects) = app.try_state::<ProjectWindows>() else {
        return false;
    };
    let Ok(workspace_file) = workspace_path(app) else {
        return false;
    };
    let Ok(profiles_file) = profiles_path(app) else {
        return false;
    };
    let Ok(settings_file) = project_sql_path(app) else {
        return false;
    };
    let Ok(workspace) = projects.load(&workspace_file, &profiles_file, label) else {
        return false;
    };
    app.state::<project_sql::ProjectSqlFolders>()
        .allows_sql_write(&settings_file, &workspace.active_project_id, path)
        .unwrap_or(false)
}

#[tauri::command]
pub(crate) async fn save_sql_file<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    path: Option<String>,
    sql: String,
    baseline: Option<sql_files::SqlFileBaseline>,
) -> Result<Option<sql_files::SavedSqlFile>, String> {
    if sql.len() > sql_files::SQL_FILE_LIMIT {
        return Err("SQL files must be 2 MiB or smaller.".into());
    }
    let label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let (selected, from_dialog) = match path {
            Some(path) => {
                let candidate = PathBuf::from(path);
                if !candidate.is_absolute() {
                    return Err("Select an absolute SQL file path.".into());
                }
                if candidate.file_name().is_none() {
                    return Err("The SQL file requires a file name.".into());
                }
                if std::fs::metadata(&candidate).is_ok_and(|metadata| !metadata.is_file()) {
                    return Err("Select a regular SQL file.".into());
                }
                if !save_path_authorized(&app, &label, &candidate) {
                    return Err("Use Save As to choose this SQL file destination.".into());
                }
                (Some(candidate), false)
            }
            None => (choose_workspace_file(&app, WorkspaceDialog::Save)?, true),
        };
        selected
            .map(|path| {
                let saved = sql_files::write(&path, &sql, baseline.as_ref())?;
                if from_dialog {
                    app.state::<AuthorizedSqlPaths>().allow(&path);
                }
                Ok(saved)
            })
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
