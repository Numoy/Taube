use super::{AppError, ChannelBindingMode, ConnectionConfig, ManagedConnection, TlsMode};
use crate::ssh::SshSession;
use futures_util::future::poll_fn;
use postgres_native_tls::MakeTlsConnector;
use std::fs::File;
use std::io::Read;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::time::timeout;
use tokio_postgres::config::{ChannelBinding, SslMode};
use tokio_postgres::{AsyncMessage, Client, Connection, NoTls};

const CERTIFICATE_LIMIT: u64 = 1_048_576;

pub(super) fn connection_error(mut error: AppError, context: &str, stage: &str) -> AppError {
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

pub(super) async fn open_connection(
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
    if let Some(path) = config
        .ssl_root_cert
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        tls.disable_built_in_roots(true);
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::ConnectionEnvironment;

    #[test]
    fn custom_ssl_root_cert_restricts_built_in_roots() {
        let dir = tempfile::tempdir().unwrap();
        let pem_path = dir.path().join("ca.pem");
        let output = std::process::Command::new("/usr/bin/openssl")
            .args([
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-subj",
                "/CN=BirdSQL-Test-CA",
                "-days",
                "1",
                "-keyout",
            ])
            .arg(dir.path().join("ca.key"))
            .arg("-out")
            .arg(&pem_path)
            .output()
            .unwrap();
        assert!(output.status.success());

        let config = ConnectionConfig {
            read_only: false,
            mcp_access: false,
            name: "TLS".into(),
            host: "127.0.0.1".into(),
            port: 5432,
            database: "postgres".into(),
            user: "postgres".into(),
            password: String::new(),
            tls: TlsMode::VerifyCa,
            channel_binding: None,
            ssl_root_cert: Some(pem_path.to_string_lossy().into_owned()),
            search_path: None,
            ssh: None,
            environment: Some(ConnectionEnvironment::Development),
            credential_sources: None,
        };
        assert!(database_tls(&config).is_ok());
    }
}
