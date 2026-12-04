use crate::database::{AppError, ChannelBindingMode, ConnectionConfig, TlsMode};
use crate::ssh::SshSession;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const EXPORT_LIMIT: u64 = 100 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DdlScope {
    Database,
    Schema { schema: String },
    Table { schema: String, table: String },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DdlExportOptions {
    pub scope: DdlScope,
    pub include_owner: bool,
    pub include_privileges: bool,
    pub pg_dump_path: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DdlExportResult {
    pub path: String,
    pub bytes: u64,
    pub warnings: String,
}

fn error(message: impl Into<String>) -> AppError {
    AppError::message(message)
}

fn identifier(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

impl DdlExportOptions {
    pub fn validate(&self) -> Result<(), AppError> {
        let names = match &self.scope {
            DdlScope::Database => vec![],
            DdlScope::Schema { schema } => vec![schema],
            DdlScope::Table { schema, table } => vec![schema, table],
        };
        if names
            .iter()
            .any(|name| name.is_empty() || name.len() > 512 || name.contains('\0'))
        {
            return Err(error("Select a valid schema or table for DDL export."));
        }
        Ok(())
    }

    pub(crate) fn arguments(&self) -> Vec<String> {
        let mut args = [
            "--schema-only",
            "--format=plain",
            "--no-password",
            "--encoding=UTF8",
            "--lock-wait-timeout=10s",
        ]
        .map(str::to_owned)
        .to_vec();
        if !self.include_owner {
            args.push("--no-owner".into());
        }
        if !self.include_privileges {
            args.push("--no-privileges".into());
        }
        match &self.scope {
            DdlScope::Database => {}
            DdlScope::Schema { schema } => args.extend([
                "--strict-names".into(),
                format!("--schema={}", identifier(schema)),
            ]),
            DdlScope::Table { schema, table } => args.extend([
                "--strict-names".into(),
                format!("--table={}.{}", identifier(schema), identifier(table)),
            ]),
        }
        args
    }
}

fn find_pg_dump(selected: Option<&str>) -> Result<PathBuf, AppError> {
    find_tool("pg_dump", selected)
}

pub(crate) fn find_tool(name: &str, selected: Option<&str>) -> Result<PathBuf, AppError> {
    if let Some(selected) = selected.filter(|path| !path.trim().is_empty()) {
        let path = PathBuf::from(selected);
        if !path.is_absolute()
            || !path.is_file()
            || path.file_name().and_then(|file| file.to_str()) != Some(name)
        {
            return Err(error(format!(
                "Choose the absolute path to a PostgreSQL {name} executable."
            )));
        }
        return Ok(path);
    }
    let mut candidates = vec![
        PathBuf::from("/opt/homebrew/opt/libpq/bin/pg_dump"),
        PathBuf::from("/usr/local/opt/libpq/bin/pg_dump"),
        PathBuf::from("/Applications/Postgres.app/Contents/Versions/latest/bin/pg_dump"),
    ];
    for version in (14..=25).rev() {
        for root in ["/opt/homebrew/opt", "/usr/local/opt"] {
            candidates.push(PathBuf::from(format!(
                "{root}/postgresql@{version}/bin/pg_dump"
            )));
        }
    }
    for directory in std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()) {
        candidates.push(directory.join("pg_dump"));
    }
    candidates.extend([
        PathBuf::from("/opt/homebrew/bin/pg_dump"),
        PathBuf::from("/usr/local/bin/pg_dump"),
        PathBuf::from("/usr/bin/pg_dump"),
    ]);
    candidates.into_iter().map(|path| path.with_file_name(name)).find(|path| path.is_absolute() && path.is_file()).ok_or_else(|| error(format!("{name} was not found. Install PostgreSQL client tools (for example, brew install libpq), or enter the absolute {name} path. Use a version compatible with the database server and backup.")))
}

fn conn_value(value: &str) -> String {
    format!("'{}'", value.replace('\\', "\\\\").replace('\'', "\\'"))
}

pub(crate) fn connection_string(config: &ConnectionConfig, port: u16, tunneled: bool) -> String {
    let sslmode = match config.tls {
        TlsMode::Disable => "disable",
        TlsMode::Prefer => "prefer",
        TlsMode::Require => "require",
        TlsMode::VerifyCa => "verify-ca",
        TlsMode::Verify => "verify-full",
    };
    let binding = match config.channel_binding {
        Some(ChannelBindingMode::Disable) => "disable",
        Some(ChannelBindingMode::Require) => "require",
        _ => "prefer",
    };
    let mut values = vec![
        ("host", config.host.trim().to_owned()),
        ("port", port.to_string()),
        ("dbname", config.database.trim().to_owned()),
        ("user", config.user.trim().to_owned()),
        ("sslmode", sslmode.into()),
        ("channel_binding", binding.into()),
        ("connect_timeout", "10".into()),
        ("application_name", "BirdSQL PostgreSQL Tools".into()),
    ];
    if tunneled {
        values.push(("hostaddr", "127.0.0.1".into()));
    }
    if let Some(ca) = config.ssl_root_cert.as_ref().filter(|ca| !ca.is_empty()) {
        values.push(("sslrootcert", ca.clone()));
    }
    values
        .into_iter()
        .map(|(key, value)| format!("{key}={}", conn_value(&value)))
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) struct Tunnel(tokio::task::JoinHandle<()>);
impl Drop for Tunnel {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(crate) async fn tunnel(config: &ConnectionConfig) -> Result<Option<(u16, Tunnel)>, AppError> {
    let Some(ssh) = config.ssh.as_ref().filter(|ssh| ssh.enabled) else {
        return Ok(None);
    };
    let session = SshSession::connect(ssh).await?;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| error("Cannot open the local SSH export tunnel."))?;
    let port = listener
        .local_addr()
        .map_err(|_| error("Cannot read the SSH export port."))?
        .port();
    let host = config.host.trim().to_owned();
    let remote_port = config.port;
    let task = tokio::spawn(async move {
        let mut channels = tokio::task::JoinSet::new();
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let Ok((mut socket, _)) = accepted else { break; };
                    if channels.len() >= 8 { continue; }
                    let session = session.clone();
                    let host = host.clone();
                    channels.spawn(async move {
                        if let Ok(mut stream) = session.channel(&host, remote_port).await {
                            let _ = tokio::io::copy_bidirectional(&mut socket, &mut stream).await;
                        }
                    });
                }
                _ = channels.join_next(), if !channels.is_empty() => {}
            }
        }
    });
    Ok(Some((port, Tunnel(task))))
}

pub(crate) fn redact(mut message: String, config: &ConnectionConfig) -> String {
    let mut secrets = vec![config.password.as_str()];
    if let Some(ssh) = &config.ssh {
        secrets.extend([ssh.password.as_str(), ssh.passphrase.as_str()]);
    }
    for secret in secrets.into_iter().filter(|secret| !secret.is_empty()) {
        message = message.replace(secret, "[redacted]");
    }
    message
}

pub async fn export(
    config: ConnectionConfig,
    options: DdlExportOptions,
    destination: &Path,
) -> Result<DdlExportResult, AppError> {
    options.validate()?;
    crate::database::validate_config(&config)?;
    let executable = find_pg_dump(options.pg_dump_path.as_deref())?;
    let config = crate::secret_sources::resolve(config).await?;
    let parent = destination
        .parent()
        .filter(|path| path.is_dir())
        .ok_or_else(|| error("Choose an existing folder for the DDL file."))?;
    let temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|_| error("Cannot create the DDL file in the selected folder."))?;
    let result = tokio::time::timeout(Duration::from_secs(120), async {
        let tunnel = tunnel(&config).await?;
        let port = tunnel
            .as_ref()
            .map(|(port, _)| *port)
            .unwrap_or(config.port);
        let mut command = tokio::process::Command::new(executable);
        for (key, _) in std::env::vars_os() {
            if key.to_string_lossy().starts_with("PG") {
                command.env_remove(key);
            }
        }
        command
            .args(options.arguments())
            .arg(format!(
                "--dbname={}",
                connection_string(&config, port, tunnel.is_some())
            ))
            .env("PGPASSWORD", &config.password)
            .env(
                "PGPASSFILE",
                temporary.path().with_extension("unused-passfile"),
            )
            .env(
                "PGSERVICEFILE",
                temporary.path().with_extension("unused-servicefile"),
            )
            .env("PGSSLCERT", "")
            .env("PGSSLKEY", "")
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = command.spawn().map_err(|_| {
            error("Cannot start pg_dump. Check the executable path and permissions.")
        })?;
        let mut output = child
            .stdout
            .take()
            .ok_or_else(|| error("Cannot read pg_dump output."))?
            .take(EXPORT_LIMIT + 1);
        let mut stderr = child
            .stderr
            .take()
            .ok_or_else(|| error("Cannot read pg_dump errors."))?;
        let mut file = tokio::fs::File::from_std(
            temporary
                .reopen()
                .map_err(|_| error("Cannot open the temporary DDL file."))?,
        );
        let (bytes, diagnostic) = tokio::try_join!(
            async {
                let bytes = tokio::io::copy(&mut output, &mut file)
                    .await
                    .map_err(|_| error("Cannot write the DDL export."))?;
                if bytes > EXPORT_LIMIT {
                    return Err(error("DDL export exceeded its 100 MiB output limit."));
                }
                file.flush()
                    .await
                    .map_err(|_| error("Cannot finish writing the DDL export."))?;
                Ok::<_, AppError>(bytes)
            },
            async {
                let mut text = Vec::new();
                let mut buffer = [0_u8; 8192];
                let mut truncated = false;
                loop {
                    let read = stderr
                        .read(&mut buffer)
                        .await
                        .map_err(|_| error("Cannot read pg_dump diagnostics."))?;
                    if read == 0 {
                        break;
                    }
                    let available = 65_536_usize.saturating_sub(text.len());
                    text.extend_from_slice(&buffer[..read.min(available)]);
                    truncated |= read > available;
                }
                Ok::<_, AppError>((text, truncated))
            }
        )?;
        let status = child
            .wait()
            .await
            .map_err(|_| error("Cannot wait for pg_dump to finish."))?;
        let mut diagnostic_text = redact(
            String::from_utf8_lossy(&diagnostic.0).trim().to_owned(),
            &config,
        );
        if diagnostic.1 {
            if !diagnostic_text.is_empty() {
                diagnostic_text.push('\n');
            }
            diagnostic_text.push_str("Additional diagnostics were omitted.");
        }
        let diagnostic = diagnostic_text;
        if !status.success() {
            return Err(error(format!("DDL export failed. {diagnostic}")));
        }
        if bytes == 0 {
            return Err(error(
                "pg_dump returned no DDL. The destination was not changed.",
            ));
        }
        Ok((bytes, diagnostic))
    })
    .await
    .map_err(|_| {
        error("DDL export timed out after two minutes. The destination was not changed.")
    })??;
    temporary
        .as_file()
        .sync_all()
        .map_err(|_| error("Cannot finish saving the DDL file."))?;
    temporary
        .persist(destination)
        .map_err(|_| error("Cannot replace the selected DDL file. Check folder permissions."))?;
    Ok(DdlExportResult {
        path: destination.to_string_lossy().into_owned(),
        bytes: result.0,
        warnings: result.1,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scopes_are_exact_patterns_without_shell_interpretation() {
        let options = DdlExportOptions {
            scope: DdlScope::Table {
                schema: "schema.*\"".into(),
                table: "odd?[];🚀".into(),
            },
            include_owner: false,
            include_privileges: false,
            pg_dump_path: None,
        };
        assert!(
            options
                .arguments()
                .contains(&"--table=\"schema.*\"\"\".\"odd?[];🚀\"".into())
        );
        assert!(options.arguments().contains(&"--schema-only".into()));
        assert!(options.arguments().contains(&"--strict-names".into()));
        assert!(options.arguments().contains(&"--no-owner".into()));
        assert!(options.arguments().contains(&"--no-privileges".into()));
        assert_eq!(conn_value("a'\\b=host"), "'a\\'\\\\b=host'");
    }
}
