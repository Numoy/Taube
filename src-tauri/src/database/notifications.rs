use super::{AppError, ConnectionConfig, DatabaseService, METADATA_TIMEOUT};
use crate::ssh::SshSession;
use futures_util::future::poll_fn;
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_postgres::{AsyncMessage, Client};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PgChannelNotification {
    pub channel: String,
    pub payload: String,
    pub pid: i32,
    pub received_at: String,
}

struct WindowListener {
    target_key: String,
    client: Arc<Client>,
    driver: JoinHandle<()>,
    _ssh: Option<Arc<SshSession>>,
    channels: BTreeSet<String>,
}

impl Drop for WindowListener {
    fn drop(&mut self) {
        self.driver.abort();
    }
}

#[derive(Default)]
pub struct ChannelListeners(Mutex<HashMap<String, WindowListener>>);

pub fn validate_channel_name(channel: &str) -> Result<String, AppError> {
    let trimmed = channel.trim();
    if trimmed.is_empty() || trimmed.len() > 63 || trimmed.contains('\0') {
        return Err(AppError::message(
            "Enter a PostgreSQL channel name between 1 and 63 characters.",
        ));
    }
    Ok(trimmed.to_owned())
}

fn target_key(config: &ConnectionConfig) -> String {
    format!(
        "{}:{}/{}/{}",
        config.host.trim(),
        config.port,
        config.database.trim(),
        config.user.trim()
    )
}

fn now_iso() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    format!("{millis}")
}

impl ChannelListeners {
    pub async fn listen<F>(
        &self,
        window_label: &str,
        config: ConnectionConfig,
        channel: String,
        on_notify: F,
    ) -> Result<Vec<String>, AppError>
    where
        F: Fn(PgChannelNotification) + Send + Sync + 'static,
    {
        let channel = validate_channel_name(&channel)?;
        let key = target_key(&config);
        let existing_client = {
            let guard = self
                .0
                .lock()
                .map_err(|_| AppError::message("Channel listener state is unavailable."))?;
            guard
                .get(window_label)
                .filter(|listener| listener.target_key == key && !listener.driver.is_finished())
                .map(|listener| listener.client.clone())
        };
        let client = if let Some(client) = existing_client {
            client
        } else {
            let (client, driver, ssh) = open_listener_connection(config, on_notify).await?;
            let mut guard = self
                .0
                .lock()
                .map_err(|_| AppError::message("Channel listener state is unavailable."))?;
            guard.insert(
                window_label.to_owned(),
                WindowListener {
                    target_key: key,
                    client: client.clone(),
                    driver,
                    _ssh: ssh,
                    channels: BTreeSet::new(),
                },
            );
            client
        };
        let listen_sql = format!("LISTEN {}", crate::grid::quote(&channel));
        timeout(METADATA_TIMEOUT, client.batch_execute(&listen_sql))
            .await
            .map_err(|_| AppError::message("Subscribing to PostgreSQL channel timed out."))??;
        let mut guard = self
            .0
            .lock()
            .map_err(|_| AppError::message("Channel listener state is unavailable."))?;
        if let Some(listener) = guard.get_mut(window_label) {
            listener.channels.insert(channel);
            Ok(listener.channels.iter().cloned().collect())
        } else {
            Ok(Vec::new())
        }
    }

    pub async fn unlisten(
        &self,
        window_label: &str,
        channel: Option<String>,
    ) -> Result<Vec<String>, AppError> {
        let Some(channel) = channel else {
            self.close_window(window_label);
            return Ok(Vec::new());
        };
        let channel = validate_channel_name(&channel)?;
        let client = {
            let guard = self
                .0
                .lock()
                .map_err(|_| AppError::message("Channel listener state is unavailable."))?;
            guard
                .get(window_label)
                .map(|listener| listener.client.clone())
        };
        if let Some(client) = client {
            let sql = format!("UNLISTEN {}", crate::grid::quote(&channel));
            let _ = timeout(METADATA_TIMEOUT, client.batch_execute(&sql)).await;
        }
        let mut guard = self
            .0
            .lock()
            .map_err(|_| AppError::message("Channel listener state is unavailable."))?;
        if let Some(listener) = guard.get_mut(window_label) {
            listener.channels.remove(&channel);
            let remaining: Vec<String> = listener.channels.iter().cloned().collect();
            if remaining.is_empty() {
                guard.remove(window_label);
            }
            Ok(remaining)
        } else {
            Ok(Vec::new())
        }
    }

    pub fn close_window(&self, window_label: &str) {
        if let Ok(mut guard) = self.0.lock() {
            guard.remove(window_label);
        }
    }
}

pub async fn send_notification(
    config: ConnectionConfig,
    channel: String,
    payload: String,
) -> Result<(), AppError> {
    if config.read_only {
        return Err(AppError::message(
            "This data source is read only. Use a writable data source to send NOTIFY messages.",
        ));
    }
    let channel = validate_channel_name(&channel)?;
    if payload.len() > 8000 || payload.contains('\0') {
        return Err(AppError::message(
            "PostgreSQL NOTIFY payloads must be at most 8,000 bytes with no null characters.",
        ));
    }
    let (_, connection) = DatabaseService::connect_one_shot(config, "Send Notification").await?;
    timeout(
        METADATA_TIMEOUT,
        connection
            .control
            .client
            .execute("SELECT pg_catalog.pg_notify($1, $2)", &[&channel, &payload]),
    )
    .await
    .map_err(|_| AppError::message("Sending NOTIFY timed out."))??;
    Ok(())
}

async fn open_listener_connection<F>(
    config: ConnectionConfig,
    on_notify: F,
) -> Result<(Arc<Client>, JoinHandle<()>, Option<Arc<SshSession>>), AppError>
where
    F: Fn(PgChannelNotification) + Send + Sync + 'static,
{
    super::validate_config(&config)?;
    let config = crate::secret_sources::resolve(config).await?;
    let ssh = if let Some(ssh) = config.ssh.as_ref().filter(|ssh| ssh.enabled) {
        Some(SshSession::connect(ssh).await?)
    } else {
        None
    };
    let (client, driver) =
        super::connection::open_notification_connection(&config, ssh.as_ref(), on_notify).await?;
    Ok((Arc::new(client), driver, ssh))
}

pub(super) fn spawn_notification_driver<S, T, F>(
    mut connection: tokio_postgres::Connection<S, T>,
    on_notify: F,
) -> JoinHandle<()>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    F: Fn(PgChannelNotification) + Send + Sync + 'static,
{
    tokio::spawn(async move {
        while let Some(message) = poll_fn(|context| connection.poll_message(context)).await {
            match message {
                Ok(AsyncMessage::Notification(notification)) => {
                    on_notify(PgChannelNotification {
                        channel: notification.channel().to_owned(),
                        payload: notification.payload().to_owned(),
                        pid: notification.process_id(),
                        received_at: now_iso(),
                    });
                }
                Err(_) => break,
                _ => {}
            }
        }
    })
}
