use crate::grid::{
    self, GridCache, GridChange, GridDescriptor, GridFilter, GridPage, GridRestoreSpec, GridSort,
    TransactionStatus,
};
use crate::ssh::{SshConfig, SshSession};
use futures_util::future::poll_fn;
use postgres_native_tls::MakeTlsConnector;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fmt;
use std::fs::File;
use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_postgres::{
    AsyncMessage, Client, Connection, NoTls,
    config::{ChannelBinding, SslMode},
};

#[path = "catalog.rs"]
mod catalog;
#[path = "read_only.rs"]
mod read_only;
pub use catalog::{CatalogLoadRequest, CatalogRelation, CatalogState};

const METADATA_TIMEOUT: Duration = Duration::from_secs(15);
const CERTIFICATE_LIMIT: u64 = 1_048_576;
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TlsMode {
    Disable,
    Prefer,
    Verify,
    VerifyCa,
    Require,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChannelBindingMode {
    Disable,
    Prefer,
    Require,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionEnvironment {
    Development,
    Staging,
    Production,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionConfig {
    #[serde(default)]
    pub read_only: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mcp_access: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<ConnectionEnvironment>,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub user: String,
    pub password: String,
    pub tls: TlsMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel_binding: Option<ChannelBindingMode>,
    #[serde(default)]
    pub search_path: Option<String>,
    #[serde(default)]
    pub ssl_root_cert: Option<String>,
    #[serde(default)]
    pub ssh: Option<SshConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_sources: Option<crate::secret_sources::CredentialSources>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub read_only: bool,
    pub session_id: String,
    pub name: String,
    pub database: String,
    pub user: String,
    pub server_version: String,
    pub host: String,
    pub port: u16,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnInfo {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub primary_key: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub enum_values: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub enum_values_truncated: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableInfo {
    pub schema: String,
    pub name: String,
    pub kind: String,
    pub columns: Vec<ColumnInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unique_keys: Vec<Vec<String>>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unique_keys_truncated: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineInfo {
    pub schema: String,
    pub name: String,
    pub arguments: String,
    pub return_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForeignKeyInfo {
    pub schema: String,
    pub table: String,
    pub columns: Vec<String>,
    pub referenced_schema: String,
    pub referenced_table: String,
    pub referenced_columns: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseTypeInfo {
    pub schema: String,
    pub name: String,
    pub kind: String,
    pub values: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog: Option<CatalogState>,
    pub schemas: Vec<String>,
    pub search_path: Vec<String>,
    pub tables: Vec<TableInfo>,
    pub routines: Vec<RoutineInfo>,
    #[serde(default)]
    pub foreign_keys: Vec<ForeignKeyInfo>,
    #[serde(default)]
    pub types: Vec<DatabaseTypeInfo>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultColumn {
    pub name: String,
    pub data_type_id: u32,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatementResult {
    pub command: String,
    pub columns: Vec<ResultColumn>,
    pub rows: Vec<Vec<Value>>,
    pub row_count: u64,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edit: Option<GridDescriptor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_only_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<GridPage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paging_unavailable_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub export_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub export_unavailable_reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub statements: Vec<StatementResult>,
    pub duration_ms: f64,
    pub notices: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<u32>,
}

impl AppError {
    pub fn message(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: None,
            detail: None,
            hint: None,
            position: None,
        }
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for AppError {}

impl From<tokio_postgres::Error> for AppError {
    fn from(error: tokio_postgres::Error) -> Self {
        if let Some(database) = error.as_db_error() {
            let position = match database.position() {
                Some(tokio_postgres::error::ErrorPosition::Original(position)) => Some(*position),
                _ => None,
            };
            Self {
                message: database.message().to_owned(),
                code: Some(database.code().code().to_owned()),
                detail: database.detail().map(str::to_owned),
                hint: database.hint().map(str::to_owned),
                position,
            }
        } else {
            let mut result = Self::message(error.to_string());
            result.detail = std::error::Error::source(&error).map(ToString::to_string);
            result
        }
    }
}

struct ManagedConnection {
    client: Client,
    driver: JoinHandle<()>,
    notices: Arc<Mutex<Vec<String>>>,
    failure: Arc<Mutex<Option<AppError>>>,
}

impl Drop for ManagedConnection {
    fn drop(&mut self) {
        self.driver.abort();
    }
}

#[derive(Clone)]
struct Connected {
    read_only: bool,
    session_id: String,
    query: Arc<ManagedConnection>,
    control: Arc<ManagedConnection>,
    backend_pid: i32,
    _ssh: Option<Arc<SshSession>>,
}

#[derive(Default)]
struct ServiceState {
    connection: Option<Connected>,
    querying: bool,
    refreshing: bool,
    transitioning: bool,
    canceling: bool,
    retired: bool,
    grid: GridCache,
    result_export: Option<crate::result_export::ExportCancellation>,
}

#[derive(Clone, Copy)]
enum Operation {
    Query,
    Refresh,
    Transition,
    Cancel,
}

struct OperationGuard {
    state: Arc<Mutex<ServiceState>>,
    operation: Operation,
}

struct ResultExportLease {
    operation: Option<OperationGuard>,
    connection: Option<Connected>,
    transaction_open: bool,
}

impl Drop for ResultExportLease {
    fn drop(&mut self) {
        if !self.transaction_open {
            return;
        }
        let Some(operation) = self.operation.take() else {
            return;
        };
        let Some(connection) = self.connection.take() else {
            return;
        };
        tokio::spawn(async move {
            let _ = timeout(
                METADATA_TIMEOUT,
                connection.control.client.query(
                    "SELECT pg_catalog.pg_cancel_backend($1)",
                    &[&connection.backend_pid],
                ),
            )
            .await;
            if !matches!(
                timeout(
                    METADATA_TIMEOUT,
                    connection.query.client.batch_execute("ROLLBACK")
                )
                .await,
                Ok(Ok(()))
            ) && let Ok(mut state) = operation.state.lock()
            {
                state.connection = None;
                state.grid.clear();
            }
            drop(operation);
        });
    }
}

struct CatalogLease {
    operation: Option<OperationGuard>,
    connection: Connected,
    transaction_open: bool,
}

impl CatalogLease {
    async fn finish(&mut self) -> Result<(), AppError> {
        let rollback = timeout(
            METADATA_TIMEOUT,
            self.connection.control.client.batch_execute("ROLLBACK"),
        )
        .await;
        self.transaction_open = false;
        if !matches!(rollback, Ok(Ok(()))) {
            self.connection.control.driver.abort();
            return Err(AppError::message(
                "The catalog connection could not be reset. Your SQL transaction was left untouched; roll it back before reconnecting.",
            ));
        }
        Ok(())
    }
}

impl Drop for CatalogLease {
    fn drop(&mut self) {
        if !self.transaction_open {
            return;
        }
        let Some(operation) = self.operation.take() else {
            return;
        };
        let connection = self.connection.clone();
        tokio::spawn(async move {
            if !matches!(
                timeout(
                    METADATA_TIMEOUT,
                    connection.control.client.batch_execute("ROLLBACK")
                )
                .await,
                Ok(Ok(()))
            ) {
                connection.control.driver.abort();
            }
            drop(operation);
        });
    }
}

pub(crate) struct SessionTransition {
    operation: OperationGuard,
}

impl SessionTransition {
    pub(crate) fn disconnect(&self, retire: bool) -> Result<(), AppError> {
        let mut state = self
            .operation
            .state
            .lock()
            .map_err(|_| AppError::message("The database session is unavailable."))?;
        state.connection = None;
        state.grid.clear();
        state.retired = retire;
        Ok(())
    }
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            match self.operation {
                Operation::Query => {
                    state.querying = false;
                    state.result_export = None;
                }
                Operation::Refresh => state.refreshing = false,
                Operation::Transition => state.transitioning = false,
                Operation::Cancel => state.canceling = false,
            }
        }
    }
}

#[derive(Default)]
pub struct DatabaseService {
    state: Arc<Mutex<ServiceState>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerBackend {
    pub pid: i32,
    pub user: String,
    pub database: String,
    pub application: String,
    pub client: String,
    pub state: String,
    pub wait: String,
    pub state_seconds: i64,
    pub transaction_seconds: Option<i64>,
    pub blocked_by: Vec<i32>,
    pub query: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerActivity {
    pub signalled: Option<bool>,
    pub backends: Vec<ServerBackend>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendSignal {
    pub pid: i32,
    pub terminate: bool,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadOnlyRows {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    pub truncated: bool,
}

pub const READ_ONLY_ROW_LIMIT: usize = 1000;
const READ_ONLY_BYTE_LIMIT: usize = 1024 * 1024;

const SERVER_ACTIVITY_SQL: &str = "SELECT pid, coalesce(usename::text, ''), coalesce(datname::text, ''), coalesce(application_name, ''), coalesce(client_addr::text, ''), coalesce(state, ''), coalesce(wait_event_type || ': ' || wait_event, ''), coalesce(floor(extract(epoch FROM clock_timestamp() - CASE WHEN state = 'active' THEN query_start ELSE state_change END))::bigint, 0), floor(extract(epoch FROM clock_timestamp() - xact_start))::bigint, pg_blocking_pids(pid), left(coalesce(query, ''), 4000) FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid() ORDER BY state = 'idle', query_start NULLS LAST, pid LIMIT 500";

impl DatabaseService {
    pub async fn read_only_rows(
        mut config: ConnectionConfig,
        sql: &str,
        parameters: &[String],
        max_rows: usize,
    ) -> Result<ReadOnlyRows, AppError> {
        let statement = sql.trim().trim_end_matches(';').trim_end();
        if statement.is_empty() || statement.len() > 256 * 1024 || statement.contains('\0') {
            return Err(AppError::message(
                "Provide one SQL query of at most 256 KiB.",
            ));
        }
        let max_rows = max_rows.clamp(1, READ_ONLY_ROW_LIMIT);
        config.read_only = true;
        let service = Self::default();
        service
            .connect_with_context(config, "Read-Only Query")
            .await?;
        let result = async {
            let (_operation, connection) = service.begin(Operation::Refresh)?;
            let connection = connection
                .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
            let client = &connection.control.client;
            timeout(Duration::from_secs(45), async {
                client.batch_execute("BEGIN READ ONLY; SET LOCAL statement_timeout = '30s'; SET LOCAL lock_timeout = '5s'").await?;
                let fetched = async {
                    let parameters: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = parameters
                        .iter()
                        .map(|parameter| parameter as &(dyn tokio_postgres::types::ToSql + Sync))
                        .collect();
                    client
                        .execute(
                            &format!("DECLARE birdsql_read NO SCROLL CURSOR FOR {statement}"),
                            &parameters,
                        )
                        .await?;
                    client
                        .simple_query(&format!("FETCH {} FROM birdsql_read", max_rows + 1))
                        .await
                }
                .await;
                let finished = client.batch_execute("ROLLBACK").await;
                let messages = fetched?;
                finished?;
                let mut rows = ReadOnlyRows::default();
                let mut bytes = 0;
                for message in messages {
                    match message {
                        tokio_postgres::SimpleQueryMessage::RowDescription(columns) => {
                            rows.columns =
                                columns.iter().map(|column| column.name().to_owned()).collect();
                        }
                        tokio_postgres::SimpleQueryMessage::Row(row) => {
                            let values: Vec<_> = (0..row.len())
                                .map(|index| row.get(index).map(str::to_owned))
                                .collect();
                            bytes += values.iter().flatten().map(String::len).sum::<usize>();
                            if rows.rows.len() == max_rows || bytes > READ_ONLY_BYTE_LIMIT {
                                rows.truncated = true;
                                break;
                            }
                            rows.rows.push(values);
                        }
                        _ => {}
                    }
                }
                Ok::<_, AppError>(rows)
            })
            .await
            .map_err(|_| AppError::message("The read-only query timed out."))?
        }
        .await;
        let disconnected = service.disconnect().await;
        let rows = result?;
        disconnected?;
        Ok(rows)
    }

    pub async fn server_activity(
        config: ConnectionConfig,
        signal: Option<BackendSignal>,
    ) -> Result<ServerActivity, AppError> {
        if signal.is_some() && config.read_only {
            return Err(AppError::message(
                "This data source is read only. Use a writable data source to cancel or terminate a backend.",
            ));
        }
        let service = Self::default();
        service
            .connect_with_context(config, "Inspect Server Activity")
            .await?;
        let result = async {
            let (_operation, connection) = service.begin(Operation::Refresh)?;
            let connection = connection
                .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
            let client = &connection.control.client;
            timeout(METADATA_TIMEOUT, async {
                let signalled = match signal {
                    None => None,
                    Some(signal) => Some(
                        client
                            .query_one(
                                if signal.terminate {
                                    "SELECT pg_terminate_backend($1)"
                                } else {
                                    "SELECT pg_cancel_backend($1)"
                                },
                                &[&signal.pid],
                            )
                            .await?
                            .get(0),
                    ),
                };
                let backends = client
                    .query(SERVER_ACTIVITY_SQL, &[])
                    .await?
                    .iter()
                    .map(|row| ServerBackend {
                        pid: row.get(0),
                        user: row.get(1),
                        database: row.get(2),
                        application: row.get(3),
                        client: row.get(4),
                        state: row.get(5),
                        wait: row.get(6),
                        state_seconds: row.get(7),
                        transaction_seconds: row.get(8),
                        blocked_by: row.get(9),
                        query: row.get(10),
                    })
                    .collect();
                Ok::<_, AppError>(ServerActivity {
                    signalled,
                    backends,
                })
            })
            .await
            .map_err(|_| AppError::message("Reading server activity timed out."))?
        }
        .await;
        let disconnected = service.disconnect().await;
        let activity = result?;
        disconnected?;
        Ok(activity)
    }

    pub async fn schema_structure(
        config: ConnectionConfig,
        schema: String,
    ) -> Result<crate::schema_design::SchemaSnapshot, AppError> {
        crate::schema_design::validate_schema(&schema)?;
        let service = Self::default();
        service
            .connect_with_context(config, "Inspect Schema Structure")
            .await?;
        let result = async {
            let (_operation, connection) = service.begin(Operation::Refresh)?;
            let connection = connection.ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
            timeout(METADATA_TIMEOUT, async {
                connection.control.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '12s'; SET LOCAL lock_timeout = '2s'").await?;
                let result = crate::schema_design::snapshot(&connection.control.client, schema).await;
                let finished = connection.control.client.batch_execute("ROLLBACK").await;
                let snapshot = result?;
                finished?;
                Ok::<_, AppError>(snapshot)
            }).await.map_err(|_| AppError::message("Inspecting schema structure timed out."))?
        }.await;
        let disconnected = service.disconnect().await;
        let snapshot = result?;
        disconnected?;
        Ok(snapshot)
    }

    pub async fn object_definition(
        config: ConnectionConfig,
        target: crate::definitions::ObjectDefinitionTarget,
    ) -> Result<crate::definitions::ObjectDefinition, AppError> {
        target.validate()?;
        let service = Self::default();
        service
            .connect_with_context(config, "Load Definition")
            .await?;
        let result = async {
            let (_operation, connection) = service.begin(Operation::Refresh)?;
            let connection = connection.ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
            timeout(METADATA_TIMEOUT, async {
                connection.control.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '12s'").await?;
                let result = crate::definitions::definition(&connection.control.client, target).await;
                let finished = connection.control.client.batch_execute("ROLLBACK").await;
                let definition = result?;
                finished?;
                Ok::<_, AppError>(definition)
            }).await.map_err(|_| AppError::message("Loading definition source timed out."))?
        }.await;
        let disconnected = service.disconnect().await;
        let definition = result?;
        disconnected?;
        Ok(definition)
    }
    pub async fn object_usages(
        config: ConnectionConfig,
        target: crate::definitions::ObjectDefinitionTarget,
    ) -> Result<crate::definitions::ObjectUsages, AppError> {
        target.validate()?;
        let service = Self::default();
        service
            .connect_with_context(config, "Find Catalog Dependencies")
            .await?;
        let result = async {
            let (_operation, connection) = service.begin(Operation::Refresh)?;
            let connection = connection.ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
            timeout(METADATA_TIMEOUT, async {
                connection.control.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '12s'").await?;
                let result = crate::definitions::usages(&connection.control.client, target).await;
                let finished = connection.control.client.batch_execute("ROLLBACK").await;
                let usages = result?;
                finished?;
                Ok::<_, AppError>(usages)
            }).await.map_err(|_| AppError::message("Finding catalog dependencies timed out."))?
        }.await;
        let disconnected = service.disconnect().await;
        let usages = result?;
        disconnected?;
        Ok(usages)
    }
    pub async fn introspect_source(config: ConnectionConfig) -> Result<SchemaInfo, AppError> {
        Self::introspect_catalog(config, CatalogLoadRequest::Full).await
    }

    pub async fn introspect_catalog(
        config: ConnectionConfig,
        request: CatalogLoadRequest,
    ) -> Result<SchemaInfo, AppError> {
        request.validate()?;
        let service = Self::default();
        service.connect_with_context(config, "Introspect").await?;
        let result = service.catalog(request).await;
        let disconnected = service.disconnect().await;
        let schema = result?;
        disconnected?;
        Ok(schema)
    }

    pub async fn introspect_table(
        config: ConnectionConfig,
        schema: String,
        table: String,
    ) -> Result<Option<TableInfo>, AppError> {
        if schema.is_empty()
            || table.is_empty()
            || schema.contains('\0')
            || table.contains('\0')
            || schema.len() > 512
            || table.len() > 512
        {
            return Err(AppError::message(
                "Select a valid table from the database explorer.",
            ));
        }
        let service = Self::default();
        service
            .connect_with_context(config, "Refresh Selected Object")
            .await?;
        let result = service.relation_schema(&schema, &table).await;
        let disconnected = service.disconnect().await;
        let table = result?;
        disconnected?;
        Ok(table)
    }

    pub async fn test_connection(config: ConnectionConfig) -> Result<ConnectionInfo, AppError> {
        let service = Self::default();
        let info = service
            .connect_with_context(config, "Test Connection")
            .await?;
        service.disconnect().await?;
        Ok(info)
    }

    fn lock(&self) -> Result<MutexGuard<'_, ServiceState>, AppError> {
        self.state
            .lock()
            .map_err(|_| AppError::message("The database session is unavailable."))
    }

    fn idle(state: &ServiceState) -> Result<(), AppError> {
        if state.retired {
            return Err(AppError::message("This console session has been closed."));
        }
        if state.querying || state.canceling {
            return Err(AppError::message(
                "Wait for the running query to finish or cancel it first.",
            ));
        }
        if state.refreshing {
            return Err(AppError::message("Wait for schema refresh to finish."));
        }
        if state.transitioning {
            return Err(AppError::message(
                "A connection change is already in progress.",
            ));
        }
        Ok(())
    }

    fn connected(state: &ServiceState) -> Result<Connected, AppError> {
        if state.transitioning {
            return Err(AppError::message("A connection change is in progress."));
        }
        let connection = state
            .connection
            .clone()
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        for driver in [&connection.query, &connection.control] {
            if let Ok(failure) = driver.failure.lock()
                && let Some(error) = failure.as_ref()
            {
                return Err(error.clone());
            }
            if driver.client.is_closed() {
                return Err(AppError::message(
                    "The PostgreSQL connection closed. Reconnect to continue.",
                ));
            }
        }
        Ok(connection)
    }

    fn begin(&self, operation: Operation) -> Result<(OperationGuard, Option<Connected>), AppError> {
        let mut state = self.lock()?;
        Self::idle(&state)?;
        if matches!(operation, Operation::Transition) {
            clear_dead_connection(&mut state);
        }
        let connection = match operation {
            Operation::Transition => state.connection.clone(),
            _ => Some(Self::connected(&state)?),
        };
        match operation {
            Operation::Query => state.querying = true,
            Operation::Refresh => state.refreshing = true,
            Operation::Transition => state.transitioning = true,
            Operation::Cancel => state.canceling = true,
        }
        Ok((
            OperationGuard {
                state: self.state.clone(),
                operation,
            },
            connection,
        ))
    }

    pub async fn connect(&self, config: ConnectionConfig) -> Result<ConnectionInfo, AppError> {
        self.connect_with_context(config, "Connect").await
    }

    async fn connect_with_context(
        &self,
        config: ConnectionConfig,
        context: &str,
    ) -> Result<ConnectionInfo, AppError> {
        validate_config(&config)?;
        let _operation = self.prepare_transition().await?;
        let config = crate::secret_sources::resolve(config).await?;
        let ssh = if let Some(ssh) = config.ssh.as_ref().filter(|ssh| ssh.enabled) {
            Some(SshSession::connect(ssh).await?)
        } else {
            None
        };
        let query = open_connection(&config, ssh.as_ref())
            .await
            .map_err(|error| connection_error(error, context, "SQL session"))?;
        let control = open_connection(&config, ssh.as_ref())
            .await
            .map_err(|error| connection_error(error, context, "Control session"))?;
        let rows = timeout(METADATA_TIMEOUT, query.client.query(
            "SELECT pg_backend_pid(), current_setting('server_version'), current_database(), current_user", &[],
        )).await.map_err(|_| AppError::message("Reading PostgreSQL connection details timed out."))??;
        let row = rows
            .first()
            .ok_or_else(|| AppError::message("PostgreSQL returned no connection details."))?;
        let info = ConnectionInfo {
            read_only: config.read_only,
            session_id: NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed).to_string(),
            name: if config.name.trim().is_empty() {
                config.database.trim().to_owned()
            } else {
                config.name.trim().to_owned()
            },
            host: config.host.trim().to_owned(),
            port: config.port,
            server_version: row.get(1),
            database: row.get(2),
            user: row.get(3),
        };
        if config.read_only {
            for connection in [&query, &control] {
                timeout(
                    METADATA_TIMEOUT,
                    connection
                        .client
                        .batch_execute("SET default_transaction_read_only = on"),
                )
                .await
                .map_err(|_| AppError::message("Enabling read-only protection timed out."))??;
            }
        }
        if let Some(search_path) = &config.search_path {
            for connection in [&query, &control] {
                timeout(
                    METADATA_TIMEOUT,
                    connection.client.query(
                        "SELECT set_config('search_path', $1, false)",
                        &[search_path],
                    ),
                )
                .await
                .map_err(|_| {
                    AppError::message("Setting the connection search path timed out.")
                })??;
            }
        }
        let mut state = self.lock()?;
        state.grid.clear();
        state.connection = Some(Connected {
            read_only: config.read_only,
            session_id: info.session_id.clone(),
            query,
            control,
            backend_pid: row.get(0),
            _ssh: ssh,
        });
        Ok(info)
    }

    pub async fn run_database_tool<T>(
        &self,
        action: impl std::future::Future<Output = Result<T, AppError>>,
    ) -> Result<T, AppError> {
        let _operation = self.prepare_transition().await?;
        action.await
    }

    pub async fn disconnect(&self) -> Result<(), AppError> {
        self.prepare_transition().await?.disconnect(false)
    }

    pub(crate) async fn prepare_transition(&self) -> Result<SessionTransition, AppError> {
        let (operation, connection) = self.begin(Operation::Transition)?;
        ensure_grid_finished(&self.lock()?.grid)?;
        if let Some(connection) = connection
            && grid::transaction_state(&connection.control.client, connection.backend_pid).await?
                != "idle"
        {
            return Err(AppError::message(
                "Commit or roll back the active transaction before closing this session, changing its connection, changing projects, or restoring a database.",
            ));
        }
        Ok(SessionTransition { operation })
    }

    pub async fn disconnect_after<T>(
        &self,
        mutate: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let operation = self
            .prepare_transition()
            .await
            .map_err(|error| error.message)?;
        let result = mutate()?;
        operation.disconnect(false).map_err(|error| error.message)?;
        Ok(result)
    }

    pub async fn schema(&self) -> Result<SchemaInfo, AppError> {
        self.catalog(CatalogLoadRequest::Full).await
    }

    pub async fn catalog(&self, request: CatalogLoadRequest) -> Result<SchemaInfo, AppError> {
        request.validate()?;
        let (operation, connection) = self.begin(Operation::Refresh)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        let mut lease = CatalogLease {
            operation: Some(operation),
            connection: connection.clone(),
            transaction_open: true,
        };
        let result = timeout(METADATA_TIMEOUT, async {
            connection.control.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '12s'; SET LOCAL lock_timeout = '2s'").await?;
            catalog::load(&connection, request).await
        }).await.map_err(|_| AppError::message("Schema refresh timed out."));
        lease.finish().await?;
        result?
    }

    pub fn check_session(&self, session_id: &str) -> Result<(), AppError> {
        let state = self.lock()?;
        if Self::connected(&state)?.session_id != session_id {
            return Err(AppError::message(
                "The database connection changed. Reopen the query assistant.",
            ));
        }
        Ok(())
    }

    pub async fn validate_query(
        &self,
        session_id: &str,
        search_path: &[String],
        sql: &str,
    ) -> Result<(), AppError> {
        if sql.trim().is_empty()
            || sql.len() > 32000
            || sql.contains('\0')
            || search_path.len() > 128
            || search_path
                .iter()
                .any(|name| name.len() > 1024 || name.contains('\0'))
        {
            return Err(AppError::message(
                "Choose a smaller query and a valid schema context.",
            ));
        }
        let (_operation, connection) = self.begin(Operation::Refresh)?;
        let connection = connection.ok_or_else(|| {
            AppError::message("Connect to the selected data source to check generated SQL.")
        })?;
        if connection.session_id != session_id {
            return Err(AppError::message(
                "The database connection changed. Reopen the query assistant.",
            ));
        }
        let client = &connection.control.client;
        let path = search_path
            .iter()
            .map(|name| grid::quote(name))
            .collect::<Vec<_>>()
            .join(", ");
        let prepare_prefix = "PREPARE birdsql_assistant_check AS ";
        let result = timeout(METADATA_TIMEOUT, async {
            client.batch_execute("BEGIN READ ONLY; SET LOCAL statement_timeout = '3s'; SET LOCAL lock_timeout = '2s'").await?;
            client.query_one("SELECT pg_catalog.set_config('search_path', $1, true)", &[&path]).await?;
            client.execute(&format!("{prepare_prefix}{sql}"), &[]).await.map_err(|error| {
                let mut error = AppError::from(error);
                error.position = error.position
                    .and_then(|position| position.checked_sub(prepare_prefix.chars().count() as u32))
                    .filter(|position| *position > 0 && *position as usize <= sql.chars().count() + 1);
                error
            })?;
            Ok::<_, AppError>(())
        }).await.map_err(|_| AppError::message("Checking generated SQL timed out. Try again."));
        let rollback = timeout(METADATA_TIMEOUT, client.batch_execute("ROLLBACK"))
            .await
            .map_err(|_| AppError::message("Finishing SQL validation timed out."))?;
        rollback?;
        let cleanup = timeout(
            METADATA_TIMEOUT,
            client.batch_execute("DEALLOCATE birdsql_assistant_check"),
        )
        .await
        .map_err(|_| AppError::message("Cleaning up SQL validation timed out."))?;
        if let Err(error) = cleanup
            && error.code() != Some(&tokio_postgres::error::SqlState::INVALID_SQL_STATEMENT_NAME)
        {
            return Err(error.into());
        }
        result??;
        Ok(())
    }

    async fn relation_schema(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Option<TableInfo>, AppError> {
        let (_operation, connection) = self.begin(Operation::Refresh)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        let tables = timeout(
            METADATA_TIMEOUT,
            introspect_relations(&connection, Some((schema, table))),
        )
        .await
        .map_err(|_| AppError::message("Selected object refresh timed out."))??;
        Ok(tables.into_iter().next())
    }

    pub async fn set_search_path(
        &self,
        search_path: Option<String>,
    ) -> Result<Vec<String>, AppError> {
        if search_path
            .as_ref()
            .is_some_and(|path| path.len() > 8192 || path.contains('\0'))
        {
            return Err(AppError::message("Select a valid PostgreSQL search path."));
        }
        let (_operation, connection) = self.begin(Operation::Query)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        ensure_grid_finished(&self.lock()?.grid)?;
        if grid::transaction_state(&connection.control.client, connection.backend_pid).await?
            != "idle"
        {
            return Err(AppError::message(
                "Commit or roll back the active transaction before changing the console schema.",
            ));
        }
        timeout(METADATA_TIMEOUT, connection.query.client.query_one(
            "SELECT set_config('search_path', COALESCE($1, reset_val), false) FROM pg_settings WHERE name = 'search_path'",
            &[&search_path],
        )).await.map_err(|_| AppError::message("Changing the console schema timed out."))??;
        let row = connection
            .query
            .client
            .query_one("SELECT current_schemas(false)::text[]", &[])
            .await?;
        Ok(row.get(0))
    }

    pub async fn execute(&self, mut sql: String) -> Result<QueryResult, AppError> {
        if sql.trim().is_empty() {
            return Err(AppError::message("Enter SQL to run."));
        }
        if sql.len() > 2_000_000 {
            return Err(AppError::message("SQL must be smaller than 2 MB."));
        }
        let (_operation, connection) = self.begin(Operation::Query)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        let read_mode = if connection.read_only {
            Some(read_only::validate(&sql)?)
        } else {
            None
        };
        if read_mode == Some(read_only::SqlMode::Begin) {
            sql = "BEGIN READ ONLY".into();
        }
        if let Ok(mut notices) = connection.query.notices.lock() {
            notices.clear();
        }
        if grid::pageable_select(&sql)
            && grid::transaction_state(&connection.control.client, connection.backend_pid).await?
                == "idle"
        {
            if let Err(error) = connection.query.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '60s'").await {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            return Err(error.into());
        }
            let page = timeout(
                Duration::from_secs(65),
                grid::initial_page(&connection.query.client, &sql),
            )
            .await
            .map_err(|_| AppError::message("Loading the result page timed out."));
            match page {
                Ok(Ok(Some((mut result, snapshot)))) => {
                    let capacity = self.lock()?.grid.check_insert(&snapshot);
                    if let Err(error) = capacity {
                        let _ = connection.query.client.batch_execute("ROLLBACK").await;
                        return Err(error);
                    }
                    if let Err(error) = connection.query.client.batch_execute("COMMIT").await {
                        let _ = connection.query.client.batch_execute("ROLLBACK").await;
                        return Err(error.into());
                    }
                    self.lock()?.grid.insert(snapshot);
                    result.notices = connection
                        .query
                        .notices
                        .lock()
                        .map(|notices| notices.clone())
                        .unwrap_or_default();
                    return Ok(if connection.read_only {
                        read_only::result(result)
                    } else {
                        result
                    });
                }
                Ok(Ok(None)) => {
                    connection.query.client.batch_execute("ROLLBACK").await?;
                }
                Ok(Err(error)) | Err(error) => {
                    let _ = connection.query.client.batch_execute("ROLLBACK").await;
                    return Err(error);
                }
            }
        }
        let protect = (grid::editable_select(&sql) || read_mode == Some(read_only::SqlMode::Query))
            && grid::transaction_state(&connection.control.client, connection.backend_pid).await?
                == "idle";
        if protect {
            connection
                .query
                .client
                .batch_execute(if connection.read_only {
                    "BEGIN READ ONLY"
                } else {
                    "BEGIN"
                })
                .await?;
        }
        let queried = grid::read_result(&connection.query.client, &sql).await;
        let mut result = match queried {
            Ok(result) => result,
            Err(error) => {
                if protect {
                    let _ = connection.query.client.batch_execute("ROLLBACK").await;
                }
                self.reconcile_idle(&connection).await;
                return Err(error);
            }
        };
        if grid::transaction_boundary(&sql) {
            self.lock()?.grid.clear_edits();
        }
        if result.statements.len() == 1 && !result.statements[0].columns.is_empty() {
            self.inspect_grid(&connection, &sql, &mut result.statements[0])
                .await;
        } else {
            for statement in &mut result.statements {
                if !statement.columns.is_empty() {
                    statement.read_only_reason.get_or_insert_with(|| {
                        "Run a single-table SELECT separately, or open a table, to edit its rows."
                            .into()
                    });
                }
            }
        }
        if protect && let Err(error) = connection.query.client.batch_execute("COMMIT").await {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            self.lock()?.grid.clear();
            return Err(error.into());
        }
        self.reconcile_idle(&connection).await;
        for statement in &mut result.statements {
            if !statement.columns.is_empty() && statement.page.is_none() {
                statement.paging_unavailable_reason = Some("Server paging and sorting require one direct single-table SELECT containing the complete primary key, without functions, joins, complex ordering, or data-changing statements. End any active transaction, then execute that SELECT separately or open the table.".into());
            }
        }
        if result.statements.len() == 1
            && !result.statements[0].columns.is_empty()
            && let Some(sql) = crate::result_export::read_query(&sql)
        {
            let path = timeout(
                METADATA_TIMEOUT,
                connection
                    .query
                    .client
                    .query_one("SELECT pg_catalog.current_setting('search_path')", &[]),
            )
            .await;
            if let Ok(Ok(path)) = path {
                let query = crate::result_export::ExportQuery {
                    source_sql: Some(sql),
                    sql: String::new(),
                    search_path: path.get(0),
                    columns: result.statements[0]
                        .columns
                        .iter()
                        .map(|column| column.name.clone())
                        .collect(),
                    parameters: Vec::new(),
                };
                result.statements[0].export_token = self.lock()?.grid.remember_export(query).ok();
            }
        }
        for statement in &mut result.statements {
            if !statement.columns.is_empty() && statement.export_token.is_none() {
                statement.export_unavailable_reason = Some("Export all requires one read-only SELECT, VALUES or CTE executed separately. Mutating statements are never replayed for export.".into());
            }
        }
        result.notices = connection
            .query
            .notices
            .lock()
            .map(|notices| notices.clone())
            .unwrap_or_default();
        Ok(if connection.read_only {
            read_only::result(result)
        } else {
            result
        })
    }

    async fn reconcile_idle(&self, connection: &Connected) {
        if grid::transaction_state(&connection.control.client, connection.backend_pid)
            .await
            .is_ok_and(|state| state == "idle")
            && let Ok(mut state) = self.lock()
            && state.grid.pending
        {
            state.grid.clear_edits();
        }
    }

    async fn inspect_grid(&self, connection: &Connected, sql: &str, result: &mut StatementResult) {
        let state =
            match grid::transaction_state(&connection.control.client, connection.backend_pid).await
            {
                Ok(state) => state,
                Err(_) => return,
            };
        if state == "failed" {
            return;
        }
        let protected = state == "transaction";
        if protected
            && connection
                .query
                .client
                .batch_execute("SAVEPOINT birdsql_inspect")
                .await
                .is_err()
        {
            return;
        }
        let inspected = grid::inspect(&connection.query.client, sql, result).await;
        if protected {
            if inspected.is_err() {
                let _ = connection
                    .query
                    .client
                    .batch_execute("ROLLBACK TO SAVEPOINT birdsql_inspect")
                    .await;
            }
            if connection
                .query
                .client
                .batch_execute("RELEASE SAVEPOINT birdsql_inspect")
                .await
                .is_err()
            {
                return;
            }
        }
        match inspected {
            Ok(Some(snapshot)) => {
                if let Ok(mut state) = self.lock() {
                    if let Err(error) = state.grid.check_insert(&snapshot) {
                        result.edit = None;
                        result.read_only_reason = Some(error.message);
                    } else {
                        state.grid.insert(snapshot);
                    }
                }
            }
            Ok(None) => {}
            Err(_) => {
                result.edit = None;
                result.read_only_reason = Some("Table editing metadata is unavailable. Refresh the result or open the table again.".into());
            }
        }
    }

    pub async fn open_table(&self, schema: String, table: String) -> Result<QueryResult, AppError> {
        if schema.is_empty()
            || table.is_empty()
            || schema.contains('\0')
            || table.contains('\0')
            || schema.len() > 1024
            || table.len() > 1024
        {
            return Err(AppError::message(
                "Select a valid table from the database explorer.",
            ));
        }
        self.execute(format!(
            "SELECT * FROM {}.{}",
            grid::quote(&schema),
            grid::quote(&table)
        ))
        .await
    }

    pub async fn grid_page(
        &self,
        token: String,
        offset: u64,
        limit: u32,
        sort: Vec<GridSort>,
    ) -> Result<QueryResult, AppError> {
        self.grid_page_filtered(token, offset, limit, sort, None)
            .await
    }

    pub async fn grid_page_filtered(
        &self,
        token: String,
        offset: u64,
        limit: u32,
        sort: Vec<GridSort>,
        filters: Option<Vec<GridFilter>>,
    ) -> Result<QueryResult, AppError> {
        let (_operation, connection) = self.begin(Operation::Query)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        let snapshot = self.lock()?.grid.page(&token)?;
        ensure_grid_finished(&self.lock()?.grid)?;
        if grid::transaction_state(&connection.control.client, connection.backend_pid).await?
            != "idle"
        {
            return Err(AppError::message(
                "Commit or roll back the active transaction before sorting or paging this result.",
            ));
        }
        let page = grid::requested_page(&snapshot, offset, limit, sort, filters)?;
        if let Err(error) = connection.query.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '60s'").await {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            return Err(error.into());
        }
        let loaded = timeout(
            Duration::from_secs(65),
            grid::read_page(&connection.query.client, &snapshot, page),
        )
        .await
        .map_err(|_| AppError::message("Loading the result page timed out."));
        let (result, refreshed) = match loaded {
            Ok(Ok(result)) => result,
            Ok(Err(error)) | Err(error) => {
                let _ = connection.query.client.batch_execute("ROLLBACK").await;
                return Err(error);
            }
        };
        let capacity = self.lock()?.grid.check_insert(&refreshed);
        if let Err(error) = capacity {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            return Err(error);
        }
        if let Err(error) = connection.query.client.batch_execute("COMMIT").await {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            return Err(error.into());
        }
        let mut state = self.lock()?;
        state.grid.remove_edit_for_page(&token);
        state.grid.insert(refreshed);
        Ok(if connection.read_only {
            read_only::result(result)
        } else {
            result
        })
    }

    pub fn manage_grid_results(
        &self,
        retain: Vec<String>,
        release: Vec<String>,
    ) -> Result<(), AppError> {
        let mut state = self.lock()?;
        Self::idle(&state)?;
        state.grid.manage(retain, release)
    }

    pub fn describe_grid_result(&self, result_id: String) -> Result<GridRestoreSpec, AppError> {
        let state = self.lock()?;
        Self::idle(&state)?;
        grid::restoration_spec(&state.grid.result(&result_id)?)
    }

    pub async fn restore_grid_result(
        &self,
        spec: GridRestoreSpec,
    ) -> Result<QueryResult, AppError> {
        spec.validate()?;
        let (_operation, connection) = self.begin(Operation::Query)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        ensure_grid_finished(&self.lock()?.grid)?;
        if grid::transaction_state(&connection.control.client, connection.backend_pid).await?
            != "idle"
        {
            return Err(AppError::message(
                "Commit or roll back the active transaction before restoring a result.",
            ));
        }
        if let Err(error) = connection.query.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '60s'").await {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            return Err(error.into());
        }
        let loaded = timeout(
            Duration::from_secs(65),
            grid::restore_page(&connection.query.client, &spec),
        )
        .await
        .map_err(|_| AppError::message("Restoring the result timed out."));
        let (result, snapshot) = match loaded {
            Ok(Ok(value)) => value,
            Ok(Err(error)) | Err(error) => {
                let _ = connection.query.client.batch_execute("ROLLBACK").await;
                return Err(error);
            }
        };
        let capacity = self.lock()?.grid.check_insert(&snapshot);
        if let Err(error) = capacity {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            return Err(error);
        }
        if let Err(error) = connection.query.client.batch_execute("COMMIT").await {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            return Err(error.into());
        }
        self.lock()?.grid.insert(snapshot);
        Ok(if connection.read_only {
            read_only::result(result)
        } else {
            result
        })
    }

    pub async fn refresh_grid_result(&self, result_id: String) -> Result<QueryResult, AppError> {
        let (_operation, connection) = self.begin(Operation::Query)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        let snapshot = self.lock()?.grid.result(&result_id)?;
        ensure_grid_finished(&self.lock()?.grid)?;
        if grid::transaction_state(&connection.control.client, connection.backend_pid).await?
            != "idle"
        {
            return Err(AppError::message(
                "Commit or roll back the active transaction before refreshing this result.",
            ));
        }
        if let Err(error) = connection.query.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '60s'").await {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            return Err(error.into());
        }
        let loaded = timeout(
            Duration::from_secs(65),
            grid::reload(&connection.query.client, &snapshot),
        )
        .await
        .map_err(|_| AppError::message("Refreshing the result timed out."));
        let (result, refreshed) = match loaded {
            Ok(Ok(value)) => value,
            Ok(Err(error)) | Err(error) => {
                let _ = connection.query.client.batch_execute("ROLLBACK").await;
                return Err(error);
            }
        };
        let capacity = self.lock()?.grid.check_insert(&refreshed);
        if let Err(error) = capacity {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            return Err(error);
        }
        if let Err(error) = connection.query.client.batch_execute("COMMIT").await {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            return Err(error.into());
        }
        self.lock()?.grid.insert(refreshed);
        Ok(if connection.read_only {
            read_only::result(result)
        } else {
            result
        })
    }

    pub async fn transaction_status(&self) -> Result<TransactionStatus, AppError> {
        self.session_transaction_status()
            .await?
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))
    }

    pub async fn session_transaction_status(&self) -> Result<Option<TransactionStatus>, AppError> {
        {
            let mut service = self.lock()?;
            Self::idle(&service)?;
            if clear_dead_connection(&mut service) {
                return Ok(Some(TransactionStatus {
                    state: "idle".into(),
                    grid_pending: false,
                    connection_lost: true,
                }));
            }
            if service.connection.is_none() {
                return Ok(None);
            }
        }
        let (_operation, connection) = self.begin(Operation::Query)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        let state =
            grid::transaction_state(&connection.control.client, connection.backend_pid).await?;
        let mut service = self.lock()?;
        if state == "idle" && service.grid.pending {
            service.grid.clear_edits();
        }
        Ok(Some(TransactionStatus {
            state,
            grid_pending: service.grid.pending,
            connection_lost: false,
        }))
    }

    pub async fn submit_grid(
        &self,
        token: String,
        changes: Vec<GridChange>,
    ) -> Result<QueryResult, AppError> {
        let (_operation, connection) = self.begin(Operation::Query)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        if connection.read_only {
            return Err(read_only::denied());
        }
        let snapshot = self.lock()?.grid.get(&token)?;
        grid::validate_changes(&snapshot, &changes)?;
        let state =
            grid::transaction_state(&connection.control.client, connection.backend_pid).await?;
        if state == "failed" {
            return Err(AppError::message(
                "The transaction has failed. Roll it back before submitting grid changes.",
            ));
        }
        let started = state == "idle";
        if started {
            connection.query.client.batch_execute("BEGIN").await?;
        }
        if let Err(error) = connection
            .query
            .client
            .batch_execute("SAVEPOINT birdsql_grid_submit")
            .await
        {
            if started {
                let _ = connection.query.client.batch_execute("ROLLBACK").await;
            }
            return Err(error.into());
        }
        let applied = grid::apply_changes(&connection.query.client, &snapshot, &changes).await;
        match applied {
            Ok((mut result, refreshed)) => {
                let capacity = self.lock()?.grid.check_insert(&refreshed);
                if let Err(error) = capacity {
                    let _ = connection.query.client.batch_execute("ROLLBACK TO SAVEPOINT birdsql_grid_submit; RELEASE SAVEPOINT birdsql_grid_submit").await;
                    if started {
                        let _ = connection.query.client.batch_execute("ROLLBACK").await;
                    }
                    return Err(error);
                }
                if let Err(error) = connection
                    .query
                    .client
                    .batch_execute("RELEASE SAVEPOINT birdsql_grid_submit")
                    .await
                {
                    let _ = connection
                        .query
                        .client
                        .batch_execute("ROLLBACK TO SAVEPOINT birdsql_grid_submit")
                        .await;
                    if started {
                        let _ = connection.query.client.batch_execute("ROLLBACK").await;
                    }
                    return Err(error.into());
                }
                let mut state = self.lock()?;
                state.grid.remove(&token);
                state.grid.insert(refreshed);
                state.grid.pending = true;
                result.notices = connection
                    .query
                    .notices
                    .lock()
                    .map(|notices| notices.clone())
                    .unwrap_or_default();
                Ok(result)
            }
            Err(error) => {
                let rolled_back = connection.query.client.batch_execute("ROLLBACK TO SAVEPOINT birdsql_grid_submit; RELEASE SAVEPOINT birdsql_grid_submit").await;
                if started {
                    let _ = connection.query.client.batch_execute("ROLLBACK").await;
                }
                if rolled_back.is_err() {
                    return Err(AppError::message(
                        "The grid submission failed and PostgreSQL could not restore its savepoint. Roll back the transaction before continuing.",
                    ));
                }
                Err(error)
            }
        }
    }

    pub async fn finish_transaction(&self, commit: bool) -> Result<TransactionStatus, AppError> {
        let (connection, _operation) = {
            let mut state = self.lock()?;
            Self::idle(&state)?;
            if clear_dead_connection(&mut state) {
                return Ok(TransactionStatus {
                    state: "idle".into(),
                    grid_pending: false,
                    connection_lost: true,
                });
            }
            let connection = state
                .connection
                .clone()
                .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
            state.querying = true;
            (
                connection,
                OperationGuard {
                    state: self.state.clone(),
                    operation: Operation::Query,
                },
            )
        };
        if commit {
            let before =
                grid::transaction_state(&connection.control.client, connection.backend_pid).await?;
            if before == "failed" {
                return Err(AppError::message(
                    "The transaction has failed and cannot be committed. Roll it back instead.",
                ));
            }
        }
        if let Err(error) = connection
            .query
            .client
            .batch_execute(if commit { "COMMIT" } else { "ROLLBACK" })
            .await
        {
            self.reconcile_idle(&connection).await;
            return Err(error.into());
        }
        let connection_lost = connection.control.client.is_closed()
            || connection
                .control
                .failure
                .lock()
                .is_ok_and(|failure| failure.is_some());
        let mut state = self.lock()?;
        state.grid.clear_edits();
        if connection_lost {
            state.connection = None;
            state.grid.clear();
        }
        Ok(TransactionStatus {
            state: "idle".into(),
            grid_pending: false,
            connection_lost,
        })
    }

    pub fn cancel_result_export(&self, export_id: &str) -> Result<bool, AppError> {
        let state = self.lock()?;
        if let Some(export) = state
            .result_export
            .as_ref()
            .filter(|export| export.id == export_id)
        {
            export.cancel();
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub async fn export_result(
        &self,
        request: crate::result_export::ResultExportRequest,
        path: &std::path::Path,
        progress: impl Fn(crate::result_export::ResultExportProgress) + Send + Sync,
    ) -> Result<crate::result_export::ResultExportResult, AppError> {
        use crate::result_export::{ExportCancellation, ExportFile, ExportScope};
        request.validate()?;
        let cancellation = ExportCancellation::new(request.export_id.clone());
        let (operation, connection, snapshot, recipe) = {
            let mut state = self.lock()?;
            Self::idle(&state)?;
            let mut connection = None;
            let mut snapshot = None;
            let mut recipe = None;
            if request.scope == ExportScope::All {
                connection = Some(Self::connected(&state)?);
                ensure_grid_finished(&state.grid)?;
                let token = request.token.as_deref().ok_or_else(|| {
                    AppError::message("The original export result is unavailable.")
                })?;
                if let Ok(page) = state.grid.page(token) {
                    snapshot = Some(page);
                } else {
                    recipe = Some(state.grid.export_query(token)?);
                }
            }
            state.querying = true;
            state.result_export = Some(cancellation.clone());
            (
                OperationGuard {
                    state: self.state.clone(),
                    operation: Operation::Query,
                },
                connection,
                snapshot,
                recipe,
            )
        };
        let mut lease = ResultExportLease {
            operation: Some(operation),
            connection: connection.clone(),
            transaction_open: false,
        };
        let output = if let Some(connection) = connection {
            if grid::transaction_state(&connection.control.client, connection.backend_pid).await?
                != "idle"
            {
                return Err(AppError::message(
                    "Commit or roll back the active transaction before exporting all matching rows. Selected and loaded rows can still be exported.",
                ));
            }
            lease.transaction_open = true;
            connection.query.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '30s'; SET LOCAL lock_timeout = '5s'").await?;
            let operation = async {
                let query = if let Some(snapshot) = snapshot {
                    grid::export_query(&connection.query.client, &snapshot).await?
                } else {
                    recipe.ok_or_else(|| {
                        AppError::message("The original export query is unavailable.")
                    })?
                };
                let mut output = ExportFile::create(path, &request, &query.columns).await?;
                crate::result_export::stream_query(
                    &connection.query.client,
                    &query,
                    &mut output,
                    &cancellation,
                    &progress,
                )
                .await?;
                Ok::<_, AppError>(output)
            };
            let result = tokio::select! {
                result = timeout(Duration::from_secs(30 * 60), operation) => result.map_err(|_| AppError::message("The result export exceeded 30 minutes. The destination was not changed.")).and_then(|result| result),
                () = cancellation.cancelled() => Err(AppError::message("Result export canceled. The destination was not changed.")),
            };
            if result.is_err() {
                let _ = timeout(
                    METADATA_TIMEOUT,
                    connection.control.client.query(
                        "SELECT pg_catalog.pg_cancel_backend($1)",
                        &[&connection.backend_pid],
                    ),
                )
                .await;
            }
            let rolled_back = timeout(
                METADATA_TIMEOUT,
                connection.query.client.batch_execute("ROLLBACK"),
            )
            .await;
            lease.transaction_open = false;
            match rolled_back {
                Ok(Ok(())) => result?,
                _ => {
                    if let Ok(mut state) = self.lock() {
                        state.connection = None;
                        state.grid.clear();
                    }
                    return Err(AppError::message(
                        "The export session could not be reset. Reconnect before continuing. The destination was not changed.",
                    ));
                }
            }
        } else {
            let mut output = ExportFile::create(
                path,
                &request,
                request.columns.as_deref().unwrap_or_default(),
            )
            .await?;
            for row in request.rows.as_deref().unwrap_or_default() {
                output.row(row, &cancellation, &progress).await?;
            }
            output
        };
        output.finish(&cancellation, &progress).await
    }

    pub async fn cancel(&self) -> Result<bool, AppError> {
        if let Some(export) = self.lock()?.result_export.as_ref() {
            export.cancel();
            return Ok(true);
        }
        let (connection, _operation) = {
            let mut state = self.lock()?;
            let connection = Self::connected(&state)?;
            if !state.querying || state.canceling {
                return Ok(false);
            }
            state.canceling = true;
            (
                connection,
                OperationGuard {
                    state: self.state.clone(),
                    operation: Operation::Cancel,
                },
            )
        };
        let rows = timeout(
            METADATA_TIMEOUT,
            connection
                .control
                .client
                .query("SELECT pg_cancel_backend($1)", &[&connection.backend_pid]),
        )
        .await
        .map_err(|_| AppError::message("Canceling the query timed out."))??;
        Ok(rows.first().map(|row| row.get(0)).unwrap_or(false))
    }
}

fn clear_dead_connection(state: &mut ServiceState) -> bool {
    let dead = state.connection.as_ref().is_some_and(|connection| {
        connection.query.client.is_closed()
            || connection
                .query
                .failure
                .lock()
                .is_ok_and(|failure| failure.is_some())
    });
    if dead {
        state.grid.clear();
        state.connection = None;
    }
    dead
}

fn ensure_grid_finished(grid: &GridCache) -> Result<(), AppError> {
    if grid.pending {
        Err(AppError::message(
            "Commit or roll back submitted grid changes before disconnecting or changing projects.",
        ))
    } else {
        Ok(())
    }
}

fn connection_error(mut error: AppError, context: &str, stage: &str) -> AppError {
    let diagnostic = format!("Connection stage: {context} / {stage}.");
    error.detail = Some(match error.detail {
        Some(detail) if !detail.is_empty() => format!("{detail}\n{diagnostic}"),
        _ => diagnostic,
    });
    error
}

pub(crate) fn validate_config(config: &ConnectionConfig) -> Result<(), AppError> {
    for (key, value) in [
        ("host", &config.host),
        ("database", &config.database),
        ("user", &config.user),
    ] {
        if value.trim().is_empty() || value.contains('\0') {
            return Err(AppError::message(format!("Enter a valid {key}.")));
        }
    }
    if config.port == 0 {
        return Err(AppError::message(
            "Port must be an integer between 1 and 65535.",
        ));
    }
    let host = config.host.trim().to_ascii_lowercase();
    if (host.ends_with(".supabase.co") || host.ends_with(".pooler.supabase.com"))
        && config.port == 6543
    {
        return Err(AppError::message(
            "Use the Supabase Direct connection or Session pooler URI on port 5432. Transaction pooling does not preserve BirdSQL's database session.",
        ));
    }
    if host.ends_with(".neon.tech")
        && host
            .split('.')
            .next()
            .is_some_and(|name| name.ends_with("-pooler"))
    {
        return Err(AppError::message(
            "In Neon → Connect, turn Connection pooling off and copy the direct connection string. BirdSQL needs a persistent database session.",
        ));
    }
    if host.ends_with(".railway.internal") && !config.ssh.as_ref().is_some_and(|ssh| ssh.enabled) {
        return Err(AppError::message(
            "Use Railway's DATABASE_PUBLIC_URL to connect from this Mac. The private address is only reachable inside Railway.",
        ));
    }
    Ok(())
}

async fn open_connection(
    config: &ConnectionConfig,
    ssh: Option<&Arc<SshSession>>,
) -> Result<Arc<ManagedConnection>, AppError> {
    let mut options = tokio_postgres::Config::new();
    options
        .host(config.host.trim())
        .port(config.port)
        .dbname(config.database.trim())
        .user(config.user.trim())
        .password(&config.password)
        .application_name("BirdSQL")
        .connect_timeout(Duration::from_secs(10));
    options.ssl_mode(match config.tls {
        TlsMode::Disable => SslMode::Disable,
        TlsMode::Prefer => SslMode::Prefer,
        _ => SslMode::Require,
    });
    options.channel_binding(match config.channel_binding {
        Some(ChannelBindingMode::Disable) => ChannelBinding::Disable,
        Some(ChannelBindingMode::Require) => ChannelBinding::Require,
        _ => ChannelBinding::Prefer,
    });
    if let Some(ssh) = ssh {
        let stream = ssh.channel(config.host.trim(), config.port).await?;
        if matches!(config.tls, TlsMode::Disable) {
            let (client, connection) =
                timeout(Duration::from_secs(10), options.connect_raw(stream, NoTls))
                    .await
                    .map_err(|_| {
                        AppError::message("The PostgreSQL connection through SSH timed out.")
                    })??;
            return Ok(managed_connection(client, connection));
        }
        let tls = postgres_native_tls::TlsConnector::new(database_tls(config)?, config.host.trim());
        let (client, connection) =
            timeout(Duration::from_secs(10), options.connect_raw(stream, tls))
                .await
                .map_err(|_| {
                    AppError::message("The PostgreSQL TLS connection through SSH timed out.")
                })??;
        return Ok(managed_connection(client, connection));
    }
    if matches!(config.tls, TlsMode::Disable) {
        let (client, connection) = timeout(Duration::from_secs(10), options.connect(NoTls))
            .await
            .map_err(|_| AppError::message("The PostgreSQL connection timed out."))??;
        Ok(managed_connection(client, connection))
    } else {
        let (client, connection) = timeout(
            Duration::from_secs(10),
            options.connect(MakeTlsConnector::new(database_tls(config)?)),
        )
        .await
        .map_err(|_| AppError::message("The PostgreSQL connection timed out."))??;
        Ok(managed_connection(client, connection))
    }
}

fn database_tls(config: &ConnectionConfig) -> Result<native_tls::TlsConnector, AppError> {
    let mut tls = native_tls::TlsConnector::builder();
    if matches!(config.tls, TlsMode::Prefer | TlsMode::Require) {
        tls.danger_accept_invalid_certs(true)
            .danger_accept_invalid_hostnames(true);
    } else if matches!(config.tls, TlsMode::VerifyCa) {
        tls.danger_accept_invalid_hostnames(true);
    }
    if let Some(path) = &config.ssl_root_cert {
        for certificate in root_certificates(path)? {
            tls.add_root_certificate(certificate);
        }
    }
    tls.build()
        .map_err(|error| AppError::message(error.to_string()))
}

fn root_certificates(path: &str) -> Result<Vec<native_tls::Certificate>, AppError> {
    let metadata = std::fs::metadata(path).map_err(|error| {
        AppError::message(format!(
            "Cannot open the selected TLS CA certificate: {error}"
        ))
    })?;
    if !metadata.is_file() || metadata.len() > CERTIFICATE_LIMIT {
        return Err(AppError::message(
            "The TLS CA certificate must be a regular file no larger than 1 MB.",
        ));
    }
    let file = File::open(path).map_err(|error| {
        AppError::message(format!(
            "Cannot open the selected TLS CA certificate: {error}"
        ))
    })?;
    let metadata = file.metadata().map_err(|error| {
        AppError::message(format!(
            "Cannot inspect the selected TLS CA certificate: {error}"
        ))
    })?;
    if !metadata.is_file() || metadata.len() > CERTIFICATE_LIMIT {
        return Err(AppError::message(
            "The TLS CA certificate must be a regular file no larger than 1 MB.",
        ));
    }
    let mut bytes = Vec::new();
    file.take(CERTIFICATE_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| {
            AppError::message(format!(
                "Cannot read the selected TLS CA certificate: {error}"
            ))
        })?;
    if bytes.len() as u64 > CERTIFICATE_LIMIT {
        return Err(AppError::message(
            "The TLS CA certificate must be no larger than 1 MB.",
        ));
    }
    let begin = "-----BEGIN CERTIFICATE-----";
    let end = "-----END CERTIFICATE-----";
    if let Ok(mut remaining) = std::str::from_utf8(&bytes)
        && remaining.contains(begin)
    {
        let mut certificates = Vec::new();
        while let Some(start) = remaining.find(begin) {
            remaining = &remaining[start..];
            let finish = remaining.find(end).ok_or_else(|| {
                AppError::message("The TLS CA certificate contains incomplete PEM data.")
            })? + end.len();
            let certificate = native_tls::Certificate::from_pem(&remaining.as_bytes()[..finish])
                .map_err(|_| {
                    AppError::message("The TLS CA certificate contains invalid PEM data.")
                })?;
            certificates.push(certificate);
            remaining = &remaining[finish..];
        }
        return Ok(certificates);
    }
    native_tls::Certificate::from_der(&bytes)
        .map(|certificate| vec![certificate])
        .map_err(|_| {
            AppError::message(
                "The TLS CA certificate must contain valid PEM or DER certificate data.",
            )
        })
}

fn managed_connection<S, T>(
    client: Client,
    mut connection: Connection<S, T>,
) -> Arc<ManagedConnection>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    T: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let notices = Arc::new(Mutex::new(Vec::new()));
    let failure = Arc::new(Mutex::new(None));
    let driver_notices = notices.clone();
    let driver_failure = failure.clone();
    let driver = tokio::spawn(async move {
        while let Some(message) = poll_fn(|context| connection.poll_message(context)).await {
            match message {
                Ok(AsyncMessage::Notice(notice)) => {
                    if let Ok(mut notices) = driver_notices.lock()
                        && notices.len() < 100
                    {
                        notices.push(notice.message().to_owned());
                    }
                }
                Err(error) => {
                    if let Ok(mut failure) = driver_failure.lock() {
                        *failure = Some(AppError::from(error));
                    }
                    break;
                }
                _ => {}
            }
        }
    });
    Arc::new(ManagedConnection {
        client,
        driver,
        notices,
        failure,
    })
}

async fn introspect(connection: &Connected) -> Result<SchemaInfo, AppError> {
    let search_path: Vec<String> = connection
        .query
        .client
        .query_one("SELECT current_schemas(false)::text[]", &[])
        .await?
        .get(0);
    let schemas = connection.control.client.query(
        "SELECT nspname::text FROM pg_catalog.pg_namespace WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname NOT LIKE 'pg_toast%' AND nspname NOT LIKE 'pg_temp_%' AND has_schema_privilege(oid, 'USAGE') ORDER BY nspname", &[],
    ).await?.iter().map(|row| row.get(0)).collect();
    let tables = introspect_relations(connection, None).await?;
    let routines = connection.control.client.query(
        "SELECT n.nspname::text, p.proname::text, pg_catalog.pg_get_function_identity_arguments(p.oid),
        COALESCE(pg_catalog.pg_get_function_result(p.oid), 'void'), p.prokind::text FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp_%' AND has_schema_privilege(n.oid, 'USAGE')
        AND has_function_privilege(p.oid, 'EXECUTE')
        AND (n.nspname <> 'pg_catalog' OR p.prokind IN ('f', 'a', 'w'))
        ORDER BY n.nspname, p.proname, p.oid", &[],
    ).await?.iter().map(|row| RoutineInfo {
        schema: row.get(0), name: row.get(1), arguments: row.get(2), return_type: row.get(3),
        kind: Some(match row.get::<_, String>(4).as_str() {
            "p" => "procedure", "a" => "aggregate", "w" => "window", _ => "function",
        }.to_owned()),
    }).collect();
    let foreign_keys = connection.control.client.query(
        "SELECT ns.nspname::text, rel.relname::text,
        array_agg(src.attname::text ORDER BY keys.ordinality),
        target_ns.nspname::text, target.relname::text,
        array_agg(dst.attname::text ORDER BY keys.ordinality)
        FROM pg_catalog.pg_constraint fk
        JOIN pg_catalog.pg_class rel ON rel.oid = fk.conrelid
        JOIN pg_catalog.pg_namespace ns ON ns.oid = rel.relnamespace
        JOIN pg_catalog.pg_class target ON target.oid = fk.confrelid
        JOIN pg_catalog.pg_namespace target_ns ON target_ns.oid = target.relnamespace
        CROSS JOIN LATERAL unnest(fk.conkey, fk.confkey) WITH ORDINALITY AS keys(src, dst, ordinality)
        JOIN pg_catalog.pg_attribute src ON src.attrelid = rel.oid AND src.attnum = keys.src
        JOIN pg_catalog.pg_attribute dst ON dst.attrelid = target.oid AND dst.attnum = keys.dst
        WHERE fk.contype = 'f'
        AND ns.nspname NOT IN ('pg_catalog', 'information_schema')
        AND ns.nspname NOT LIKE 'pg_toast%' AND ns.nspname NOT LIKE 'pg_temp_%'
        AND has_schema_privilege(ns.oid, 'USAGE') AND has_schema_privilege(target_ns.oid, 'USAGE')
        GROUP BY fk.oid, ns.nspname, rel.relname, target_ns.nspname, target.relname
        ORDER BY ns.nspname, rel.relname, fk.oid", &[],
    ).await?.iter().map(|row| ForeignKeyInfo {
        schema: row.get(0), table: row.get(1), columns: row.get(2),
        referenced_schema: row.get(3), referenced_table: row.get(4), referenced_columns: row.get(5),
    }).collect();
    let types = connection.control.client.query(
        "SELECT n.nspname::text, t.typname::text,
        CASE t.typtype WHEN 'e' THEN 'enum' WHEN 'd' THEN 'domain' WHEN 'c' THEN 'composite'
        WHEN 'r' THEN 'range' WHEN 'm' THEN 'multirange' WHEN 'p' THEN 'pseudo' ELSE 'type' END,
        ARRAY(SELECT e.enumlabel::text FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder)
        FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
        WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp_%' AND has_schema_privilege(n.oid, 'USAGE')
        AND has_type_privilege(t.oid, 'USAGE') AND t.typisdefined
        AND (t.typelem = 0 OR t.typlen <> -1) AND (t.typtype <> 'c' OR c.relkind = 'c')
        ORDER BY n.nspname, t.typname", &[],
    ).await?.iter().map(|row| DatabaseTypeInfo {
        schema: row.get(0), name: row.get(1), kind: row.get(2), values: row.get(3),
    }).collect();
    Ok(SchemaInfo {
        catalog: None,
        schemas,
        search_path,
        tables,
        routines,
        foreign_keys,
        types,
    })
}

async fn introspect_relations(
    connection: &Connected,
    relation: Option<(&str, &str)>,
) -> Result<Vec<TableInfo>, AppError> {
    let catalog = "SELECT n.nspname::text, c.relname::text, c.relkind::text,
        a.attname::text, pg_catalog.format_type(a.atttypid, a.atttypmod),
        NOT a.attnotnull,
        EXISTS (SELECT 1 FROM pg_catalog.pg_constraint pk WHERE pk.conrelid = a.attrelid AND pk.contype = 'p' AND a.attnum = ANY(pk.conkey)),
        NULLIF(left(pg_catalog.obj_description(c.oid, 'pg_class'), 1024), '') ||
            CASE WHEN length(pg_catalog.obj_description(c.oid, 'pg_class')) > 1024 THEN '…' ELSE '' END,
        NULLIF(left(pg_catalog.col_description(c.oid, a.attnum), 1024), '') ||
            CASE WHEN length(pg_catalog.col_description(c.oid, a.attnum)) > 1024 THEN '…' ELSE '' END,
        ARRAY(
            WITH RECURSIVE column_type(oid, depth) AS (
                SELECT a.atttypid, 0
                UNION ALL
                SELECT CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.typelem END, ct.depth + 1
                FROM column_type ct JOIN pg_catalog.pg_type t ON t.oid = ct.oid
                WHERE ct.depth < 8 AND (t.typtype = 'd' OR (t.typcategory = 'A' AND t.typelem <> 0))
            )
            SELECT e.enumlabel::text FROM pg_catalog.pg_enum e
            JOIN column_type ct ON ct.oid = e.enumtypid
            ORDER BY e.enumsortorder LIMIT 65
        ), c.oid
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE c.relkind IN ('r', 'v', 'm', 'f', 'p')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'
        AND has_schema_privilege(n.oid, 'USAGE')";
    let scoped = if relation.is_some() {
        " AND n.nspname::text = $1 AND c.relname::text = $2"
    } else {
        ""
    };
    let query = format!("{catalog}{scoped} ORDER BY n.nspname, c.relname, a.attnum");
    let rows = match relation {
        Some((schema, table)) => {
            connection
                .control
                .client
                .query(&query, &[&schema, &table])
                .await?
        }
        None => connection.control.client.query(&query, &[]).await?,
    };
    let mut tables = BTreeMap::new();
    let mut relation_ids = BTreeMap::new();
    for row in rows {
        let schema: String = row.get(0);
        let name: String = row.get(1);
        let kind: String = row.get(2);
        relation_ids.insert(row.get::<_, u32>(10), (schema.clone(), name.clone()));
        let table = tables
            .entry((schema.clone(), name.clone()))
            .or_insert_with(|| TableInfo {
                schema,
                name,
                kind: match kind.as_str() {
                    "v" => "view",
                    "m" => "materialized view",
                    "f" => "foreign table",
                    "p" => "partitioned table",
                    _ => "table",
                }
                .to_owned(),
                columns: Vec::new(),
                comment: row.get(7),
                unique_keys: Vec::new(),
                unique_keys_truncated: false,
            });
        if let Some(name) = row.get::<_, Option<String>>(3) {
            let mut enum_values: Vec<String> = row.get(9);
            let enum_values_truncated = enum_values.len() > 64;
            enum_values.truncate(64);
            table.columns.push(ColumnInfo {
                name,
                data_type: row.get(4),
                nullable: row.get(5),
                primary_key: row.get(6),
                comment: row.get(8),
                enum_values,
                enum_values_truncated,
            });
        }
    }
    if !relation_ids.is_empty() {
        let ids: Vec<_> = relation_ids.keys().copied().collect();
        let constraints = connection.control.client.query(
            "SELECT selected.oid, keys.columns, keys.column_count
            FROM pg_catalog.unnest($1::oid[]) AS selected(oid)
            CROSS JOIN LATERAL (
                SELECT ARRAY(
                    SELECT a.attname::text
                    FROM pg_catalog.unnest(c.conkey) WITH ORDINALITY AS key(attnum, ord)
                    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = key.attnum AND NOT a.attisdropped
                    ORDER BY key.ord LIMIT 65
                ) AS columns, pg_catalog.cardinality(c.conkey) AS column_count
                FROM pg_catalog.pg_constraint c
                JOIN pg_catalog.pg_index i ON i.indexrelid = c.conindid
                WHERE c.conrelid = selected.oid AND c.contype = 'u' AND c.convalidated
                    AND i.indisunique AND i.indisvalid AND i.indpred IS NULL AND i.indexprs IS NULL
                ORDER BY pg_catalog.cardinality(c.conkey), c.conname, c.oid LIMIT 17
            ) AS keys",
            &[&ids],
        ).await?;
        for constraint in constraints {
            let id: u32 = constraint.get(0);
            let Some(table) = relation_ids.get(&id).and_then(|key| tables.get_mut(key)) else {
                continue;
            };
            let columns: Vec<String> = constraint.get(1);
            let column_count: i32 = constraint.get(2);
            if table.unique_keys.len() >= 16
                || columns.is_empty()
                || columns.len() > 64
                || column_count as usize != columns.len()
                || serde_json::to_vec(&table.unique_keys)
                    .map_or(usize::MAX, |value| value.len())
                    .saturating_add(
                        serde_json::to_vec(&columns).map_or(usize::MAX, |value| value.len()),
                    )
                    .saturating_add(1)
                    > 8192
            {
                table.unique_keys_truncated = true;
            } else {
                table.unique_keys.push(columns);
            }
        }
    }
    Ok(tables.into_values().collect())
}
