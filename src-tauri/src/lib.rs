pub mod ai;
pub mod ai_chat;
mod ai_claude;
mod ai_cloud;
mod ai_grants;
mod ai_inspection;
mod ai_installed;
mod ai_literals;
mod ai_repair;
pub mod assistant;
pub mod completion_learning;
pub mod credentials;
pub mod database;
pub mod datagrip;
pub mod datagrip_batch;
pub mod datagrip_credentials;
pub mod ddl_export;
pub mod definitions;
mod diagnostics;
pub mod grid;
mod local_inference;
mod mcp;
pub mod pg_tools;
pub mod portable_project;
pub mod project_sql;
pub mod projects;
pub mod result_export;
pub mod schema_design;
pub mod secret_sources;
pub mod shutdown;
pub mod ssh;
pub mod updates;
pub mod windows;

use credentials::CredentialSecrets;
use database::{AppError, ConnectionConfig, ConnectionInfo, QueryResult, SchemaInfo, TableInfo};
use datagrip::{ConfigurationCandidate, ImportResult, ImportedSource};
use projects::{ProjectWorkspace, WorkspaceState};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter, EventTarget, Manager, Runtime, State, WebviewWindow};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use windows::ProjectWindows;

#[derive(Default)]
struct StartupImportError(std::sync::Mutex<Option<String>>);

#[tauri::command]
async fn open_connection_help(provider: String) -> Result<(), String> {
    let url = match provider.as_str() {
        "supabase" => "https://supabase.com/docs/guides/database/connecting-to-postgres",
        "neon" => "https://neon.com/docs/connect/connect-from-any-app",
        "railway" => "https://docs.railway.com/databases/postgresql",
        _ => return Err("Choose a supported database connection guide.".into()),
    };
    let result = tokio::process::Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .await
        .map_err(|_| "The connection guide could not be opened.")?;
    if result.success() {
        Ok(())
    } else {
        Err("The connection guide could not be opened.".into())
    }
}

#[tauri::command]
async fn open_password_manager_help(topic: String) -> Result<(), String> {
    let url = match topic.as_str() {
        "cli" => "https://developer.1password.com/docs/cli/get-started/",
        "ssh" => "https://developer.1password.com/docs/ssh/agent/",
        _ => return Err("Choose a supported password-manager setup guide.".into()),
    };
    let result = tokio::process::Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .await
        .map_err(|_| "The setup guide could not be opened.")?;
    if result.success() {
        Ok(())
    } else {
        Err("The setup guide could not be opened.".into())
    }
}

#[tauri::command]
async fn password_manager_status(include_agent: bool) -> secret_sources::ProviderStatus {
    secret_sources::status(include_agent).await
}

#[tauri::command]
async fn browse_onepassword(
    request: secret_sources::BrowseRequest,
) -> Result<secret_sources::BrowseResult, AppError> {
    secret_sources::browse(request).await
}

#[tauri::command]
fn assistant_status(app: tauri::AppHandle) -> Result<assistant::AssistantStatus, String> {
    assistant::status(&app)
}

#[tauri::command]
async fn download_assistant_model(
    app: tauri::AppHandle,
    window: WebviewWindow,
    request_id: String,
    model_id: String,
) -> Result<(), String> {
    assistant::download(app, window.label().into(), request_id, model_id).await
}

#[tauri::command]
async fn remove_assistant_model(
    app: tauri::AppHandle,
    window: WebviewWindow,
    request_id: String,
    model_id: String,
) -> Result<(), String> {
    assistant::remove(&app, window.label(), &request_id, &model_id).await
}

#[tauri::command]
fn cancel_assistant(
    state: State<'_, assistant::Assistant>,
    window: WebviewWindow,
    request_id: String,
) {
    state.cancel(window.label(), &request_id);
}

#[tauri::command]
async fn generate_query(
    app: tauri::AppHandle,
    window: WebviewWindow,
    request_id: String,
    model_id: String,
    request: assistant::QueryRequest,
) -> Result<assistant::QuerySuggestion, AppError> {
    assistant::generate(app, window.label().into(), request_id, model_id, request).await
}

#[tauri::command]
async fn ai_inline(
    app: tauri::AppHandle,
    window: WebviewWindow,
    request_id: String,
    provider: ai::Provider,
    request: ai::InlineRequest,
) -> Result<ai::InlineResponse, AppError> {
    ai::inline(app, window.label().into(), request_id, provider, request).await
}

#[tauri::command]
async fn ai_chat(
    app: tauri::AppHandle,
    window: WebviewWindow,
    request_id: String,
    provider: ai::Provider,
    request: ai::ChatRequest,
) -> Result<ai::ChatResponse, AppError> {
    ai::chat(app, window.label().into(), request_id, provider, request).await
}

#[tauri::command]
fn ai_cloud_status(app: tauri::AppHandle) -> Result<ai_cloud::CloudStatus, String> {
    ai_cloud::status(&app)
}

#[tauri::command]
fn configure_ai_cloud(
    app: tauri::AppHandle,
    config: ai_cloud::CloudConfig,
    session_api_key: Option<String>,
    expected_revision: u64,
) -> Result<ai_cloud::CloudStatus, String> {
    ai_cloud::configure(&app, config, session_api_key, expected_revision)
}

#[tauri::command]
async fn connect_database(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    config: ConnectionConfig,
) -> Result<ConnectionInfo, AppError> {
    state
        .open_database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .connect(config)
        .await
}

#[tauri::command]
async fn test_database_connection(config: ConnectionConfig) -> Result<ConnectionInfo, AppError> {
    database::DatabaseService::test_connection(config).await
}

#[tauri::command]
async fn get_object_definition(
    config: ConnectionConfig,
    target: definitions::ObjectDefinitionTarget,
) -> Result<definitions::ObjectDefinition, AppError> {
    database::DatabaseService::object_definition(config, target).await
}
#[tauri::command]
async fn schema_structure(
    config: ConnectionConfig,
    schema: String,
) -> Result<schema_design::SchemaSnapshot, AppError> {
    database::DatabaseService::schema_structure(config, schema).await
}
#[tauri::command]
async fn server_activity(config: ConnectionConfig) -> Result<database::ServerActivity, AppError> {
    database::DatabaseService::server_activity(config, None).await
}
#[tauri::command]
async fn signal_server_backend(
    config: ConnectionConfig,
    signal: database::BackendSignal,
) -> Result<database::ServerActivity, AppError> {
    database::DatabaseService::server_activity(config, Some(signal)).await
}
#[tauri::command]
async fn get_object_usages(
    config: ConnectionConfig,
    target: definitions::ObjectDefinitionTarget,
) -> Result<definitions::ObjectUsages, AppError> {
    database::DatabaseService::object_usages(config, target).await
}

#[tauri::command]
async fn introspect_source(
    config: ConnectionConfig,
    request: Option<database::CatalogLoadRequest>,
) -> Result<SchemaInfo, AppError> {
    database::DatabaseService::introspect_catalog(
        config,
        request.unwrap_or(database::CatalogLoadRequest::Full),
    )
    .await
}

#[tauri::command]
async fn introspect_table(
    config: ConnectionConfig,
    schema: String,
    table: String,
) -> Result<Option<TableInfo>, AppError> {
    database::DatabaseService::introspect_table(config, schema, table).await
}

#[tauri::command]
async fn close_database_session(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: String,
) -> Result<(), AppError> {
    state
        .close_database_session(window.label(), &session_id)
        .await
}

#[tauri::command]
async fn database_session_statuses(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
) -> Result<Vec<windows::DatabaseSessionStatus>, String> {
    state.database_session_statuses(window.label()).await
}

#[tauri::command]
async fn disconnect_database(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
) -> Result<(), AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .disconnect()
        .await
}

#[tauri::command]
async fn get_schema(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    request: Option<database::CatalogLoadRequest>,
) -> Result<SchemaInfo, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .catalog(request.unwrap_or(database::CatalogLoadRequest::Full))
        .await
}

#[tauri::command]
async fn set_search_path(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    search_path: Option<String>,
) -> Result<Vec<String>, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .set_search_path(search_path)
        .await
}

#[tauri::command]
async fn execute_query(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    sql: String,
) -> Result<QueryResult, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .execute(sql)
        .await
}

#[tauri::command]
async fn open_table(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    schema: String,
    table: String,
) -> Result<QueryResult, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .open_table(schema, table)
        .await
}

#[tauri::command]
async fn grid_page(
    window: WebviewWindow,
    session_id: Option<String>,
    token: String,
    offset: u64,
    limit: u32,
    sort: Vec<grid::GridSort>,
    filters: Option<Vec<grid::GridFilter>>,
) -> Result<QueryResult, AppError> {
    window
        .state::<ProjectWindows>()
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .grid_page_filtered(token, offset, limit, sort, filters)
        .await
}

#[tauri::command]
async fn manage_grid_results(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    retain: Vec<String>,
    release: Vec<String>,
) -> Result<(), AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .manage_grid_results(retain, release)
}

#[tauri::command]
async fn refresh_grid_result(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    result_id: String,
) -> Result<QueryResult, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .refresh_grid_result(result_id)
        .await
}

#[tauri::command]
async fn describe_grid_result(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    result_id: String,
) -> Result<grid::GridRestoreSpec, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .describe_grid_result(result_id)
}

#[tauri::command]
async fn restore_grid_result(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    spec: grid::GridRestoreSpec,
) -> Result<QueryResult, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .restore_grid_result(spec)
        .await
}

#[tauri::command]
async fn submit_grid(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    token: String,
    changes: Vec<grid::GridChange>,
) -> Result<QueryResult, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .submit_grid(token, changes)
        .await
}

#[tauri::command]
async fn transaction_status(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
) -> Result<grid::TransactionStatus, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .transaction_status()
        .await
}

#[tauri::command]
async fn finish_transaction(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    commit: bool,
) -> Result<grid::TransactionStatus, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .finish_transaction(commit)
        .await
}

#[tauri::command]
async fn cancel_query(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
) -> Result<bool, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .cancel()
        .await
}

#[tauri::command]
async fn choose_ssh_key(app: tauri::AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .set_title("Choose SSH private key")
            .blocking_pick_file();
        selected
            .map(|file| {
                file.into_path()
                    .map(|path| path.to_string_lossy().into_owned())
                    .map_err(|error| error.to_string())
            })
            .transpose()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn export_ddl(
    app: tauri::AppHandle,
    config: ConnectionConfig,
    options: ddl_export::DdlExportOptions,
) -> Result<Option<ddl_export::DdlExportResult>, AppError> {
    options.validate()?;
    let destination = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Export DDL")
            .set_file_name("schema.sql")
            .add_filter("SQL", &["sql"])
            .blocking_save_file()
    })
    .await
    .map_err(|_| AppError::message("The export destination chooser could not be opened."))?;
    let Some(destination) = destination else {
        return Ok(None);
    };
    let path = destination
        .into_path()
        .map_err(|_| AppError::message("The DDL destination is unavailable."))?;
    ddl_export::export(config, options, &path).await.map(Some)
}

#[tauri::command]
async fn backup_database(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, pg_tools::ToolOperations>,
    request_id: String,
    config: ConnectionConfig,
    options: pg_tools::BackupOptions,
) -> Result<Option<ddl_export::DdlExportResult>, AppError> {
    options.export.validate()?;
    let operation = state.start(window.label(), request_id)?;
    let extension = options.format.extension();
    let globals = options.globals;
    let destination = tauri::async_runtime::spawn_blocking(move || {
        let chooser = app.dialog().file().set_title("Back Up Database");
        if extension.is_empty() {
            return chooser.set_file_name("backup").blocking_save_file();
        }
        chooser
            .set_file_name(format!(
                "{}.{extension}",
                if globals { "globals" } else { "backup" }
            ))
            .add_filter("PostgreSQL backup", &[extension])
            .blocking_save_file()
    })
    .await
    .map_err(|_| AppError::message("The backup destination chooser could not be opened."))?;
    let Some(destination) = destination else {
        return Ok(None);
    };
    let path = destination
        .into_path()
        .map_err(|_| AppError::message("The backup destination is unavailable."))?;
    pg_tools::backup(config, options, &path, operation.cancelled.clone())
        .await
        .map(Some)
}

#[tauri::command]
async fn choose_backup_file(
    app: tauri::AppHandle,
) -> Result<Option<pg_tools::BackupFile>, AppError> {
    let selected = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose PostgreSQL Backup")
            .add_filter("PostgreSQL backups", &["sql", "dump", "backup", "tar"])
            .blocking_pick_file()
    })
    .await
    .map_err(|_| AppError::message("The backup file chooser could not be opened."))?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    pg_tools::inspect_backup(
        selected
            .into_path()
            .map_err(|_| AppError::message("The backup file is unavailable."))?,
    )
    .await
    .map(Some)
}

#[tauri::command]
async fn choose_backup_directory(
    app: tauri::AppHandle,
) -> Result<Option<pg_tools::BackupFile>, AppError> {
    let selected = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose PostgreSQL Directory Backup")
            .blocking_pick_folder()
    })
    .await
    .map_err(|_| AppError::message("The backup folder chooser could not be opened."))?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    pg_tools::inspect_backup(
        selected
            .into_path()
            .map_err(|_| AppError::message("The backup folder is unavailable."))?,
    )
    .await
    .map(Some)
}

#[tauri::command]
async fn list_backup_contents(
    file: pg_tools::BackupFile,
    tool_path: Option<String>,
) -> Result<Vec<pg_tools::BackupEntry>, AppError> {
    pg_tools::list_backup(file, tool_path).await
}

#[tauri::command]
async fn restore_database(
    window: WebviewWindow,
    state: State<'_, pg_tools::ToolOperations>,
    windows: State<'_, ProjectWindows>,
    request_id: String,
    config: ConnectionConfig,
    options: pg_tools::RestoreOptions,
) -> Result<pg_tools::RestoreResult, AppError> {
    let operation = state.start(window.label(), request_id)?;
    windows
        .run_database_tool(
            window.label(),
            pg_tools::restore(config, options, operation.cancelled.clone()),
        )
        .await
}

#[tauri::command]
fn cancel_database_tool(
    window: WebviewWindow,
    state: State<'_, pg_tools::ToolOperations>,
    request_id: String,
) -> bool {
    state.cancel(window.label(), Some(&request_id))
}

#[tauri::command]
async fn export_result(
    app: tauri::AppHandle,
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    request: result_export::ResultExportRequest,
) -> Result<Option<result_export::ResultExportResult>, AppError> {
    request.validate()?;
    let database = state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?;
    let extension = request.extension();
    let destination = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Export Query Results")
            .set_file_name(format!("result.{extension}"))
            .add_filter(extension.to_uppercase(), &[extension])
            .blocking_save_file()
    })
    .await
    .map_err(|_| AppError::message("The export destination chooser could not be opened."))?;
    let Some(destination) = destination else {
        return Ok(None);
    };
    let path = destination
        .into_path()
        .map_err(|_| AppError::message("The result export destination is unavailable."))?;
    database
        .export_result(request, &path, move |progress| {
            let _ = window.emit_to(
                EventTarget::webview_window(window.label()),
                "result-export-progress",
                progress,
            );
        })
        .await
        .map(Some)
}

#[tauri::command]
fn cancel_result_export(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow,
    session_id: Option<String>,
    export_id: String,
) -> Result<bool, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .cancel_result_export(&export_id)
}

#[tauri::command]
async fn export_csv(app: tauri::AppHandle, csv: String) -> Result<bool, String> {
    if csv.len() > 30_000_000 {
        return Err("This CSV is too large to export.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let destination = app
            .dialog()
            .file()
            .set_title("Export query results")
            .set_file_name("query-results.csv")
            .add_filter("CSV", &["csv"])
            .blocking_save_file();
        let Some(destination) = destination else {
            return Ok(false);
        };
        let path = destination.into_path().map_err(|error| error.to_string())?;
        std::fs::write(path, csv).map_err(|error| error.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn profiles_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("connections.json"))
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn load_profiles(app: tauri::AppHandle) -> Result<Vec<ImportedSource>, String> {
    let path = profiles_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || datagrip::load_profiles(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_profiles(
    app: tauri::AppHandle,
    profiles: Vec<ImportedSource>,
) -> Result<Vec<ImportedSource>, String> {
    let path = profiles_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || datagrip::save_profiles(&path, profiles))
        .await
        .map_err(|error| error.to_string())?
}

fn workspace_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("projects.json"))
        .map_err(|error| error.to_string())
}

fn completion_learning_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("completion-learning.json"))
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn load_completion_learning(
    app: tauri::AppHandle,
    state: State<'_, completion_learning::CompletionLearning>,
) -> Result<completion_learning::CompletionLearningState, String> {
    state.load(&completion_learning_path(&app)?)
}

#[tauri::command]
fn record_completion_selection(
    app: tauri::AppHandle,
    state: State<'_, completion_learning::CompletionLearning>,
    scope: String,
    context: String,
    candidate: String,
    selection_id: String,
) -> Result<completion_learning::CompletionLearningState, String> {
    let value = state.record(
        &completion_learning_path(&app)?,
        scope,
        context,
        candidate,
        selection_id,
    )?;
    let _ = app.emit("completion-learning-changed", &value);
    Ok(value)
}

#[tauri::command]
fn configure_completion_learning(
    app: tauri::AppHandle,
    state: State<'_, completion_learning::CompletionLearning>,
    enabled: Option<bool>,
    reset: bool,
) -> Result<completion_learning::CompletionLearningState, String> {
    let value = state.configure(&completion_learning_path(&app)?, enabled, reset)?;
    let _ = app.emit("completion-learning-changed", &value);
    Ok(value)
}

fn workspace_title(window: &WebviewWindow, workspace: &WorkspaceState) {
    if let Some(project) = workspace
        .projects
        .iter()
        .find(|project| project.id == workspace.active_project_id)
    {
        let _ = window.set_title(&format!("{} — BirdSQL", project.name));
    }
}

#[tauri::command]
async fn load_workspace(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, ProjectWindows>,
    startup: State<'_, StartupImportError>,
) -> Result<WorkspaceState, String> {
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
    workspace_title(&window, &workspace);
    Ok(workspace)
}

#[tauri::command]
async fn save_workspace(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, ProjectWindows>,
    workspace: WorkspaceState,
) -> Result<WorkspaceState, String> {
    let project = workspace
        .projects
        .into_iter()
        .find(|project| project.id == workspace.active_project_id)
        .ok_or_else(|| "No active project was supplied.".to_string())?;
    state.save_project(
        &workspace_path(&app)?,
        &profiles_path(&app)?,
        window.label(),
        project,
    )
}

fn credential_scope(
    app: &tauri::AppHandle,
    window: &WebviewWindow,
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
async fn load_credentials(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, ProjectWindows>,
    profile_id: String,
    config: ConnectionConfig,
) -> Result<CredentialSecrets, String> {
    let _operation = state.operations.lock().await;
    let (identity, project) = credential_scope(&app, &window, &state, &profile_id, Some(&config))?;
    tauri::async_runtime::spawn_blocking(move || {
        credentials::load(&identity, &project, &profile_id, &config)
    })
    .await
    .map_err(|_| "The Keychain operation could not complete.".to_string())?
}

#[tauri::command]
async fn save_credentials(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, ProjectWindows>,
    profile_id: String,
    config: ConnectionConfig,
    secrets: CredentialSecrets,
) -> Result<(), String> {
    let _operation = state.operations.lock().await;
    let (identity, project) = credential_scope(&app, &window, &state, &profile_id, Some(&config))?;
    tauri::async_runtime::spawn_blocking(move || {
        credentials::save(&identity, &project, &profile_id, &config, secrets)
    })
    .await
    .map_err(|_| "The Keychain operation could not complete.".to_string())?
}

#[tauri::command]
async fn delete_credentials(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, ProjectWindows>,
    profile_id: String,
) -> Result<(), String> {
    let _operation = state.operations.lock().await;
    let (identity, project) = credential_scope(&app, &window, &state, &profile_id, None)?;
    tauri::async_runtime::spawn_blocking(move || {
        credentials::delete(&identity, &project, &profile_id)
    })
    .await
    .map_err(|_| "The Keychain operation could not complete.".to_string())?
}

fn project_window(app: &tauri::AppHandle, caller: &str, id: &str) -> Result<(), String> {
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
async fn open_project_window(
    app: tauri::AppHandle,
    window: WebviewWindow,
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
async fn switch_project(
    app: tauri::AppHandle,
    window: WebviewWindow,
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
    workspace_title(&window, &workspace);
    Ok(Some(workspace))
}

#[tauri::command]
async fn create_project(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, ProjectWindows>,
    project: ProjectWorkspace,
    separate_window: bool,
) -> Result<WorkspaceState, String> {
    let _operation = state.operations.lock().await;
    let id = project.id.clone();
    let mutate = || {
        state.add(
            &workspace_path(&app)?,
            &profiles_path(&app)?,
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
    if separate_window {
        project_window(&app, window.label(), &id)?;
    }
    workspace_title(&window, &workspace);
    let _ = app.emit("projects-changed", ());
    Ok(workspace)
}

#[tauri::command]
async fn rename_project(
    app: tauri::AppHandle,
    window: WebviewWindow,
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
async fn remove_project(
    app: tauri::AppHandle,
    window: WebviewWindow,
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
                let workspace = state.load(&path, &legacy, &label)?;
                if workspace.projects.len() < 2 {
                    return Err("Keep at least one project.".into());
                }
                let project = workspace
                    .projects
                    .iter()
                    .find(|project| project.id == workspace.active_project_id)
                    .ok_or_else(|| "This project no longer exists.".to_string())?;
                let profiles = project
                    .profiles
                    .iter()
                    .map(|profile| profile.id.clone())
                    .collect::<Vec<_>>();
                credentials::remove_project(
                    &operation_app.config().identifier,
                    &project.id,
                    &profiles,
                    || state.remove_project(&path, &legacy, &label),
                )
            })
            .await
            .map_err(|_| "The project removal could not complete.".to_string())?
        })
        .await?;
    if let Some(workspace) = &workspace {
        workspace_title(&window, workspace);
    }
    let _ = app.emit("projects-changed", ());
    Ok(workspace)
}

fn begin_shutdown(app: &tauri::AppHandle, purpose: shutdown::Purpose) -> Result<u64, String> {
    let state = app.state::<ProjectWindows>();
    let mut pending = state
        .quit
        .lock()
        .map_err(|_| "Quit coordination is unavailable.".to_string())?;
    let id = pending.start(app.webview_windows().keys().cloned().collect(), purpose)?;
    drop(pending);
    if let Err(error) = app.emit(
        if purpose == shutdown::Purpose::Update {
            "workspace-update"
        } else {
            "workspace-quit"
        },
        serde_json::json!({ "requestId": id }),
    ) {
        state
            .quit
            .lock()
            .map_err(|_| "Quit coordination is unavailable.")?
            .cancel_request(id);
        return Err(error.to_string());
    }
    Ok(id)
}

fn begin_quit(app: &tauri::AppHandle) -> Result<(), String> {
    begin_shutdown(app, shutdown::Purpose::Quit).map(|_| ())
}

fn shutdown_progress(app: &tauri::AppHandle, progress: shutdown::Progress) {
    match progress {
        shutdown::Progress::Waiting => {}
        shutdown::Progress::Canceled(purpose) => {
            if purpose == shutdown::Purpose::Update {
                updates::cancel(app);
            }
            let _ = app.emit("workspace-quit-cancelled", ());
        }
        shutdown::Progress::Complete(shutdown::Purpose::Quit) => app.exit(0),
        shutdown::Progress::Complete(shutdown::Purpose::Update) => {
            updates::install_and_restart(app)
        }
    }
}

#[tauri::command]
fn update_status(app: tauri::AppHandle) -> updates::UpdateStatus {
    updates::status(&app)
}

#[tauri::command]
async fn check_updates(
    app: tauri::AppHandle,
    automatic: Option<bool>,
) -> Result<updates::UpdateStatus, String> {
    updates::check(app, automatic.unwrap_or(false)).await
}

#[tauri::command]
async fn download_update(app: tauri::AppHandle) -> Result<updates::UpdateStatus, String> {
    updates::download(app).await
}

#[tauri::command]
fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    updates::prepare(&app)?;
    let id =
        begin_shutdown(&app, shutdown::Purpose::Update).inspect_err(|_| updates::cancel(&app))?;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        let canceled = app
            .state::<ProjectWindows>()
            .quit
            .lock()
            .is_ok_and(|mut pending| pending.cancel_request(id));
        if canceled {
            shutdown_progress(
                &app,
                shutdown::Progress::Canceled(shutdown::Purpose::Update),
            );
        }
    });
    Ok(())
}

#[tauri::command]
fn request_quit(app: tauri::AppHandle) -> Result<(), String> {
    begin_quit(&app)
}

#[tauri::command]
async fn quit_ready(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, ProjectWindows>,
    saved: bool,
    request_id: Option<u64>,
) -> Result<(), String> {
    let rejected = if saved {
        state.verify_idle(window.label()).await.err()
    } else {
        None
    };
    let mut pending = state
        .quit
        .lock()
        .map_err(|_| "Quit coordination is unavailable.".to_string())?;
    let progress = pending.acknowledge(
        window.label(),
        request_id.unwrap_or(0),
        saved && rejected.is_none(),
    );
    drop(pending);
    shutdown_progress(&app, progress);
    rejected.map_or(Ok(()), Err)
}

#[tauri::command]
async fn import_datagrip_credentials(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, ProjectWindows>,
    profile_ids: Vec<String>,
) -> Result<Vec<datagrip_credentials::CredentialImportResult>, String> {
    let _operation = state.operations.lock().await;
    let workspace = state.load(
        &workspace_path(&app)?,
        &profiles_path(&app)?,
        window.label(),
    )?;
    let project = workspace
        .projects
        .into_iter()
        .find(|project| project.id == workspace.active_project_id)
        .ok_or_else(|| "This project no longer exists.".to_string())?;
    let profiles = selected_credential_profiles(&project, &profile_ids)?;
    let identity = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || {
        datagrip_credentials::import_saved_credentials(&identity, &project.id, &profiles)
    })
    .await
    .map_err(|_| "The DataGrip credential migration could not complete.".to_string())
}

fn selected_credential_profiles(
    project: &ProjectWorkspace,
    profile_ids: &[String],
) -> Result<Vec<ImportedSource>, String> {
    if profile_ids.is_empty() || profile_ids.len() > 1_000 {
        return Err("Choose between 1 and 1,000 saved DataGrip sources.".into());
    }
    let mut profiles = Vec::new();
    let mut selected = std::collections::BTreeSet::new();
    for id in profile_ids {
        if !selected.insert(id.clone()) {
            continue;
        }
        let profile = project
            .profiles
            .iter()
            .find(|profile| profile.id == *id)
            .ok_or_else(|| "A selected data source does not belong to this project.".to_string())?;
        profiles.push(profile.clone());
    }
    Ok(profiles)
}

pub fn migrate_datagrip_passwords(
    profile_ids: &[String],
) -> Result<Vec<datagrip_credentials::CredentialImportResult>, String> {
    #[cfg(target_os = "macos")]
    {
        let context = application_context();
        let identity = context.config().identifier.clone();
        let home = std::env::var_os("HOME")
            .ok_or_else(|| "The application data directory is unavailable.".to_string())?;
        let directory = std::path::PathBuf::from(home)
            .join("Library/Application Support")
            .join(&identity);
        let path = directory.join("projects.json");
        if !path.is_file() {
            return Err("Open a BirdSQL project and import its DataGrip settings first.".into());
        }
        let workspace = projects::load_workspace(&path, &directory.join("connections.json"))?;
        let project = workspace
            .projects
            .iter()
            .find(|project| project.id == workspace.active_project_id)
            .ok_or_else(|| "The active project is unavailable.".to_string())?;
        let profiles = selected_credential_profiles(project, profile_ids)?;
        Ok(datagrip_credentials::import_saved_credentials(
            &identity,
            &project.id,
            &profiles,
        ))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = profile_ids;
        Err("Copying DataGrip's saved credentials requires macOS Keychain.".into())
    }
}

pub fn import_all_datagrip_projects() -> Result<datagrip_batch::BatchImportStatus, String> {
    let (home, identity) = home_and_identity()?;
    let path = data_directory(&home, &identity).join("projects.json");
    datagrip_batch::stage_all(&identity, &home, &path)
}

pub fn serve_mcp() -> Result<(), String> {
    let (home, identity) = home_and_identity()?;
    mcp::serve_stdio(&data_directory(&home, &identity));
    Ok(())
}

fn home_and_identity() -> Result<(std::path::PathBuf, String), String> {
    let home = std::env::var_os("HOME")
        .ok_or_else(|| "The application data directory is unavailable.".to_string())?;
    Ok((
        std::path::PathBuf::from(home),
        application_context().config().identifier.clone(),
    ))
}

fn data_directory(home: &std::path::Path, identity: &str) -> std::path::PathBuf {
    home.join("Library/Application Support").join(identity)
}

fn serve_project_tools(app: &tauri::AppHandle) {
    let Ok(directory) = app.path().app_data_dir() else {
        return;
    };
    let app = app.clone();
    mcp::listen(directory.clone(), move |tool, arguments| {
        if mcp::DATABASE_TOOLS.contains(&tool) {
            return read_shared_database(&app, &directory, tool, arguments);
        }
        let state = app.state::<ProjectWindows>();
        let _operation = state.operations.blocking_lock();
        let (result, changed) =
            state.with_open_projects(|open| mcp::execute(&directory, open, tool, arguments))?;
        if changed {
            let _ = app.emit("projects-changed", ());
        }
        Ok(result)
    });
}

fn read_shared_database(
    app: &tauri::AppHandle,
    directory: &std::path::Path,
    tool: &str,
    arguments: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let (project, source) = {
        let state = app.state::<ProjectWindows>();
        let _operation = state.operations.blocking_lock();
        let workspace = projects::load_workspace(
            &directory.join("projects.json"),
            &directory.join("connections.json"),
        )?;
        mcp::shared_database(&workspace, arguments)?
    };
    let mut config = source.config;
    let secrets = credentials::load(&app.config().identifier, &project, &source.id, &config)?;
    config.password = secrets.password;
    if let Some(ssh) = config.ssh.as_mut() {
        ssh.password = secrets.ssh_password;
        ssh.passphrase = secrets.ssh_passphrase;
    }
    tauri::async_runtime::block_on(mcp::read_database(config, tool, arguments))
}

fn application_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

#[tauri::command]
async fn discover_datagrip() -> Result<Vec<ConfigurationCandidate>, String> {
    tauri::async_runtime::spawn_blocking(datagrip::discover_datagrip)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn import_datagrip_xml(xml: String) -> Result<ImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || datagrip::parse_datagrip_xml(&xml, None))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn import_datagrip_file(
    app: tauri::AppHandle,
    path: Option<String>,
) -> Result<Option<ImportResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = match path {
            Some(path) => std::path::PathBuf::from(path),
            None => {
                let selected = app
                    .dialog()
                    .file()
                    .set_title("Import DataGrip data sources")
                    .add_filter("DataGrip configuration", &["xml", "zip"])
                    .blocking_pick_file();
                let Some(selected) = selected else {
                    return Ok(None);
                };
                selected.into_path().map_err(|error| error.to_string())?
            }
        };
        datagrip::import_file(&path).map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn project_sql_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("project-sql-folders.json"))
        .map_err(|error| error.to_string())
}
fn sql_project(
    app: &tauri::AppHandle,
    window: &WebviewWindow,
    state: &ProjectWindows,
) -> Result<String, String> {
    Ok(state
        .load(&workspace_path(app)?, &profiles_path(app)?, window.label())?
        .active_project_id)
}
#[tauri::command]
async fn project_sql_files(
    app: tauri::AppHandle,
    window: WebviewWindow,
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
async fn add_project_sql_folder(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, ProjectWindows>,
) -> Result<project_sql::ProjectSqlFiles, String> {
    let project = {
        let _operation = state.operations.lock().await;
        sql_project(&app, &window, &state)?
    };
    let chooser = app.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        chooser
            .dialog()
            .file()
            .set_title("Add project SQL folder")
            .blocking_pick_folder()
    })
    .await
    .map_err(|_| "The SQL folder chooser could not finish.".to_string())?;
    let _operation = state.operations.lock().await;
    if sql_project(&app, &window, &state)? != project {
        return Err("The project changed while choosing its SQL folder.".into());
    }
    let path = project_sql_path(&app)?;
    let selected = selected
        .map(|folder| {
            folder
                .into_path()
                .map_err(|_| "The selected SQL folder is unavailable.".to_string())
        })
        .transpose()?;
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
async fn remove_project_sql_folder(
    app: tauri::AppHandle,
    window: WebviewWindow,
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
async fn read_project_sql_file(
    app: tauri::AppHandle,
    window: WebviewWindow,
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

const SQL_FILE_LIMIT: usize = 2 * 1024 * 1024;

#[derive(serde::Serialize)]
struct SqlFile {
    path: String,
    name: String,
    sql: String,
}

#[derive(serde::Serialize)]
struct SavedSqlFile {
    path: String,
    name: String,
}

fn sql_file_identity(path: &std::path::Path) -> Result<SavedSqlFile, String> {
    if !path.is_absolute() {
        return Err("Select an absolute SQL file path.".into());
    }
    let name = path
        .file_name()
        .ok_or_else(|| "The SQL file requires a file name.".to_string())?
        .to_string_lossy()
        .into_owned();
    Ok(SavedSqlFile {
        path: path.to_string_lossy().into_owned(),
        name,
    })
}

fn read_sql_file(path: &std::path::Path) -> Result<SqlFile, String> {
    use std::io::Read;
    let identity = sql_file_identity(path)?;
    let metadata = std::fs::metadata(path)
        .map_err(|_| "The selected SQL file could not be opened.".to_string())?;
    if !metadata.is_file() {
        return Err("Select a regular SQL file.".into());
    }
    if metadata.len() > SQL_FILE_LIMIT as u64 {
        return Err("SQL files must be 2 MiB or smaller.".into());
    }
    let file = std::fs::File::open(path)
        .map_err(|_| "The selected SQL file could not be opened.".to_string())?;
    let mut bytes = Vec::new();
    file.take(SQL_FILE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The selected SQL file could not be read.".to_string())?;
    if bytes.len() > SQL_FILE_LIMIT {
        return Err("SQL files must be 2 MiB or smaller.".into());
    }
    let sql = String::from_utf8(bytes)
        .map_err(|_| "The selected SQL file must use UTF-8 text encoding.".to_string())?;
    Ok(SqlFile {
        path: identity.path,
        name: identity.name,
        sql: sql.strip_prefix('\u{feff}').unwrap_or(&sql).to_string(),
    })
}

fn write_sql_file(path: &std::path::Path, sql: &str) -> Result<SavedSqlFile, String> {
    if sql.len() > SQL_FILE_LIMIT {
        return Err("SQL files must be 2 MiB or smaller.".into());
    }
    let identity = sql_file_identity(path)?;
    if path.exists()
        && !std::fs::metadata(path)
            .map_err(|_| "The SQL file could not be inspected.".to_string())?
            .is_file()
    {
        return Err("Select a regular SQL file.".into());
    }
    std::fs::write(path, sql).map_err(|_| "The SQL file could not be saved.".to_string())?;
    Ok(identity)
}

#[tauri::command]
async fn export_project_package(
    app: tauri::AppHandle,
    package: portable_project::PortableProject,
) -> Result<bool, String> {
    let bytes = portable_project::encode(package)?;
    tauri::async_runtime::spawn_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .set_title("Export BirdSQL project")
            .set_file_name("project.birdsql")
            .add_filter("BirdSQL project", &["birdsql"])
            .blocking_save_file();
        let Some(selected) = selected else {
            return Ok(false);
        };
        let path = selected
            .into_path()
            .map_err(|_| "The project destination is unavailable.")?;
        portable_project::write(&path, &bytes)?;
        Ok(true)
    })
    .await
    .map_err(|_| "Project export could not finish.".to_string())?
}

#[tauri::command]
async fn import_project_package(
    app: tauri::AppHandle,
) -> Result<Option<portable_project::PortableProject>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .set_title("Import BirdSQL project")
            .add_filter("BirdSQL project", &["birdsql", "json"])
            .blocking_pick_file();
        let Some(selected) = selected else {
            return Ok(None);
        };
        let path = selected
            .into_path()
            .map_err(|_| "The project file is unavailable.")?;
        portable_project::read(&path).map(Some)
    })
    .await
    .map_err(|_| "Project import could not finish.".to_string())?
}

#[tauri::command]
async fn open_sql_file(app: tauri::AppHandle) -> Result<Option<SqlFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .set_title("Open SQL file")
            .add_filter("SQL", &["sql"])
            .blocking_pick_file();
        let Some(selected) = selected else {
            return Ok(None);
        };
        let path = selected
            .into_path()
            .map_err(|_| "The selected SQL file is unavailable.".to_string())?;
        read_sql_file(&path).map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_sql_file(
    app: tauri::AppHandle,
    path: Option<String>,
    sql: String,
) -> Result<Option<SavedSqlFile>, String> {
    if sql.len() > SQL_FILE_LIMIT {
        return Err("SQL files must be 2 MiB or smaller.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let path = match path {
            Some(path) => std::path::PathBuf::from(path),
            None => {
                let selected = app
                    .dialog()
                    .file()
                    .set_title("Save SQL file")
                    .set_file_name("query.sql")
                    .add_filter("SQL", &["sql"])
                    .blocking_save_file();
                let Some(selected) = selected else {
                    return Ok(None);
                };
                selected
                    .into_path()
                    .map_err(|_| "The selected SQL destination is unavailable.".to_string())?
            }
        };
        write_sql_file(&path, &sql).map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn copy_text(app: tauri::AppHandle, text: String) -> Result<(), String> {
    if text.len() > 30_000_000 {
        return Err("This selection is too large to copy.".into());
    }
    app.clipboard()
        .write_text(text)
        .map_err(|_| "The selection could not be copied to the clipboard.".to_string())
}

#[tauri::command]
fn read_text(app: tauri::AppHandle) -> Result<String, String> {
    let value = app
        .clipboard()
        .read_text()
        .map_err(|_| "Could not read text from the clipboard.".to_string())?;
    if value.len() > 2 * 1024 * 1024 {
        return Err("Clipboard text exceeds the 2 MiB limit.".into());
    }
    Ok(value)
}

fn append_actions<R: Runtime>(
    app: &tauri::AppHandle<R>,
    submenu: &Submenu<R>,
    actions: &[(&str, &str, Option<&str>)],
) -> tauri::Result<()> {
    for (id, label, accelerator) in actions {
        submenu.append(&MenuItem::with_id(app, *id, *label, true, *accelerator)?)?;
    }
    Ok(())
}

fn application_menu<R: Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::new(app)?;
    #[cfg(target_os = "macos")]
    {
        let application = Submenu::new(app, "BirdSQL", true)?;
        application.append_items(&[
            &PredefinedMenuItem::about(app, Some("About BirdSQL"), None)?,
            &MenuItem::with_id(
                app,
                "app.preferences",
                "Preferences…",
                true,
                Some("CmdOrCtrl+,"),
            )?,
            &MenuItem::with_id(
                app,
                "help.checkUpdates",
                "Check for Updates…",
                true,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ])?;
        menu.append(&application)?;
    }
    let file = Submenu::new(app, "File", true)?;
    append_actions(
        app,
        &file,
        &[
            ("file.newProject", "New Project…", None),
            ("file.openProject", "Open Project…", None),
            (
                "file.openProjectWindow",
                "Open Project in New Window…",
                None,
            ),
            ("file.renameProject", "Rename Project…", None),
            ("file.removeProject", "Remove Project…", None),
        ],
    )?;
    file.append(&PredefinedMenuItem::separator(app)?)?;
    let new = Submenu::new(app, "New", true)?;
    append_actions(
        app,
        &new,
        &[
            ("file.newQuery", "Query Console", None),
            ("file.newSession", "Console with Independent Session", None),
            ("file.newSql", "SQL File", None),
            ("schema.newTable", "Table", None),
            ("schema.newView", "View", None),
            ("schema.newSchema", "Schema", None),
            ("file.newConnection", "Data Source…", None),
        ],
    )?;
    file.append(&new)?;
    file.append(&PredefinedMenuItem::separator(app)?)?;
    append_actions(
        app,
        &file,
        &[
            ("file.exportDdl", "Export DDL…", None),
            ("tools.tableDesigner", "Table Designer…", None),
            ("tools.compareSchemas", "Compare Schemas…", None),
            ("tools.serverActivity", "Server Activity…", None),
            ("file.backupDatabase", "Back Up Database…", None),
            ("file.restoreDatabase", "Restore Database…", None),
            ("file.openSql", "Open SQL File…", Some("CmdOrCtrl+O")),
            ("file.saveSql", "Save", Some("CmdOrCtrl+S")),
            ("file.saveSqlAs", "Save As…", Some("CmdOrCtrl+Shift+S")),
            ("file.closeTab", "Close Tab", Some("CmdOrCtrl+W")),
        ],
    )?;
    file.append(&PredefinedMenuItem::separator(app)?)?;
    append_actions(
        app,
        &file,
        &[(
            "tools.dataSources",
            "Data Sources…",
            Some("CmdOrCtrl+Shift+Comma"),
        )],
    )?;
    #[cfg(not(target_os = "macos"))]
    file.append(&PredefinedMenuItem::quit(app, None)?)?;
    menu.append(&file)?;
    let edit = Submenu::new(app, "Edit", true)?;
    append_actions(
        app,
        &edit,
        &[
            ("edit.undo", "Undo", Some("CmdOrCtrl+Z")),
            ("edit.redo", "Redo", Some("CmdOrCtrl+Shift+Z")),
        ],
    )?;
    edit.append_items(&[
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::cut(app, None)?,
        &PredefinedMenuItem::copy(app, None)?,
        &PredefinedMenuItem::paste(app, None)?,
        &PredefinedMenuItem::select_all(app, None)?,
        &PredefinedMenuItem::separator(app)?,
    ])?;
    append_actions(
        app,
        &edit,
        &[
            ("edit.find", "Find…", Some("CmdOrCtrl+F")),
            ("edit.replace", "Replace…", Some("CmdOrCtrl+Alt+F")),
        ],
    )?;
    edit.append(&PredefinedMenuItem::separator(app)?)?;
    append_actions(
        app,
        &edit,
        &[
            ("code.complete", "Code Completion", Some("Ctrl+Space")),
            (
                "code.completeSmart",
                "Type-Matching Completion",
                Some("Ctrl+Shift+Space"),
            ),
            ("code.completionSettings", "SQL Completion Settings…", None),
            ("code.documentation", "Quick Documentation", Some("F1")),
            ("code.format", "Reformat Code", Some("CmdOrCtrl+Alt+L")),
            (
                "code.toggleComment",
                "Comment with Line Comment",
                Some("CmdOrCtrl+Slash"),
            ),
        ],
    )?;
    let folding = Submenu::new(app, "Folding", true)?;
    append_actions(
        app,
        &folding,
        &[
            ("code.unfold", "Expand", None),
            ("code.fold", "Collapse", None),
            ("code.unfoldAll", "Expand All", None),
            ("code.foldAll", "Collapse All", None),
        ],
    )?;
    edit.append(&folding)?;
    menu.append(&edit)?;
    let view = Submenu::new(app, "View", true)?;
    append_actions(
        app,
        &view,
        &[
            ("view.database", "Database", Some("CmdOrCtrl+1")),
            ("view.history", "Query History", Some("CmdOrCtrl+2")),
            ("view.files", "Files", None),
            ("view.structure", "Structure", None),
            ("view.ai", "AI Chat", None),
            ("view.toggleExplorer", "Show / Hide Database Explorer", None),
            ("view.toggleResults", "Show / Hide Services", None),
        ],
    )?;
    view.append(&PredefinedMenuItem::separator(app)?)?;
    append_actions(
        app,
        &view,
        &[
            ("view.toggleTheme", "Switch Color Theme", None),
            (
                "view.editorZoomIn",
                "Increase Editor Font Size",
                Some("CmdOrCtrl+Equal"),
            ),
            (
                "view.editorZoomOut",
                "Decrease Editor Font Size",
                Some("CmdOrCtrl+Minus"),
            ),
            (
                "view.editorZoomReset",
                "Reset Editor Font Size",
                Some("CmdOrCtrl+0"),
            ),
        ],
    )?;
    menu.append(&view)?;
    let navigate = Submenu::new(app, "Navigate", true)?;
    append_actions(
        app,
        &navigate,
        &[
            (
                "navigate.declaration",
                "Go to Declaration",
                Some("CmdOrCtrl+B"),
            ),
            (
                "navigate.selectInDatabase",
                "Select in Database Explorer",
                Some("Alt+Shift+B"),
            ),
            ("navigate.findUsages", "Find Usages", Some("Alt+F7")),
            ("navigate.back", "Back", Some("CmdOrCtrl+[")),
            ("navigate.forward", "Forward", Some("CmdOrCtrl+]")),
            ("navigate.gotoLine", "Line:Column…", Some("CmdOrCtrl+L")),
            ("navigate.focusEditor", "Jump to Query Console", None),
            ("navigate.focusExplorer", "Jump to Database Explorer", None),
            ("navigate.nextTab", "Next Query Tab", Some("Ctrl+Tab")),
            (
                "navigate.previousTab",
                "Previous Query Tab",
                Some("Ctrl+Shift+Tab"),
            ),
        ],
    )?;
    menu.append(&navigate)?;
    let run = Submenu::new(app, "Run", true)?;
    append_actions(
        app,
        &run,
        &[
            (
                "run.statement",
                "Execute Statement",
                Some("CmdOrCtrl+Enter"),
            ),
            (
                "run.all",
                "Execute All Statements",
                Some("CmdOrCtrl+Shift+Enter"),
            ),
            ("run.explain", "Explain Plan", Some("CmdOrCtrl+Alt+Enter")),
            ("run.analyze", "Analyze Query…", None),
            ("run.cancel", "Stop Execution", Some("CmdOrCtrl+Period")),
            ("ai.settings", "AI Settings…", None),
            ("query.assistant", "Build Query with Local AI…", None),
            ("query.explain", "Explain SQL with Local AI…", None),
            ("query.modify", "Modify SQL with Local AI…", None),
            ("query.fix", "Fix SQL Error with Local AI…", None),
            ("grid.submit", "Submit Grid Changes", None),
            ("grid.commit", "Submit and Commit", None),
            ("grid.rollback", "Roll Back", None),
        ],
    )?;
    run.append(&PredefinedMenuItem::separator(app)?)?;
    append_actions(
        app,
        &run,
        &[
            (
                "tools.refreshSchema",
                "Refresh Data Source",
                Some("CmdOrCtrl+Shift+R"),
            ),
            ("tools.disconnect", "Deactivate Data Source", None),
        ],
    )?;
    menu.append(&run)?;
    let window = Submenu::new(app, "Window", true)?;
    window.append_items(&[
        &PredefinedMenuItem::minimize(app, None)?,
        &PredefinedMenuItem::maximize(app, None)?,
    ])?;
    window.append(&PredefinedMenuItem::separator(app)?)?;
    let editor_tabs = Submenu::new(app, "Editor Tabs", true)?;
    append_actions(
        app,
        &editor_tabs,
        &[
            ("file.closeTab", "Close", None),
            ("file.closeOtherTabs", "Close Other Tabs", None),
            ("file.closeAllTabs", "Close All Tabs", None),
            ("file.closeUnpinnedTabs", "Close All but Pinned", None),
            ("file.closeUnmodifiedTabs", "Close Unmodified Tabs", None),
            ("file.closeTabsLeft", "Close Tabs to the Left", None),
            ("file.closeTabsRight", "Close Tabs to the Right", None),
            ("file.pinTab", "Pin Active Tab", None),
            (
                "file.reopenTab",
                "Reopen Closed Tab",
                Some("CmdOrCtrl+Shift+T"),
            ),
        ],
    )?;
    window.append(&editor_tabs)?;
    append_actions(
        app,
        &window,
        &[(
            "view.maximizeEditor",
            "Hide All Tool Windows",
            Some("Ctrl+Shift+F12"),
        )],
    )?;
    menu.append(&window)?;
    let help = Submenu::new(app, "Help", true)?;
    append_actions(
        app,
        &help,
        &[
            (
                "navigate.findAction",
                "Find Action…",
                Some("CmdOrCtrl+Shift+A"),
            ),
            ("help.shortcuts", "Keyboard Shortcuts", None),
            ("help.checkUpdates", "Check for Updates…", None),
            ("help.documentation", "Getting Started", None),
            ("help.diagnostics", "Support Diagnostics…", None),
            ("help.about", "About BirdSQL", None),
        ],
    )?;
    menu.append(&help)?;
    Ok(menu)
}

pub fn run() {
    tauri::Builder::default()
        .manage(StartupImportError::default())
        .setup(|app| {
            let result = (|| {
                projects::activate_staged_projects(
                    &workspace_path(app.handle())?,
                    &profiles_path(app.handle())?,
                )?;
                Ok::<(), String>(())
            })();
            if let Err(error) = result {
                *app.state::<StartupImportError>()
                    .0
                    .lock()
                    .map_err(|_| "The startup import status is unavailable.")? = Some(error);
            }
            serve_project_tools(app.handle());
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .menu(application_menu)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if [
                "file.",
                "edit.",
                "view.",
                "navigate.",
                "code.",
                "run.",
                "query.",
                "ai.",
                "grid.",
                "tools.",
                "help.",
                "schema.",
            ]
            .iter()
            .any(|prefix| id.starts_with(prefix))
                && let Some(window) = app
                    .webview_windows()
                    .into_values()
                    .find(|window| window.is_focused().unwrap_or(false))
            {
                let _ = app.emit_to(
                    EventTarget::webview_window(window.label()),
                    "menu-action",
                    id,
                );
            }
        })
        .on_page_load(|webview, event| {
            if matches!(event.event(), tauri::webview::PageLoadEvent::Started)
                && let Some(sessions) = webview.try_state::<ai_claude::ClaudeTerminals>()
            {
                sessions.close_window(webview.label());
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event
                && let Some(databases) = window
                    .app_handle()
                    .state::<ProjectWindows>()
                    .remove_window(window.label())
            {
                tauri::async_runtime::spawn(async move {
                    for database in databases {
                        let _ = database.cancel().await;
                        let _ = database.disconnect().await;
                    }
                });
            }
            if let tauri::WindowEvent::Destroyed = event {
                window
                    .app_handle()
                    .state::<pg_tools::ToolOperations>()
                    .cancel(window.label(), None);
                window
                    .app_handle()
                    .state::<assistant::Assistant>()
                    .close_window(window.label());
                window
                    .state::<ai_claude::ClaudeTerminals>()
                    .close_window(window.label());
                let state = window.app_handle().state::<ProjectWindows>();
                if let Ok(mut pending) = state.quit.lock() {
                    let progress = pending.destroyed(window.label());
                    drop(pending);
                    shutdown_progress(window.app_handle(), progress);
                }
            }
        })
        .manage(project_sql::ProjectSqlFolders::default())
        .manage(ProjectWindows::default())
        .manage(pg_tools::ToolOperations::default())
        .manage(updates::Updates::default())
        .manage(assistant::Assistant::default())
        .manage(ai_grants::Grants::default())
        .manage(ai_claude::ClaudeTerminals::default())
        .manage(ai_cloud::CloudState::default())
        .manage(completion_learning::CompletionLearning::default())
        .invoke_handler(tauri::generate_handler![
            diagnostics::support_diagnostics,
            diagnostics::export_support_diagnostics,
            open_connection_help,
            open_password_manager_help,
            password_manager_status,
            browse_onepassword,
            ai_inline,
            ai_chat,
            ai_grants::installed_assistant_status,
            ai_grants::configure_installed_assistant,
            ai_claude::claude_terminal_start,
            ai_claude::claude_terminal_write,
            ai_claude::claude_terminal_read,
            ai_claude::claude_terminal_resize,
            ai_claude::claude_terminal_close,
            ai_cloud_status,
            configure_ai_cloud,
            assistant_status,
            download_assistant_model,
            remove_assistant_model,
            cancel_assistant,
            generate_query,
            connect_database,
            test_database_connection,
            disconnect_database,
            close_database_session,
            database_session_statuses,
            get_schema,
            set_search_path,
            get_object_definition,
            schema_structure,
            server_activity,
            signal_server_backend,
            get_object_usages,
            introspect_source,
            introspect_table,
            execute_query,
            grid_page,
            manage_grid_results,
            refresh_grid_result,
            describe_grid_result,
            restore_grid_result,
            open_table,
            submit_grid,
            transaction_status,
            finish_transaction,
            cancel_query,
            export_csv,
            export_result,
            cancel_result_export,
            export_ddl,
            backup_database,
            choose_backup_file,
            choose_backup_directory,
            list_backup_contents,
            restore_database,
            cancel_database_tool,
            choose_ssh_key,
            load_profiles,
            save_profiles,
            load_workspace,
            load_completion_learning,
            record_completion_selection,
            configure_completion_learning,
            save_workspace,
            load_credentials,
            save_credentials,
            delete_credentials,
            open_project_window,
            switch_project,
            create_project,
            rename_project,
            remove_project,
            request_quit,
            quit_ready,
            update_status,
            check_updates,
            download_update,
            install_update,
            discover_datagrip,
            import_datagrip_credentials,
            import_datagrip_file,
            import_datagrip_xml,
            project_sql_files,
            add_project_sql_folder,
            remove_project_sql_folder,
            read_project_sql_file,
            open_sql_file,
            export_project_package,
            import_project_package,
            save_sql_file,
            copy_text,
            read_text
        ])
        .build(application_context())
        .expect("Failed to build BirdSQL")
        .run(|app, event| {
            if matches!(&event, tauri::RunEvent::Exit) {
                app.state::<assistant::Assistant>().shutdown();
                local_inference::unload();
            }
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
                && (!app.webview_windows().is_empty()
                    || app
                        .state::<updates::Updates>()
                        .installing
                        .load(Ordering::SeqCst))
            {
                api.prevent_exit();
                if !app
                    .state::<updates::Updates>()
                    .installing
                    .load(Ordering::SeqCst)
                {
                    let _ = begin_quit(app);
                }
            }
        });
}

#[cfg(test)]
mod credential_selection_tests {
    use super::*;

    #[test]
    fn migration_selects_only_owned_profiles_and_rejects_foreign_or_empty_requests() {
        let sources = datagrip::parse_datagrip_xml(
            "<data-sources><data-source name=\"Owned\" uuid=\"owned\"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://localhost/postgres</jdbc-url><user-name>reader</user-name></data-source></data-sources>",
            None,
        )
        .unwrap()
        .sources;
        let workspace = projects::default_workspace(sources);
        let project = &workspace.projects[0];
        assert!(selected_credential_profiles(project, &[]).is_err());
        assert!(selected_credential_profiles(project, &["foreign".into()]).is_err());
        assert!(
            selected_credential_profiles(project, &["datagrip:owned".into(), "foreign".into()])
                .is_err()
        );
        assert!(
            selected_credential_profiles(project, &vec!["datagrip:owned".into(); 1_001]).is_err()
        );
        let profiles = selected_credential_profiles(
            project,
            &["datagrip:owned".into(), "datagrip:owned".into()],
        )
        .unwrap();
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].id, "datagrip:owned");
    }
}

#[cfg(test)]
mod file_tests {
    use super::{SQL_FILE_LIMIT, read_sql_file, write_sql_file};

    #[test]
    fn sql_files_round_trip_utf8_and_utf8_bom() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("query.sql");
        let saved = write_sql_file(&path, "SELECT 'ü';").unwrap();
        assert_eq!(saved.name, "query.sql");
        assert_eq!(read_sql_file(&path).unwrap().sql, "SELECT 'ü';");
        std::fs::write(&path, "\u{feff}SELECT 1;").unwrap();
        assert_eq!(read_sql_file(&path).unwrap().sql, "SELECT 1;");
    }

    #[test]
    fn invalid_or_large_sql_files_are_rejected_before_existing_content_changes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("query.sql");
        std::fs::write(&path, "SELECT 1;").unwrap();
        assert!(write_sql_file(&path, &"x".repeat(SQL_FILE_LIMIT + 1)).is_err());
        assert_eq!(read_sql_file(&path).unwrap().sql, "SELECT 1;");
        std::fs::write(&path, [0xff]).unwrap();
        assert!(read_sql_file(&path).is_err());
        std::fs::write(&path, "x".repeat(SQL_FILE_LIMIT + 1)).unwrap();
        assert!(read_sql_file(&path).is_err());
        assert!(read_sql_file(directory.path()).is_err());
        assert!(write_sql_file(std::path::Path::new("relative.sql"), "SELECT 1;").is_err());
    }
}
