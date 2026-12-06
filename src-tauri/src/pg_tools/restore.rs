use super::{
    BackupEntry, BackupFile, BackupFormat, RestoreOptions, RestoreResult, command, controlled,
    diagnostics, inspect_backup, run_child,
};
use crate::database::{AppError, ConnectionConfig};
use crate::ddl_export;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::sync::watch;

const ARCHIVE_LIST_LIMIT: usize = 16 * 1024 * 1024;

async fn read_archive_list(reader: impl tokio::io::AsyncRead + Unpin) -> Result<String, AppError> {
    let mut bytes = Vec::new();
    reader
        .take(ARCHIVE_LIST_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| AppError::message("Cannot read the backup contents."))?;
    if bytes.len() > ARCHIVE_LIST_LIMIT {
        return Err(AppError::message(
            "This backup table of contents exceeds the 16 MiB limit. Restore it completely or use pg_restore directly.",
        ));
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

async fn archive_entries(
    file: &BackupFile,
    tool_path: Option<&str>,
) -> Result<Vec<(u32, String)>, AppError> {
    if file.format == BackupFormat::Plain {
        return Err(AppError::message(
            "SQL backups run as written. Objects can be selected in archive backups only.",
        ));
    }
    let inspected = inspect_backup(file.path.clone()).await?;
    if inspected.format != file.format {
        return Err(AppError::message(
            "The backup format changed after selection. Choose the file again.",
        ));
    }
    let executable = ddl_export::find_tool("pg_restore", tool_path)?;
    let mut command = tokio::process::Command::new(executable);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("PG") {
            command.env_remove(key);
        }
    }
    let mut child = command
        .arg("--list")
        .arg("--")
        .arg(&file.path)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| {
            AppError::message("Cannot start pg_restore. Check its executable path and permissions.")
        })?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::message("Cannot read pg_restore output."))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| AppError::message("Cannot read pg_restore diagnostics."))?;
    let (list, diagnostic, status) = tokio::time::timeout(Duration::from_secs(60), async {
        let (list, diagnostic) = tokio::try_join!(read_archive_list(stdout), diagnostics(stderr))?;
        let status = child
            .wait()
            .await
            .map_err(|_| AppError::message("Cannot wait for pg_restore to finish."))?;
        Ok::<_, AppError>((list, diagnostic, status))
    })
    .await
    .map_err(|_| AppError::message("Reading the backup contents took longer than one minute."))??;
    if !status.success() {
        return Err(AppError::message(format!(
            "The backup contents cannot be read. {}",
            diagnostic.trim()
        )));
    }
    let entries: Vec<_> = list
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
            label: line
                .trim_start()
                .splitn(4, ' ')
                .last()
                .unwrap_or_default()
                .to_owned(),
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
            let lines: Vec<_> = controlled(
                cancelled.clone(),
                archive_entries(&options.file, options.tool_path.as_deref()),
            )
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
    let args = options
        .arguments(&config, use_list.as_ref().map(|list| list.path()))
        .await?;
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

#[cfg(test)]
mod tests {
    use super::{ARCHIVE_LIST_LIMIT, read_archive_list};

    #[tokio::test]
    async fn read_archive_list_accepts_small_lists_and_rejects_oversized_toc() {
        let small = b"1; 1234 TABLE public users\n";
        let text = read_archive_list(&small[..]).await.expect("small list");
        assert!(text.contains("public users"));

        let oversized = vec![b'a'; ARCHIVE_LIST_LIMIT + 1];
        let error = read_archive_list(&oversized[..])
            .await
            .expect_err("oversized table of contents must fail");
        assert!(error.to_string().contains("exceeds the 16 MiB limit"));
    }
}
