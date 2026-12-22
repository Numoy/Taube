use crate::grid::GridCache;
use crate::ssh::SshSession;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_postgres::Client;

mod activity;
mod bulk_import;
#[path = "catalog.rs"]
mod catalog;
mod connection;
mod export;
mod grid_results;
mod health;
mod metadata;
mod model;
mod notifications;
mod query;
#[path = "read_only.rs"]
mod read_only;

pub use activity::{BackendSignal, ServerActivity, ServerBackend};
pub use bulk_import::{
    BulkImportFilePreview, BulkImportFormat, BulkImportOptions, BulkImportResult,
    inspect_import_file,
};
pub use catalog::{CatalogLoadRequest, CatalogRelation, CatalogState};
pub(crate) use connection::validate_config;
use connection::{connection_error, open_connection};
pub use health::{
    DatabaseHealthSnapshot, LockEntry, OperationProgressEntry, SlowQueryEntry, TableStorageEntry,
    UnusedIndexEntry,
};
use metadata::{introspect, introspect_extensions, introspect_relations};
pub use model::{
    AppError, ChannelBindingMode, ColumnInfo, ConnectionConfig, ConnectionEnvironment,
    ConnectionInfo, DatabaseExtensionInfo, DatabaseTypeInfo, ForeignKeyInfo, PublicationInfo,
    QueryResult, ResultColumn, RoleInfo, RoutineInfo, SchemaInfo, SequenceInfo, StatementResult,
    TableConstraintInfo, TableIndexInfo, TableInfo, TablePolicyInfo, TableTriggerInfo, TlsMode,
};
pub use notifications::{ChannelListeners, PgChannelNotification, send_notification};
pub use query::{READ_ONLY_ROW_LIMIT, ReadOnlyRows};

const METADATA_TIMEOUT: Duration = Duration::from_secs(15);

static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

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

struct QueryCancellation {
    id: String,
    attempted: bool,
}

#[derive(Default)]
struct ServiceState {
    connection: Option<Connected>,
    querying: bool,
    query_cancellation: Option<QueryCancellation>,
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
    Transaction,
    Refresh,
    Transition,
    Cancel,
}

struct OperationGuard {
    state: Arc<Mutex<ServiceState>>,
    operation: Operation,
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
                Operation::Query | Operation::Transaction => {
                    state.querying = false;
                    state.query_cancellation = None;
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

impl DatabaseService {
    pub async fn test_connection(config: ConnectionConfig) -> Result<ConnectionInfo, AppError> {
        let (info, connection) = Self::connect_one_shot(config, "Test Connection").await?;
        drop(connection);
        Ok(info)
    }

    async fn connect_one_shot(
        config: ConnectionConfig,
        context: &str,
    ) -> Result<(ConnectionInfo, Connected), AppError> {
        validate_config(&config)?;
        let config = crate::secret_sources::resolve(config).await?;
        let ssh = if let Some(ssh) = config.ssh.as_ref().filter(|ssh| ssh.enabled) {
            Some(SshSession::connect(ssh).await?)
        } else {
            None
        };
        let session = open_connection(&config, ssh.as_ref())
            .await
            .map_err(|error| connection_error(error, context, "SQL session"))?;
        let (info, backend_pid) = initialize_connection(&config, &session, &[&session]).await?;
        Ok((
            info,
            Connected {
                read_only: config.read_only,
                session_id: NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed).to_string(),
                query: session.clone(),
                control: session,
                backend_pid,
                _ssh: ssh,
            },
        ))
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
        self.begin_with_cancel_id(operation, None)
    }

    fn begin_with_cancel_id(
        &self,
        operation: Operation,
        cancel_id: Option<String>,
    ) -> Result<(OperationGuard, Option<Connected>), AppError> {
        if cancel_id.as_deref().is_some_and(|id| {
            id.is_empty()
                || id.len() > 128
                || !id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        }) {
            return Err(AppError::message("Invalid query cancellation ID."));
        }
        let mut state = self.lock()?;
        Self::idle(&state)?;
        let connection = match operation {
            Operation::Transition | Operation::Transaction => state.connection.clone(),
            _ => Some(Self::connected(&state)?),
        };
        match operation {
            Operation::Query => {
                state.querying = true;
                state.query_cancellation = cancel_id.map(|id| QueryCancellation {
                    id,
                    attempted: false,
                });
            }
            Operation::Transaction => state.querying = true,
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
        let (mut info, backend_pid) =
            initialize_connection(&config, &query, &[&query, &control]).await?;
        info.session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed).to_string();
        let mut state = self.lock()?;
        state.grid.clear();
        state.connection = Some(Connected {
            read_only: config.read_only,
            session_id: info.session_id.clone(),
            query,
            control,
            backend_pid,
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
        let status = match connection {
            Some(connection) => Some(self.inspect_transaction(&connection).await?),
            None => None,
        };
        ensure_grid_finished(&self.lock()?.grid)?;
        if status.is_some_and(|status| status.state != "idle") {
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

    pub fn check_session(&self, session_id: &str) -> Result<(), AppError> {
        let state = self.lock()?;
        if Self::connected(&state)?.session_id != session_id {
            return Err(AppError::message(
                "The database connection changed. Reopen the query assistant.",
            ));
        }
        Ok(())
    }

    async fn reconcile_idle(&self, connection: &Connected) {
        if connection
            .transaction_state()
            .await
            .is_ok_and(|state| state == "idle")
            && let Ok(mut state) = self.lock()
            && state.grid.pending
        {
            state.grid.clear_edits();
        }
    }

    pub async fn cancel(&self) -> Result<bool, AppError> {
        self.cancel_query(None, false).await
    }

    pub async fn cancel_query(
        &self,
        cancel_id: Option<&str>,
        disconnect: bool,
    ) -> Result<bool, AppError> {
        let (connection, _operation) = {
            let mut state = self.lock()?;
            if let Some(id) = cancel_id {
                let Some(query) = state.query_cancellation.as_ref() else {
                    return Ok(false);
                };
                if query.id != id || state.canceling {
                    return Ok(false);
                }
                if disconnect {
                    if !query.attempted {
                        return Ok(false);
                    }
                    let Some(connection) = &state.connection else {
                        return Ok(false);
                    };
                    if let Ok(mut failure) = connection.query.failure.lock() {
                        *failure = Some(AppError::message(
                            "Disconnected during query execution. Verify the outcome before running SQL again.",
                        ));
                    }
                    connection.query.driver.abort();
                    connection.control.driver.abort();
                    state.query_cancellation = None;
                    return Ok(true);
                }
            } else if disconnect {
                return Ok(false);
            } else if let Some(export) = &state.result_export {
                export.cancel();
                return Ok(true);
            }
            let connection = Self::connected(&state);
            if !state.querying || state.canceling {
                return connection.map(|_| false);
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
        let result = async {
            let connection = connection?;
            let rows = timeout(
                METADATA_TIMEOUT,
                connection.control.client.query(
                    "SELECT pg_catalog.pg_cancel_backend($1)",
                    &[&connection.backend_pid],
                ),
            )
            .await
            .map_err(|_| AppError::message("Canceling the query timed out."))??;
            Ok(rows.first().map(|row| row.get(0)).unwrap_or(false))
        }
        .await;
        if let Some(id) = cancel_id
            && let Some(query) = self.lock()?.query_cancellation.as_mut()
            && query.id == id
        {
            query.attempted = true;
        }
        result
    }
}

async fn initialize_connection(
    config: &ConnectionConfig,
    primary: &Arc<ManagedConnection>,
    targets: &[&Arc<ManagedConnection>],
) -> Result<(ConnectionInfo, i32), AppError> {
    let rows = timeout(
        METADATA_TIMEOUT,
        primary.client.query(
            "SELECT pg_backend_pid(), current_setting('server_version'), current_database(), current_user",
            &[],
        ),
    )
    .await
    .map_err(|_| AppError::message("Reading PostgreSQL connection details timed out."))??;
    let row = rows
        .first()
        .ok_or_else(|| AppError::message("PostgreSQL returned no connection details."))?;
    let info = ConnectionInfo {
        read_only: config.read_only,
        session_id: String::new(),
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
        for connection in targets {
            timeout(
                METADATA_TIMEOUT,
                connection.client.batch_execute(
                    "SET default_transaction_read_only = on; SET standard_conforming_strings = on",
                ),
            )
            .await
            .map_err(|_| AppError::message("Enabling read-only protection timed out."))??;
        }
    }
    if let Some(search_path) = &config.search_path {
        for connection in targets {
            timeout(
                METADATA_TIMEOUT,
                connection.client.query(
                    "SELECT pg_catalog.set_config('search_path', $1, false)",
                    &[search_path],
                ),
            )
            .await
            .map_err(|_| AppError::message("Setting the connection search path timed out."))??;
        }
    }
    Ok((info, row.get(0)))
}

async fn rollback_query_transaction(connection: &Connected, cancel: bool) {
    if cancel {
        let _ = timeout(
            METADATA_TIMEOUT,
            connection.control.client.query(
                "SELECT pg_catalog.pg_cancel_backend($1)",
                &[&connection.backend_pid],
            ),
        )
        .await;
    }
    let _ = timeout(
        METADATA_TIMEOUT,
        connection.query.client.batch_execute("ROLLBACK"),
    )
    .await;
}

fn driver_dead(driver: &ManagedConnection) -> bool {
    driver.client.is_closed() || driver.failure.lock().is_ok_and(|failure| failure.is_some())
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
