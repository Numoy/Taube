use super::ensure_grid_finished;
use super::{AppError, Connected, DatabaseService, METADATA_TIMEOUT, Operation, OperationGuard};
use crate::grid;
use std::time::Duration;
use tokio::time::timeout;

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
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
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
}

impl DatabaseService {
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
}
