use super::ensure_grid_finished;
use super::{
    AppError, Connected, DatabaseService, METADATA_TIMEOUT, Operation, QueryResult,
    StatementResult, driver_dead, read_only, rollback_query_transaction,
};
use crate::grid;
use crate::grid::{GridChange, GridFilter, GridRestoreSpec, GridSort, TransactionStatus};
use std::time::Duration;
use tokio::time::timeout;
use tokio_postgres::error::SqlState;

impl Connected {
    pub(super) async fn transaction_state(&self) -> Result<&'static str, AppError> {
        self.transaction_with_control().await?.ok_or_else(|| {
            AppError::message(
                "The control connection stopped responding. Check the transaction before reconnecting.",
            )
        })
    }

    async fn transaction_with_control(&self) -> Result<Option<&'static str>, AppError> {
        if driver_dead(&self.control) {
            return Ok(None);
        }
        let status = timeout(
            METADATA_TIMEOUT,
            self.control.client.query_opt(
                "SELECT state FROM pg_catalog.pg_stat_activity WHERE pid = $1",
                &[&self.backend_pid],
            ),
        )
        .await;
        let row = match status {
            Err(_) => {
                self.control.driver.abort();
                return Ok(None);
            }
            Ok(Err(_)) if driver_dead(&self.control) => return Ok(None),
            Ok(Err(error)) if error.code() == Some(&SqlState::INSUFFICIENT_PRIVILEGE) => {
                return self.probe_transaction().await.map(Some);
            }
            Ok(result) => result?,
        }
        .ok_or_else(|| AppError::message("The PostgreSQL session is no longer available."))?;
        match row.get::<_, Option<&str>>(0) {
            Some("idle") => Ok(Some("idle")),
            Some("idle in transaction") => Ok(Some("transaction")),
            Some("idle in transaction (aborted)") => Ok(Some("failed")),
            Some("disabled") | None => self.probe_transaction().await.map(Some),
            _ => Err(AppError::message(
                "The PostgreSQL session is busy. Try again when the query finishes.",
            )),
        }
    }

    async fn probe_transaction(&self) -> Result<&'static str, AppError> {
        let sql = "SAVEPOINT taube_check_transaction; RELEASE SAVEPOINT taube_check_transaction";
        let probe = timeout(METADATA_TIMEOUT, async {
            self.query.client.check_connection().await?;
            self.query.client.batch_execute(sql).await
        })
        .await
        .map_err(|_| AppError::message("Checking the SQL transaction timed out."))?;
        match probe {
            Ok(()) => Ok("transaction"),
            Err(error) if error.code() == Some(&SqlState::NO_ACTIVE_SQL_TRANSACTION) => Ok("idle"),
            Err(error) if error.code() == Some(&SqlState::IN_FAILED_SQL_TRANSACTION) => {
                Ok("failed")
            }
            Err(error) => Err(error.into()),
        }
    }
}

impl DatabaseService {
    pub(super) async fn inspect_grid(
        &self,
        connection: &Connected,
        sql: &str,
        result: &mut StatementResult,
    ) {
        let state = match connection.transaction_state().await {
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
                .batch_execute("SAVEPOINT taube_inspect")
                .await
                .is_err()
        {
            return;
        }
        let inspected = grid::inspect(&connection.query.client, sql, result).await;
        let described = if matches!(&inspected, Ok(None))
            && crate::result_export::read_query(sql).is_some()
            && !result.columns.is_empty()
        {
            grid::describe_result_columns(&connection.query.client, sql, result)
                .await
                .is_ok()
        } else {
            true
        };
        if protected {
            if inspected.is_err() || !described {
                let _ = connection
                    .query
                    .client
                    .batch_execute("ROLLBACK TO SAVEPOINT taube_inspect")
                    .await;
            }
            if connection
                .query
                .client
                .batch_execute("RELEASE SAVEPOINT taube_inspect")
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
        self.open_table_with_cancel_id(schema, table, None).await
    }

    pub async fn open_table_with_cancel_id(
        &self,
        schema: String,
        table: String,
        cancel_id: Option<String>,
    ) -> Result<QueryResult, AppError> {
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
        self.execute_with_cancel_id(
            format!(
                "SELECT * FROM {}.{}",
                grid::quote(&schema),
                grid::quote(&table)
            ),
            cancel_id,
        )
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
        if connection.transaction_state().await? != "idle" {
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
        .await;
        let (result, refreshed) = match loaded {
            Ok(Ok(result)) => result,
            Ok(Err(error)) => {
                rollback_query_transaction(&connection, false).await;
                return Err(error);
            }
            Err(_) => {
                rollback_query_transaction(&connection, true).await;
                return Err(AppError::message("Loading the result page timed out."));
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
        if connection.transaction_state().await? != "idle" {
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
        .await;
        let (result, snapshot) = match loaded {
            Ok(Ok(value)) => value,
            Ok(Err(error)) => {
                rollback_query_transaction(&connection, false).await;
                return Err(error);
            }
            Err(_) => {
                rollback_query_transaction(&connection, true).await;
                return Err(AppError::message("Restoring the result timed out."));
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
        if connection.transaction_state().await? != "idle" {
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
        .await;
        let (result, refreshed) = match loaded {
            Ok(Ok(value)) => value,
            Ok(Err(error)) => {
                rollback_query_transaction(&connection, false).await;
                return Err(error);
            }
            Err(_) => {
                rollback_query_transaction(&connection, true).await;
                return Err(AppError::message("Refreshing the result timed out."));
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
        Ok(self
            .session_transaction_status()
            .await?
            .unwrap_or_else(|| TransactionStatus {
                state: "idle".into(),
                grid_pending: false,
                connection_lost: true,
            }))
    }

    pub async fn session_transaction_status(&self) -> Result<Option<TransactionStatus>, AppError> {
        let (_operation, connection) = self.begin(Operation::Transaction)?;
        match connection {
            Some(connection) => self.inspect_transaction(&connection).await.map(Some),
            None => Ok(None),
        }
    }

    pub(super) async fn inspect_transaction(
        &self,
        connection: &Connected,
    ) -> Result<TransactionStatus, AppError> {
        let (state, connection_lost) = if driver_dead(&connection.query) {
            ("idle", true)
        } else if let Some(state) = connection.transaction_with_control().await? {
            (state, false)
        } else {
            let state = connection.probe_transaction().await?;
            (state, state == "idle")
        };
        let mut service = self.lock()?;
        if connection_lost {
            service.connection = None;
            service.grid.clear();
        } else if state == "idle" && service.grid.pending {
            service.grid.clear_edits();
        }
        Ok(TransactionStatus {
            state: state.into(),
            grid_pending: service.grid.pending,
            connection_lost,
        })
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
        if let Ok(mut notices) = connection.query.notices.lock() {
            notices.clear();
        }
        let snapshot = self.lock()?.grid.get(&token)?;
        grid::validate_changes(&snapshot, &changes)?;
        let state = connection.transaction_state().await?;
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
            .batch_execute("SAVEPOINT taube_grid_submit")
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
                    let _ = connection.query.client.batch_execute("ROLLBACK TO SAVEPOINT taube_grid_submit; RELEASE SAVEPOINT taube_grid_submit").await;
                    if started {
                        let _ = connection.query.client.batch_execute("ROLLBACK").await;
                    }
                    return Err(error);
                }
                if let Err(error) = connection
                    .query
                    .client
                    .batch_execute("RELEASE SAVEPOINT taube_grid_submit")
                    .await
                {
                    let _ = connection
                        .query
                        .client
                        .batch_execute("ROLLBACK TO SAVEPOINT taube_grid_submit")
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
                let rolled_back = connection.query.client.batch_execute("ROLLBACK TO SAVEPOINT taube_grid_submit; RELEASE SAVEPOINT taube_grid_submit").await;
                if started {
                    let outer = connection.query.client.batch_execute("ROLLBACK").await;
                    if outer.is_err() {
                        return Err(AppError::message(
                            "The grid submission failed and PostgreSQL could not roll back the automatic transaction. Roll back the transaction before continuing.",
                        ));
                    }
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
        let (_operation, connection) = self.begin(Operation::Transaction)?;
        let connection = connection
            .ok_or_else(|| AppError::message("Connect to a PostgreSQL database first."))?;
        if commit || driver_dead(&connection.query) {
            let before = self.inspect_transaction(&connection).await?;
            if before.connection_lost {
                return Ok(before);
            }
            if before.state == "failed" {
                return Err(AppError::message(
                    "The transaction has failed and cannot be committed. Roll it back instead.",
                ));
            }
        }
        match timeout(
            Duration::from_secs(60),
            connection
                .query
                .client
                .batch_execute(if commit { "COMMIT" } else { "ROLLBACK" }),
        )
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                self.reconcile_idle(&connection).await;
                return Err(error.into());
            }
            Err(_) => {
                return Err(AppError::message(if commit {
                    "Committing the transaction timed out."
                } else {
                    "Rolling back the transaction timed out."
                }));
            }
        }
        let connection_lost = driver_dead(&connection.control);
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
}
