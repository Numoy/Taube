use super::ensure_grid_finished;
use super::{
    AppError, Connected, ConnectionConfig, DatabaseService, METADATA_TIMEOUT, Operation,
    OperationGuard, QueryResult, read_only, rollback_query_transaction,
};
use crate::grid;
use serde::Serialize;
use std::time::Duration;
use tokio::time::timeout;

mod copy;

struct ValidationLease {
    operation: Option<OperationGuard>,
    connection: Connected,
    active: bool,
    cleanup_sql: Option<&'static str>,
}

impl Drop for ValidationLease {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        let Some(operation) = self.operation.take() else {
            return;
        };
        let connection = self.connection.clone();
        let cleanup_sql = self.cleanup_sql;
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                let rolled_back = timeout(
                    METADATA_TIMEOUT,
                    connection.control.client.batch_execute("ROLLBACK"),
                )
                .await;
                if !matches!(rolled_back, Ok(Ok(()))) {
                    connection.control.driver.abort();
                } else if let Some(sql) = cleanup_sql {
                    let _ = timeout(
                        METADATA_TIMEOUT,
                        connection.control.client.batch_execute(sql),
                    )
                    .await;
                }
                drop(operation);
            });
        }
    }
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
        let (_, connection) = Self::connect_one_shot(config, "Read-Only Query").await?;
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
                        &format!("DECLARE taube_read NO SCROLL CURSOR FOR {statement}"),
                        &parameters,
                    )
                    .await?;
                client
                    .simple_query(&format!("FETCH {} FROM taube_read", max_rows + 1))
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

    pub async fn explain_query_json(
        mut config: ConnectionConfig,
        sql: &str,
    ) -> Result<serde_json::Value, AppError> {
        let statement = sql.trim().trim_end_matches(';').trim_end();
        if statement.is_empty()
            || statement.len() > 256 * 1024
            || statement.contains('\0')
            || statement.contains(';')
        {
            return Err(AppError::message(
                "Provide a single SQL statement of at most 256 KiB without semicolons.",
            ));
        }
        config.read_only = true;
        let (_, connection) = Self::connect_one_shot(config, "Explain Query").await?;
        let client = &connection.control.client;
        timeout(Duration::from_secs(45), async {
            client
                .batch_execute(
                    "BEGIN READ ONLY; SET LOCAL statement_timeout = '30s'; SET LOCAL lock_timeout = '5s'",
                )
                .await?;
            let explain_sql = format!("EXPLAIN (FORMAT JSON) {statement}");
            let messages = match client.prepare(&explain_sql).await {
                Ok(_) => client.simple_query(&explain_sql).await,
                Err(error) => Err(error),
            };
            let finished = client.batch_execute("ROLLBACK").await;
            let messages = messages?;
            finished?;
            let mut plan_text = String::new();
            for message in messages {
                if let tokio_postgres::SimpleQueryMessage::Row(row) = message
                    && let Some(chunk) = row.get(0)
                {
                    plan_text.push_str(chunk);
                }
            }
            serde_json::from_str(&plan_text)
                .map_err(|_| AppError::message("PostgreSQL returned an unreadable EXPLAIN plan."))
        })
        .await
        .map_err(|_| AppError::message("Explaining the query timed out."))?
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
        let (operation, connection) = self.begin(Operation::Refresh)?;
        let connection = connection.ok_or_else(|| {
            AppError::message("Connect to the selected data source to check generated SQL.")
        })?;
        if connection.session_id != session_id {
            return Err(AppError::message(
                "The database connection changed. Reopen the query assistant.",
            ));
        }
        let mut lease = ValidationLease {
            operation: Some(operation),
            connection: connection.clone(),
            active: true,
            cleanup_sql: Some("DEALLOCATE taube_assistant_check"),
        };
        let client = &lease.connection.control.client;
        let path = search_path
            .iter()
            .map(|name| grid::quote(name))
            .collect::<Vec<_>>()
            .join(", ");
        let prepare_prefix = "PREPARE taube_assistant_check AS ";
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
            client.batch_execute("DEALLOCATE taube_assistant_check"),
        )
        .await
        .map_err(|_| AppError::message("Cleaning up SQL validation timed out."))?;
        lease.active = false;
        if let Err(error) = cleanup
            && error.code() != Some(&tokio_postgres::error::SqlState::INVALID_SQL_STATEMENT_NAME)
        {
            return Err(error.into());
        }
        result??;
        Ok(())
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
        if connection.transaction_state().await? != "idle" {
            return Err(AppError::message(
                "Commit or roll back the active transaction before changing the console schema.",
            ));
        }
        let changed = timeout(METADATA_TIMEOUT, async {
            for client in [&connection.query.client, &connection.control.client] {
                client.query_one(
                    "SELECT pg_catalog.set_config('search_path', COALESCE($1, reset_val), false) FROM pg_catalog.pg_settings WHERE name = 'search_path'",
                    &[&search_path],
                ).await?;
            }
            let row = connection.query.client.query_one(
                "SELECT pg_catalog.current_schemas(false)::text[]", &[]
            ).await?;
            Ok::<Vec<String>, AppError>(row.get(0))
        }).await;
        match changed {
            Ok(result) => result,
            Err(_) => {
                let mut state = self.lock()?;
                state.connection = None;
                state.grid.clear();
                Err(AppError::message(
                    "Changing the console schema timed out. The idle session was closed. SQL was not sent.",
                ))
            }
        }
    }

    pub async fn execute(&self, sql: String) -> Result<QueryResult, AppError> {
        self.execute_with_cancel_id(sql, None).await
    }

    pub async fn execute_with_cancel_id(
        &self,
        mut sql: String,
        cancel_id: Option<String>,
    ) -> Result<QueryResult, AppError> {
        if sql.trim().is_empty() {
            return Err(AppError::message("Enter SQL to run."));
        }
        if sql.len() > 2_000_000 {
            return Err(AppError::message("SQL must be smaller than 2 MB."));
        }
        let (_operation, connection) = self.begin_with_cancel_id(Operation::Query, cancel_id)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        let read_mode = if connection.read_only {
            Some(read_only::validate(&sql)?)
        } else {
            None
        };
        copy::validate(&sql)?;
        if read_mode == Some(read_only::SqlMode::Begin) {
            sql = "BEGIN READ ONLY".into();
        }
        if let Ok(mut notices) = connection.query.notices.lock() {
            notices.clear();
        }
        if grid::pageable_select(&sql) && connection.transaction_state().await? == "idle" {
            if let Err(error) = connection.query.client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '60s'").await {
            let _ = connection.query.client.batch_execute("ROLLBACK").await;
            return Err(error.into());
        }
            let page = timeout(
                Duration::from_secs(65),
                grid::initial_page(&connection.query.client, &sql),
            )
            .await;
            match page {
                Ok(Ok(Some((mut result, snapshot)))) => {
                    let capacity = self.lock()?.grid.check_insert(&snapshot);
                    if let Err(error) = capacity {
                        rollback_query_transaction(&connection, false).await;
                        return Err(error);
                    }
                    if let Err(error) = connection.query.client.batch_execute("COMMIT").await {
                        rollback_query_transaction(&connection, false).await;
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
                Ok(Err(error)) => {
                    rollback_query_transaction(&connection, false).await;
                    return Err(error);
                }
                Err(_) => {
                    rollback_query_transaction(&connection, true).await;
                    return Err(AppError::message("Loading the result page timed out."));
                }
            }
        }
        let protect = (grid::editable_select(&sql) || read_mode == Some(read_only::SqlMode::Query))
            && connection.transaction_state().await? == "idle";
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

    pub async fn transform_postgis_geometries(
        &self,
        connection_id: &str,
        geometries: Vec<String>,
        target_srid: i32,
    ) -> Result<Vec<Option<String>>, AppError> {
        if geometries.is_empty() || geometries.len() > 500 {
            return Err(AppError::message(
                "Transform between 1 and 500 geometries at a time.",
            ));
        }
        if !(1..=999_999).contains(&target_srid) {
            return Err(AppError::message("Choose a valid target SRID."));
        }
        let total_bytes: usize = geometries.iter().map(String::len).sum();
        if total_bytes > 2 * 1024 * 1024 || geometries.iter().any(|value| value.contains('\0')) {
            return Err(AppError::message(
                "Geometry batch exceeds 2 MiB or contains invalid bytes.",
            ));
        }
        let (operation, connection) = self.begin(Operation::Refresh)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        if connection.session_id != connection_id {
            return Err(AppError::message(
                "The database connection changed. Run the spatial query again.",
            ));
        }
        let mut lease = ValidationLease {
            operation: Some(operation),
            connection: connection.clone(),
            active: true,
            cleanup_sql: None,
        };
        let client = &lease.connection.control.client;
        let transformed = timeout(METADATA_TIMEOUT, async {
            client
                .batch_execute(
                    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '8s'; SET LOCAL lock_timeout = '2s'",
                )
                .await?;
            let result =
                crate::extensions::postgis::transform_geometries(client, &geometries, target_srid)
                    .await;
            let rollback = client.batch_execute("ROLLBACK").await;
            let output = result?;
            rollback?;
            Ok::<_, AppError>(output)
        })
        .await
        .map_err(|_| AppError::message("Transforming PostGIS geometries timed out."))?;
        lease.active = false;
        transformed
    }
}
