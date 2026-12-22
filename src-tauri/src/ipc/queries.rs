use crate::database::{
    self, AppError, ConnectionConfig, ConnectionInfo, QueryResult, SchemaInfo, TableInfo,
};
use crate::{
    definitions, grid, schema_design,
    windows::{self, ProjectWindows},
};
use tauri::{Emitter, EventTarget, Manager, Runtime, State, WebviewWindow};

#[tauri::command]
pub(crate) async fn connect_database<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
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
pub(crate) async fn test_database_connection(
    config: ConnectionConfig,
) -> Result<ConnectionInfo, AppError> {
    database::DatabaseService::test_connection(config).await
}

#[tauri::command]
pub(crate) async fn get_object_definition(
    config: ConnectionConfig,
    target: definitions::ObjectDefinitionTarget,
) -> Result<definitions::ObjectDefinition, AppError> {
    database::DatabaseService::object_definition(config, target).await
}
#[tauri::command]
pub(crate) async fn schema_structure(
    config: ConnectionConfig,
    schema: String,
) -> Result<schema_design::SchemaSnapshot, AppError> {
    database::DatabaseService::schema_structure(config, schema).await
}
#[tauri::command]
pub(crate) async fn table_comparison_rows(
    config: ConnectionConfig,
    schema: String,
    table: String,
) -> Result<database::StatementResult, AppError> {
    database::DatabaseService::table_comparison_rows(config, schema, table).await
}
#[tauri::command]
pub(crate) async fn server_activity(
    config: ConnectionConfig,
) -> Result<database::ServerActivity, AppError> {
    database::DatabaseService::server_activity(config, None).await
}
#[tauri::command]
pub(crate) async fn signal_server_backend(
    config: ConnectionConfig,
    signal: database::BackendSignal,
) -> Result<database::ServerActivity, AppError> {
    database::DatabaseService::server_activity(config, Some(signal)).await
}
#[tauri::command]
pub(crate) async fn database_health(
    config: ConnectionConfig,
) -> Result<database::DatabaseHealthSnapshot, AppError> {
    database::DatabaseService::database_health(config).await
}
#[tauri::command]
pub(crate) async fn start_channel_listener<R: Runtime>(
    state: State<'_, database::ChannelListeners>,
    window: WebviewWindow<R>,
    config: ConnectionConfig,
    channel: String,
) -> Result<Vec<String>, AppError> {
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    state
        .listen(window.label(), config, channel, move |notification| {
            let _ = app.emit_to(
                EventTarget::webview_window(&label),
                "pg-channel-notification",
                notification,
            );
        })
        .await
}
#[tauri::command]
pub(crate) async fn stop_channel_listener<R: Runtime>(
    state: State<'_, database::ChannelListeners>,
    window: WebviewWindow<R>,
    channel: Option<String>,
) -> Result<Vec<String>, AppError> {
    state.unlisten(window.label(), channel).await
}
#[tauri::command]
pub(crate) async fn send_channel_notification(
    config: ConnectionConfig,
    channel: String,
    payload: String,
) -> Result<(), AppError> {
    database::send_notification(config, channel, payload).await
}
#[tauri::command]
pub(crate) async fn get_object_usages(
    config: ConnectionConfig,
    target: definitions::ObjectDefinitionTarget,
) -> Result<definitions::ObjectUsages, AppError> {
    database::DatabaseService::object_usages(config, target).await
}

#[tauri::command]
pub(crate) async fn introspect_source(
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
pub(crate) async fn introspect_table(
    config: ConnectionConfig,
    schema: String,
    table: String,
) -> Result<Option<TableInfo>, AppError> {
    database::DatabaseService::introspect_table(config, schema, table).await
}

#[tauri::command]
pub(crate) async fn close_database_session<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
    session_id: String,
) -> Result<(), AppError> {
    state
        .close_database_session(window.label(), &session_id)
        .await
}

#[tauri::command]
pub(crate) async fn database_session_statuses<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
) -> Result<Vec<windows::DatabaseSessionStatus>, String> {
    state.database_session_statuses(window.label()).await
}

#[tauri::command]
pub(crate) async fn disconnect_database<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
    session_id: Option<String>,
) -> Result<(), AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .disconnect()
        .await
}

#[tauri::command]
pub(crate) async fn get_schema<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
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
pub(crate) async fn set_search_path<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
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
pub(crate) async fn execute_query<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
    session_id: Option<String>,
    sql: String,
    cancel_id: Option<String>,
) -> Result<QueryResult, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .execute_with_cancel_id(sql, cancel_id)
        .await
}

#[tauri::command]
pub(crate) async fn open_table<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
    session_id: Option<String>,
    schema: String,
    table: String,
    cancel_id: Option<String>,
) -> Result<QueryResult, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .open_table_with_cancel_id(schema, table, cancel_id)
        .await
}

#[tauri::command]
pub(crate) async fn grid_page<R: Runtime>(
    window: WebviewWindow<R>,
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
pub(crate) async fn manage_grid_results<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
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
pub(crate) async fn refresh_grid_result<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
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
pub(crate) async fn describe_grid_result<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
    session_id: Option<String>,
    result_id: String,
) -> Result<grid::GridRestoreSpec, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .describe_grid_result(result_id)
}

#[tauri::command]
pub(crate) async fn restore_grid_result<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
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
pub(crate) async fn submit_grid<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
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
pub(crate) async fn transaction_status<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
    session_id: Option<String>,
) -> Result<grid::TransactionStatus, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .transaction_status()
        .await
}

#[tauri::command]
pub(crate) async fn finish_transaction<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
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
pub(crate) async fn cancel_query<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
    session_id: Option<String>,
    cancel_id: Option<String>,
    disconnect: Option<bool>,
) -> Result<bool, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .cancel_query(cancel_id.as_deref(), disconnect.unwrap_or(false))
        .await
}

#[tauri::command]
pub(crate) async fn transform_postgis_geometries<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
    session_id: Option<String>,
    connection_id: String,
    geometries: Vec<String>,
    target_srid: i32,
) -> Result<Vec<Option<String>>, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .transform_postgis_geometries(&connection_id, geometries, target_srid)
        .await
}

#[tauri::command]
pub(crate) async fn fetch_map_tile(
    cache: State<'_, crate::map_tiles::MapTileCache>,
    provider: String,
    z: u8,
    x: u32,
    y: u32,
) -> Result<String, AppError> {
    cache.fetch_tile(&provider, z, x, y).await
}
