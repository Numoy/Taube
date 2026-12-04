use super::{BackupFile, BackupFormat, BackupOptions, command, controlled, diagnostics, run_child};
use crate::database::{AppError, ConnectionConfig};
use crate::ddl_export::{self, DdlExportResult};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::AsyncReadExt;
use tokio::sync::watch;

pub async fn inspect_backup(path: PathBuf) -> Result<BackupFile, AppError> {
    if !path.is_absolute() {
        return Err(AppError::message("Choose an absolute backup file path."));
    }
    if path.is_dir() {
        tokio::fs::metadata(path.join("toc.dat"))
            .await
            .ok()
            .filter(|contents| contents.is_file() && contents.len() > 0)
            .ok_or_else(|| {
                AppError::message("Choose a folder created by a pg_dump directory backup.")
            })?;
        let bytes = directory_archive_bytes(&path).await?;
        return Ok(BackupFile {
            path,
            format: BackupFormat::Directory,
            bytes,
        });
    }
    let mut file = tokio::fs::File::open(&path)
        .await
        .map_err(|_| AppError::message("The backup file cannot be opened."))?;
    let metadata = file
        .metadata()
        .await
        .map_err(|_| AppError::message("The backup file cannot be inspected."))?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err(AppError::message(
            "Choose a nonempty SQL, custom or tar backup file.",
        ));
    }
    let mut header = Vec::new();
    (&mut file)
        .take(512)
        .read_to_end(&mut header)
        .await
        .map_err(|_| AppError::message("The backup file cannot be read."))?;
    let format = if header.starts_with(b"PGDMP") {
        BackupFormat::Custom
    } else if header.starts_with(b"toc.dat\0") {
        BackupFormat::Tar
    } else if path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("sql"))
        && !header.contains(&0)
    {
        BackupFormat::Plain
    } else {
        return Err(AppError::message(
            "Choose a pg_dump custom archive, tar archive, directory backup or plain SQL (.sql) backup.",
        ));
    };
    Ok(BackupFile {
        path,
        format,
        bytes: metadata.len(),
    })
}

async fn stored_bytes(path: &Path) -> Result<u64, AppError> {
    let unreadable = |_| AppError::message("Cannot inspect the finished backup.");
    let metadata = tokio::fs::metadata(path).await.map_err(unreadable)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let owner_only = if metadata.is_dir() { 0o700 } else { 0o600 };
        tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(owner_only))
            .await
            .map_err(unreadable)?;
    }
    if !metadata.is_dir() {
        std::fs::File::open(path)
            .and_then(|file| file.sync_all())
            .map_err(|_| AppError::message("Cannot finish saving the backup."))?;
        return Ok(metadata.len());
    }
    directory_archive_bytes(path).await
}

async fn directory_archive_bytes(path: &Path) -> Result<u64, AppError> {
    let unreadable = |_| AppError::message("Cannot read the directory archive's file sizes.");
    let mut bytes = 0_u64;
    let mut entries = tokio::fs::read_dir(path).await.map_err(unreadable)?;
    while let Some(entry) = entries.next_entry().await.map_err(unreadable)? {
        let metadata = entry.metadata().await.map_err(unreadable)?;
        if metadata.is_file() {
            bytes = bytes.checked_add(metadata.len()).ok_or_else(|| {
                AppError::message("The combined size of the directory archive is too large.")
            })?;
        }
    }
    Ok(bytes)
}

pub async fn backup(
    config: ConnectionConfig,
    options: BackupOptions,
    destination: &Path,
    cancelled: watch::Receiver<bool>,
) -> Result<DdlExportResult, AppError> {
    options.export.validate()?;
    crate::database::validate_config(&config)?;
    let mut args = options.arguments(&config)?;
    let tool = if options.globals {
        "pg_dumpall"
    } else {
        "pg_dump"
    };
    let executable = ddl_export::find_tool(tool, options.export.pg_dump_path.as_deref())?;
    let parent = destination
        .parent()
        .filter(|parent| parent.is_dir())
        .ok_or_else(|| AppError::message("Choose an existing folder for the backup."))?;
    if options.format == BackupFormat::Directory && destination.exists() {
        return Err(AppError::message(
            "A directory backup needs a new folder name. Nothing was replaced.",
        ));
    }
    let staging = tempfile::tempdir_in(parent)
        .map_err(|_| AppError::message("Cannot create the backup in the selected folder."))?;
    let output = staging.path().join("backup");
    args.push(format!("--file={}", output.to_string_lossy()));
    let (config, tunnel) = controlled(cancelled.clone(), async {
        let config = crate::secret_sources::resolve(config).await?;
        let tunnel = ddl_export::tunnel(&config).await?;
        Ok((config, tunnel))
    })
    .await?;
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
        .ok_or_else(|| AppError::message("Cannot read backup diagnostics."))?;
    let (diagnostic, status) = run_child(&mut child, diagnostics(stderr), cancelled).await?;
    let warnings = ddl_export::redact(diagnostic, &config);
    if !status.success() {
        return Err(AppError::message(format!("Backup failed. {warnings}")));
    }
    let bytes = stored_bytes(&output).await?;
    if bytes == 0 {
        return Err(AppError::message(format!(
            "{tool} produced an empty backup."
        )));
    }
    tokio::fs::rename(&output, destination)
        .await
        .map_err(|_| AppError::message("Cannot replace the selected backup file."))?;
    Ok(DdlExportResult {
        path: destination.to_string_lossy().into_owned(),
        bytes,
        warnings,
    })
}
