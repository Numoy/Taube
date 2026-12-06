use crate::{
    StartupImportError, completion_learning,
    credentials::{self, CredentialSecrets},
    database::ConnectionConfig,
    datagrip::{self, ImportedSource},
    projects::{self, ProjectWorkspace, WorkspaceState},
    windows::ProjectWindows,
};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{Emitter, Manager, Runtime, State, WebviewWindow};

pub(crate) fn profiles_path<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("connections.json"))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn load_profiles<R: Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, ProjectWindows>,
) -> Result<Vec<ImportedSource>, String> {
    let _operation = state.operations.lock().await;
    let path = profiles_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || datagrip::load_profiles(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn save_profiles<R: Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, ProjectWindows>,
    profiles: Vec<ImportedSource>,
) -> Result<Vec<ImportedSource>, String> {
    let _operation = state.operations.lock().await;
    let path = profiles_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || datagrip::save_profiles(&path, profiles))
        .await
        .map_err(|error| error.to_string())?
}

pub(crate) fn workspace_path<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("projects.json"))
        .map_err(|error| error.to_string())
}

fn completion_learning_path<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("completion-learning.json"))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn load_completion_learning<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<completion_learning::CompletionLearningState, String> {
    let path = completion_learning_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<completion_learning::CompletionLearning>()
            .load(&path)
    })
    .await
    .map_err(|_| "Completion learning is unavailable.".to_string())?
}

#[tauri::command]
pub(crate) async fn record_completion_selection<R: Runtime>(
    app: tauri::AppHandle<R>,
    scope: String,
    context: String,
    candidate: String,
    selection_id: String,
) -> Result<completion_learning::CompletionLearningState, String> {
    let path = completion_learning_path(&app)?;
    let emit_app = app.clone();
    let value = tauri::async_runtime::spawn_blocking(move || {
        app.state::<completion_learning::CompletionLearning>()
            .record(&path, scope, context, candidate, selection_id)
    })
    .await
    .map_err(|_| "Completion learning is unavailable.".to_string())??;
    let _ = emit_app.emit("completion-learning-changed", &value);
    Ok(value)
}

#[tauri::command]
pub(crate) async fn configure_completion_learning<R: Runtime>(
    app: tauri::AppHandle<R>,
    enabled: Option<bool>,
    reset: bool,
) -> Result<completion_learning::CompletionLearningState, String> {
    let path = completion_learning_path(&app)?;
    let emit_app = app.clone();
    let value = tauri::async_runtime::spawn_blocking(move || {
        app.state::<completion_learning::CompletionLearning>()
            .configure(&path, enabled, reset)
    })
    .await
    .map_err(|_| "Completion learning is unavailable.".to_string())??;
    let _ = emit_app.emit("completion-learning-changed", &value);
    Ok(value)
}

fn workspace_title<R: Runtime>(window: &WebviewWindow<R>, workspace: &WorkspaceState) {
    if let Some(project) = workspace
        .projects
        .iter()
        .find(|project| project.id == workspace.active_project_id)
    {
        let _ = window.set_title(&format!("{} — BirdSQL", project.name));
    }
}

#[tauri::command]
pub(crate) async fn load_workspace<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    startup: State<'_, StartupImportError>,
) -> Result<WorkspaceState, String> {
    let _operation = state.operations.lock().await;
    if let Some(error) = startup
        .0
        .lock()
        .map_err(|_| "The startup import status is unavailable.".to_string())?
        .take()
    {
        return Err(format!(
            "The pending DataGrip import could not be applied. Your existing project is preserved; retry to open it. {error}"
        ));
    }
    let workspace = state.load(
        &workspace_path(&app)?,
        &profiles_path(&app)?,
        window.label(),
    )?;
    super::files::authorize_workspace_tabs(&app, &workspace);
    workspace_title(&window, &workspace);
    Ok(workspace)
}

#[tauri::command]
pub(crate) async fn save_workspace<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    workspace: WorkspaceState,
) -> Result<WorkspaceState, String> {
    let _operation = state.operations.lock().await;
    let project = workspace
        .projects
        .into_iter()
        .find(|project| project.id == workspace.active_project_id)
        .ok_or_else(|| "No active project was supplied.".to_string())?;
    let saved = state.load(
        &workspace_path(&app)?,
        &profiles_path(&app)?,
        window.label(),
    )?;
    super::files::authorize_workspace_tabs(&app, &saved);
    super::files::validate_project_tab_paths(&app, &project)?;
    state.save_project(
        &workspace_path(&app)?,
        &profiles_path(&app)?,
        window.label(),
        project,
    )
}

fn credential_scope<R: Runtime>(
    app: &tauri::AppHandle<R>,
    window: &WebviewWindow<R>,
    state: &ProjectWindows,
    profile_id: &str,
    config: Option<&ConnectionConfig>,
) -> Result<(String, String), String> {
    let workspace = state.load(&workspace_path(app)?, &profiles_path(app)?, window.label())?;
    let project = workspace
        .projects
        .iter()
        .find(|project| project.id == workspace.active_project_id)
        .ok_or_else(|| "This project no longer exists.".to_string())?;
    let profile = project
        .profiles
        .iter()
        .find(|profile| profile.id == profile_id)
        .ok_or_else(|| {
            "Save this data source in the current project before storing its credentials."
                .to_string()
        })?;
    if config.is_some_and(|config| !credentials::same_target(config, &profile.config)) {
        return Err("The credential target differs from the saved data source. Apply the connection settings first.".into());
    }
    Ok((app.config().identifier.clone(), project.id.clone()))
}

#[tauri::command]
pub(crate) async fn load_credentials<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    profile_id: String,
    config: ConnectionConfig,
) -> Result<CredentialSecrets, String> {
    let (identity, project) = {
        let _operation = state.operations.lock().await;
        credential_scope(&app, &window, &state, &profile_id, Some(&config))?
    };
    tauri::async_runtime::spawn_blocking(move || {
        credentials::load(&identity, &project, &profile_id, &config)
    })
    .await
    .map_err(|_| "The Keychain operation could not complete.".to_string())?
}

#[tauri::command]
pub(crate) async fn save_credentials<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    profile_id: String,
    config: ConnectionConfig,
    secrets: CredentialSecrets,
) -> Result<(), String> {
    let (identity, project) = {
        let _operation = state.operations.lock().await;
        credential_scope(&app, &window, &state, &profile_id, Some(&config))?
    };
    tauri::async_runtime::spawn_blocking(move || {
        credentials::save(&identity, &project, &profile_id, &config, secrets)
    })
    .await
    .map_err(|_| "The Keychain operation could not complete.".to_string())?
}

#[tauri::command]
pub(crate) async fn delete_credentials<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    profile_id: String,
) -> Result<(), String> {
    let (identity, project) = {
        let _operation = state.operations.lock().await;
        credential_scope(&app, &window, &state, &profile_id, None)?
    };
    tauri::async_runtime::spawn_blocking(move || {
        credentials::delete(&identity, &project, &profile_id)
    })
    .await
    .map_err(|_| "The Keychain operation could not complete.".to_string())?
}

fn project_window<R: Runtime>(
    app: &tauri::AppHandle<R>,
    caller: &str,
    id: &str,
) -> Result<(), String> {
    let state = app.state::<ProjectWindows>();
    if let Some(label) = state.owner(id)
        && let Some(window) = app.get_webview_window(&label)
    {
        window.unminimize().map_err(|error| error.to_string())?;
        window.set_focus().map_err(|error| error.to_string())?;
        return Ok(());
    }
    let workspace = state.load(&workspace_path(app)?, &profiles_path(app)?, caller)?;
    let project = workspace
        .projects
        .iter()
        .find(|project| project.id == id)
        .ok_or_else(|| "This project no longer exists.".to_string())?;
    static NEXT_WINDOW: AtomicU64 = AtomicU64::new(1);
    let label = format!("project-{}", NEXT_WINDOW.fetch_add(1, Ordering::Relaxed));
    state.bind(&label, id)?;
    let builder =
        tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::App("index.html".into()))
            .title(format!("{} — BirdSQL", project.name))
            .inner_size(1380.0, 900.0)
            .min_inner_size(900.0, 650.0)
            .center();
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    if let Err(error) = builder.build() {
        state.remove_window(&label);
        return Err(format!("The project window could not be opened: {error}"));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn open_project_window<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    id: String,
) -> Result<WorkspaceState, String> {
    let _operation = state.operations.lock().await;
    project_window(&app, window.label(), &id)?;
    state.load(
        &workspace_path(&app)?,
        &profiles_path(&app)?,
        window.label(),
    )
}

#[tauri::command]
pub(crate) async fn switch_project<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    id: String,
) -> Result<Option<WorkspaceState>, String> {
    let _operation = state.operations.lock().await;
    if let Some(owner) = state.owner(&id)
        && owner != window.label()
    {
        project_window(&app, window.label(), &id)?;
        return Ok(None);
    }
    let current = state.load(
        &workspace_path(&app)?,
        &profiles_path(&app)?,
        window.label(),
    )?;
    if current.active_project_id == id {
        return Ok(Some(current));
    }
    if !current.projects.iter().any(|project| project.id == id) {
        return Err("This project no longer exists.".into());
    }
    let workspace = state
        .disconnect_after(window.label(), || {
            state.select(
                &workspace_path(&app)?,
                &profiles_path(&app)?,
                window.label(),
                &id,
            )
        })
        .await?;
    super::files::authorize_workspace_tabs(&app, &workspace);
    workspace_title(&window, &workspace);
    Ok(Some(workspace))
}

#[tauri::command]
pub(crate) async fn create_project<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    project: ProjectWorkspace,
    separate_window: bool,
) -> Result<projects::ProjectCreation, String> {
    create_project_with_window(&app, &window, &state, project, separate_window, |id| {
        project_window(&app, window.label(), id)
    })
    .await
}

pub(crate) async fn create_project_with_window<R: Runtime>(
    app: &tauri::AppHandle<R>,
    window: &WebviewWindow<R>,
    state: &ProjectWindows,
    project: ProjectWorkspace,
    separate_window: bool,
    open_window: impl FnOnce(&str) -> Result<(), String>,
) -> Result<projects::ProjectCreation, String> {
    let _operation = state.operations.lock().await;
    let saved = state.load(&workspace_path(app)?, &profiles_path(app)?, window.label())?;
    super::files::authorize_workspace_tabs(app, &saved);
    super::files::validate_project_tab_paths(app, &project)?;
    let id = project.id.clone();
    let mutate = || {
        state.add(
            &workspace_path(app)?,
            &profiles_path(app)?,
            window.label(),
            project,
            !separate_window,
        )
    };
    let workspace = if separate_window {
        mutate()?
    } else {
        state.disconnect_after(window.label(), mutate).await?
    };
    let window_warning = if separate_window {
        open_window(&id).err()
    } else {
        None
    };
    workspace_title(window, &workspace);
    let _ = app.emit("projects-changed", ());
    Ok(projects::ProjectCreation {
        workspace,
        window_warning,
    })
}

#[tauri::command]
pub(crate) async fn rename_project<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    name: String,
) -> Result<WorkspaceState, String> {
    let _operation = state.operations.lock().await;
    let workspace = state.rename(
        &workspace_path(&app)?,
        &profiles_path(&app)?,
        window.label(),
        name,
    )?;
    workspace_title(&window, &workspace);
    let _ = app.emit("projects-changed", ());
    Ok(workspace)
}

#[tauri::command]
pub(crate) async fn remove_project<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
) -> Result<Option<WorkspaceState>, String> {
    let _operation = state.operations.lock().await;
    let operation_app = app.clone();
    let label = window.label().to_string();
    let workspace = state
        .disconnect_after_async(window.label(), async move {
            tauri::async_runtime::spawn_blocking(move || {
                let state = operation_app.state::<ProjectWindows>();
                let path = workspace_path(&operation_app)?;
                let legacy = profiles_path(&operation_app)?;
                let sql_folders_path = super::files::project_sql_path(&operation_app)?;
                let workspace = state.load(&path, &legacy, &label)?;
                if workspace.projects.len() < 2 {
                    return Err("Keep at least one project.".into());
                }
                let project = workspace
                    .projects
                    .iter()
                    .find(|project| project.id == workspace.active_project_id)
                    .ok_or_else(|| "This project no longer exists.".to_string())?;
                let removed_id = project.id.clone();
                let profiles = project
                    .profiles
                    .iter()
                    .map(|profile| profile.id.clone())
                    .collect::<Vec<_>>();
                let updated = credentials::remove_project(
                    &operation_app.config().identifier,
                    &removed_id,
                    &profiles,
                    || state.remove_project(&path, &legacy, &label),
                )?;
                if let Some(folders) =
                    operation_app.try_state::<crate::project_sql::ProjectSqlFolders>()
                {
                    let _ = folders.remove_project(&sql_folders_path, &removed_id);
                }
                Ok(updated)
            })
            .await
            .map_err(|_| "The project removal could not complete.".to_string())?
        })
        .await?;
    if let Some(workspace) = &workspace {
        super::files::authorize_workspace_tabs(&app, workspace);
        workspace_title(&window, workspace);
    }
    let _ = app.emit("projects-changed", ());
    Ok(workspace)
}
