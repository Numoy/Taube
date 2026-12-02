use super::{AppError, ConnectionConfig, DatabaseService, METADATA_TIMEOUT, Operation};
use serde::{Deserialize, Serialize};
use tokio::time::timeout;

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

const SERVER_ACTIVITY_SQL: &str = "SELECT pid, coalesce(usename::text, ''), coalesce(datname::text, ''), coalesce(application_name, ''), coalesce(client_addr::text, ''), coalesce(state, ''), coalesce(wait_event_type || ': ' || wait_event, ''), coalesce(floor(extract(epoch FROM clock_timestamp() - CASE WHEN state = 'active' THEN query_start ELSE state_change END))::bigint, 0), floor(extract(epoch FROM clock_timestamp() - xact_start))::bigint, pg_blocking_pids(pid), left(coalesce(query, ''), 4000) FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid() ORDER BY state = 'idle', query_start NULLS LAST, pid LIMIT 500";

impl DatabaseService {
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
}
