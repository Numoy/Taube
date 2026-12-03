use super::{
    BackupEntry, BackupFile, BackupFormat, RestoreOptions, RestoreResult, command, controlled,
    diagnostics, inspect_backup, run_child,
};
use crate::database::{AppError, ConnectionConfig};
use crate::ddl_export;
use std::process::Stdio;
use std::time::Duration;
use tokio::sync::watch;

async fn archive_entries(
    file: &BackupFile,
    tool_path: Option<&str>,
) -> Result<Vec<(u32, String)>, AppError> {
    if file.format == BackupFormat::Plain {
        return Err(AppError::message(
            "SQL backups run as written. Objects can be selected in archive backups only.",
        ));
    }
    let executable = ddl_export::find_tool("pg_restore", tool_path)?;
    let mut command = tokio::process::Command::new(executable);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("PG") {
            command.env_remove(key);
        }
    }
    let output = tokio::time::timeout(
        Duration::from_secs(60),
        command
            .arg("--list")
            .arg(&file.path)
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| AppError::message("Reading the backup contents took longer than one minute."))?
    .map_err(|_| {
        AppError::message("Cannot start pg_restore. Check its executable path and permissions.")
    })?;
    if !output.status.success() {
        return Err(AppError::message(format!(
            "The backup contents cannot be read. {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    let entries: Vec<_> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let id = line.split_once(';')?.0.trim().parse().ok()?;
            Some((id, line.to_owned()))
        })
        .collect();
    if entries.len() > 20_000 {
        return Err(AppError::message(
            "This backup has more than 20,000 entries. Restore it completely or use pg_restore directly.",
        ));
    }
    Ok(entries)
}

pub async fn list_backup(
    file: BackupFile,
    tool_path: Option<String>,
) -> Result<Vec<BackupEntry>, AppError> {
    Ok(archive_entries(&file, tool_path.as_deref())
        .await?
        .into_iter()
        .map(|(id, line)| BackupEntry {
            id,
            label: line.splitn(4, ' ').last().unwrap_or_default().to_owned(),
        })
        .collect())
}

pub async fn restore(
    config: ConnectionConfig,
    options: RestoreOptions,
    cancelled: watch::Receiver<bool>,
) -> Result<RestoreResult, AppError> {
    if config.read_only {
        return Err(AppError::message(
            "This data source is read only. Use a writable data source to restore a database.",
        ));
    }
    crate::database::validate_config(&config)?;
    let inspected = inspect_backup(options.file.path.clone()).await?;
    if inspected.format != options.file.format || inspected.bytes != options.file.bytes {
        return Err(AppError::message(
            "The backup changed after selection. Choose the file again.",
        ));
    }
    let use_list = match &options.selected {
        None => None,
        Some(selected) => {
            let chosen: std::collections::HashSet<_> = selected.iter().collect();
            let lines: Vec<_> = archive_entries(&options.file, options.tool_path.as_deref())
                .await?
                .into_iter()
                .filter(|(id, _)| chosen.contains(id))
                .map(|(_, line)| line)
                .collect();
            if lines.is_empty() || lines.len() != chosen.len() {
                return Err(AppError::message(
                    "Select at least one object from this backup. Read its contents again if the backup changed.",
                ));
            }
            let list = tempfile::NamedTempFile::new()
                .map_err(|_| AppError::message("Cannot prepare the selected objects."))?;
            std::fs::write(list.path(), lines.join("\n") + "\n")
                .map_err(|_| AppError::message("Cannot prepare the selected objects."))?;
            Some(list)
        }
    };
    let args = options.arguments(&config, use_list.as_ref().map(|list| list.path()))?;
    let tool = if options.file.format == BackupFormat::Plain {
        "psql"
    } else {
        "pg_restore"
    };
    let executable = ddl_export::find_tool(tool, options.tool_path.as_deref())?;
    let (config, tunnel) = controlled(cancelled.clone(), async {
        let config = crate::secret_sources::resolve(config).await?;
        let tunnel = ddl_export::tunnel(&config).await?;
        Ok((config, tunnel))
    })
    .await?;
    async {
        let port = tunnel
            .as_ref()
            .map(|(port, _)| *port)
            .unwrap_or(config.port);
        let isolated = tempfile::tempdir()
            .map_err(|_| AppError::message("Cannot prepare PostgreSQL client settings."))?;
        let mut child = command(
            &executable,
            &config,
            port,
            tunnel.is_some(),
            isolated.path(),
        )
        .args(args)
        .stdout(Stdio::null())
        .spawn()
        .map_err(|_| {
            AppError::message(format!(
                "Cannot start {tool}. Check its executable path and permissions."
            ))
        })?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| AppError::message("Cannot read restore diagnostics."))?;
        let (diagnostic, status) = run_child(&mut child, diagnostics(stderr), cancelled).await?;
        let diagnostic = ddl_export::redact(diagnostic, &config);
        if !status.success() {
            return Err(AppError::message(format!("Restore failed. {diagnostic}")));
        }
        Ok(RestoreResult {
            warnings: diagnostic,
        })
    }
    .await
}
