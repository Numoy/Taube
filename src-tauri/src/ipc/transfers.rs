use crate::database::{AppError, ConnectionConfig};
use crate::{ddl_export, pg_tools, result_export, windows::ProjectWindows};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, EventTarget, Manager, Runtime, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

#[derive(Default)]
pub(crate) struct AuthorizedBackupPaths(Mutex<HashSet<PathBuf>>);

fn normalized_backup_path(path: &Path) -> PathBuf {
    if let Ok(canonical) = path.canonicalize() {
        return canonical;
    }
    if let Some((parent, name)) = path
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .zip(path.file_name())
    {
        return parent.join(name);
    }
    path.to_owned()
}

impl AuthorizedBackupPaths {
    pub(crate) fn allow(&self, path: &Path) {
        if let Ok(mut paths) = self.0.lock() {
            paths.insert(normalized_backup_path(path));
        }
    }

    pub(crate) fn is_allowed(&self, path: &Path) -> bool {
        let candidate = normalized_backup_path(path);
        self.0.lock().is_ok_and(|paths| paths.contains(&candidate))
    }
}

fn trusted_postgres_directories() -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew"),
        PathBuf::from("/usr/local"),
        PathBuf::from("/Applications/Postgres.app"),
        PathBuf::from("/Library/PostgreSQL"),
        PathBuf::from("/opt/local"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/usr/lib/postgresql"),
    ];
    if let Some(configured) = std::env::var_os("TAUBE_POSTGRES_BIN") {
        dirs.push(PathBuf::from(configured));
    }
    for dir in std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()) {
        if !dir.is_absolute() {
            continue;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let safe = std::fs::metadata(&dir)
                .is_ok_and(|meta| meta.is_dir() && (meta.permissions().mode() & 0o002 == 0));
            if !safe {
                continue;
            }
        }
        dirs.push(dir);
    }
    dirs.into_iter()
        .filter_map(|dir| dir.canonicalize().ok())
        .collect()
}

fn authorize_postgres_tool_path(name: &str, selected: Option<&str>) -> Result<(), AppError> {
    let Some(selected) = selected.filter(|path| !path.trim().is_empty()) else {
        return Ok(());
    };
    let path = PathBuf::from(selected);
    if !path.is_absolute()
        || !path.is_file()
        || path.file_name().and_then(|file| file.to_str()) != Some(name)
    {
        return Err(AppError::message(format!(
            "Choose the absolute path to a PostgreSQL {name} executable."
        )));
    }
    let canonical = path.canonicalize().map_err(|_| {
        AppError::message(format!(
            "Choose the absolute path to a PostgreSQL {name} executable."
        ))
    })?;
    if !canonical.is_file() || canonical.file_name().and_then(|file| file.to_str()) != Some(name) {
        return Err(AppError::message(format!(
            "Choose a PostgreSQL {name} executable from a trusted installation directory."
        )));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&canonical)
            .map_err(|_| {
                AppError::message(format!(
                    "Choose the absolute path to a PostgreSQL {name} executable."
                ))
            })?
            .permissions()
            .mode();
        if mode & 0o022 != 0 {
            return Err(AppError::message(format!(
                "Choose a PostgreSQL {name} executable from a trusted installation directory."
            )));
        }
    }
    let trusted = trusted_postgres_directories();
    if !trusted.iter().any(|prefix| canonical.starts_with(prefix)) {
        return Err(AppError::message(format!(
            "Choose a PostgreSQL {name} executable from a trusted installation directory."
        )));
    }
    Ok(())
}

fn choose_file<R: Runtime>(
    app: &tauri::AppHandle<R>,
    title: &'static str,
    select: impl FnOnce(FileDialogBuilder<R>) -> Option<FilePath>,
) -> Option<FilePath> {
    #[cfg(test)]
    if let Some(choices) =
        tauri::Manager::try_state::<super::tests::DialogChoices<&'static str>>(app)
    {
        return choices.take(title).map(FilePath::Path);
    }
    select(app.dialog().file().set_title(title))
}

#[tauri::command]
pub(crate) async fn choose_ssh_key<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let selected = choose_file(&app, "Choose SSH private key", |picker| {
            picker.blocking_pick_file()
        });
        selected
            .map(|file| {
                file.into_path()
                    .map(|path| path.to_string_lossy().into_owned())
                    .map_err(|error| error.to_string())
            })
            .transpose()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn export_ddl<R: Runtime>(
    app: tauri::AppHandle<R>,
    config: ConnectionConfig,
    options: ddl_export::DdlExportOptions,
) -> Result<Option<ddl_export::DdlExportResult>, AppError> {
    options.validate()?;
    let destination = tauri::async_runtime::spawn_blocking(move || {
        choose_file(&app, "Export DDL", |picker| {
            picker
                .set_file_name("schema.sql")
                .add_filter("SQL", &["sql"])
                .blocking_save_file()
        })
    })
    .await
    .map_err(|_| AppError::message("The export destination chooser could not be opened."))?;
    let Some(destination) = destination else {
        return Ok(None);
    };
    let path = destination
        .into_path()
        .map_err(|_| AppError::message("The DDL destination is unavailable."))?;
    authorize_postgres_tool_path("pg_dump", options.pg_dump_path.as_deref())?;
    ddl_export::export(config, options, &path).await.map(Some)
}

#[tauri::command]
pub(crate) async fn backup_database<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, pg_tools::ToolOperations>,
    request_id: String,
    config: ConnectionConfig,
    options: pg_tools::BackupOptions,
) -> Result<Option<ddl_export::DdlExportResult>, AppError> {
    options.export.validate()?;
    let operation = state.start(window.label(), request_id)?;
    let extension = options.format.extension();
    let globals = options.globals;
    let destination = tauri::async_runtime::spawn_blocking(move || {
        choose_file(&app, "Back Up Database", |chooser| {
            if extension.is_empty() {
                return chooser.set_file_name("backup").blocking_save_file();
            }
            chooser
                .set_file_name(format!(
                    "{}.{extension}",
                    if globals { "globals" } else { "backup" }
                ))
                .add_filter("PostgreSQL backup", &[extension])
                .blocking_save_file()
        })
    })
    .await
    .map_err(|_| AppError::message("The backup destination chooser could not be opened."))?;
    let Some(destination) = destination else {
        return Ok(None);
    };
    let path = destination
        .into_path()
        .map_err(|_| AppError::message("The backup destination is unavailable."))?;
    let tool = if options.globals {
        "pg_dumpall"
    } else {
        "pg_dump"
    };
    authorize_postgres_tool_path(tool, options.export.pg_dump_path.as_deref())?;
    pg_tools::backup(config, options, &path, operation.cancelled.clone())
        .await
        .map(Some)
}

#[tauri::command]
pub(crate) async fn choose_backup_file<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<pg_tools::BackupFile>, AppError> {
    let picker = app.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        choose_file(&picker, "Choose PostgreSQL Backup", |picker| {
            picker
                .add_filter("PostgreSQL backups", &["sql", "dump", "backup", "tar"])
                .blocking_pick_file()
        })
    })
    .await
    .map_err(|_| AppError::message("The backup file chooser could not be opened."))?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    let inspected = pg_tools::inspect_backup(
        selected
            .into_path()
            .map_err(|_| AppError::message("The backup file is unavailable."))?,
    )
    .await?;
    app.state::<AuthorizedBackupPaths>().allow(&inspected.path);
    Ok(Some(inspected))
}

#[tauri::command]
pub(crate) async fn choose_backup_directory<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<pg_tools::BackupFile>, AppError> {
    let picker = app.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        choose_file(&picker, "Choose PostgreSQL Directory Backup", |picker| {
            picker.blocking_pick_folder()
        })
    })
    .await
    .map_err(|_| AppError::message("The backup folder chooser could not be opened."))?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    let inspected = pg_tools::inspect_backup(
        selected
            .into_path()
            .map_err(|_| AppError::message("The backup folder is unavailable."))?,
    )
    .await?;
    app.state::<AuthorizedBackupPaths>().allow(&inspected.path);
    Ok(Some(inspected))
}

#[tauri::command]
pub(crate) async fn list_backup_contents<R: Runtime>(
    app: tauri::AppHandle<R>,
    file: pg_tools::BackupFile,
    tool_path: Option<String>,
) -> Result<Vec<pg_tools::BackupEntry>, AppError> {
    if !app.state::<AuthorizedBackupPaths>().is_allowed(&file.path) {
        return Err(AppError::message("Choose the PostgreSQL backup again."));
    }
    authorize_postgres_tool_path("pg_restore", tool_path.as_deref())?;
    pg_tools::list_backup(file, tool_path).await
}

#[tauri::command]
pub(crate) async fn restore_database<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, pg_tools::ToolOperations>,
    windows: State<'_, ProjectWindows>,
    request_id: String,
    config: ConnectionConfig,
    options: pg_tools::RestoreOptions,
) -> Result<pg_tools::RestoreResult, AppError> {
    if !app
        .state::<AuthorizedBackupPaths>()
        .is_allowed(&options.file.path)
    {
        return Err(AppError::message("Choose the PostgreSQL backup again."));
    }
    let tool = if options.file.format == pg_tools::BackupFormat::Plain {
        "psql"
    } else {
        "pg_restore"
    };
    authorize_postgres_tool_path(tool, options.tool_path.as_deref())?;
    let operation = state.start(window.label(), request_id)?;
    windows
        .run_database_tool(
            window.label(),
            pg_tools::restore(config, options, operation.cancelled.clone()),
        )
        .await
}

#[tauri::command]
pub(crate) fn cancel_database_tool<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<'_, pg_tools::ToolOperations>,
    request_id: String,
) -> bool {
    state.cancel(window.label(), Some(&request_id))
}

#[tauri::command]
pub(crate) async fn export_result<R: Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
    session_id: Option<String>,
    request: result_export::ResultExportRequest,
) -> Result<Option<result_export::ResultExportResult>, AppError> {
    request.validate()?;
    let database = state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?;
    let extension = request.extension();
    let destination = tauri::async_runtime::spawn_blocking(move || {
        choose_file(&app, "Export Query Results", |picker| {
            picker
                .set_file_name(format!("result.{extension}"))
                .add_filter(extension.to_uppercase(), &[extension])
                .blocking_save_file()
        })
    })
    .await
    .map_err(|_| AppError::message("The export destination chooser could not be opened."))?;
    let Some(destination) = destination else {
        return Ok(None);
    };
    let path = destination
        .into_path()
        .map_err(|_| AppError::message("The result export destination is unavailable."))?;
    database
        .export_result(request, &path, move |progress| {
            let _ = window.emit_to(
                EventTarget::webview_window(window.label()),
                "result-export-progress",
                progress,
            );
        })
        .await
        .map(Some)
}

#[tauri::command]
pub(crate) fn cancel_result_export<R: Runtime>(
    state: State<'_, ProjectWindows>,
    window: WebviewWindow<R>,
    session_id: Option<String>,
    export_id: String,
) -> Result<bool, AppError> {
    state
        .database_session(window.label(), session_id.as_deref())
        .map_err(AppError::message)?
        .cancel_result_export(&export_id)
}

#[tauri::command]
pub(crate) async fn choose_bulk_import_file<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<crate::database::BulkImportFilePreview>, AppError> {
    let picker = app.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        choose_file(&picker, "Choose Data File to Import", |picker| {
            picker
                .add_filter("Data files", &["csv", "tsv", "txt", "ndjson", "jsonl"])
                .blocking_pick_file()
        })
    })
    .await
    .map_err(|_| AppError::message("The import file chooser could not be opened."))?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    let path = selected
        .into_path()
        .map_err(|_| AppError::message("The import file is unavailable."))?;
    let preview = tauri::async_runtime::spawn_blocking({
        let path = path.clone();
        move || crate::database::inspect_import_file(path)
    })
    .await
    .map_err(|_| AppError::message("Could not inspect the selected import file."))??;
    app.state::<AuthorizedBackupPaths>().allow(&path);
    Ok(Some(preview))
}

#[tauri::command]
pub(crate) async fn bulk_import_table<R: Runtime>(
    app: tauri::AppHandle<R>,
    config: ConnectionConfig,
    options: crate::database::BulkImportOptions,
) -> Result<crate::database::BulkImportResult, AppError> {
    if !app
        .state::<AuthorizedBackupPaths>()
        .is_allowed(Path::new(&options.path))
    {
        return Err(AppError::message("Choose the import file again."));
    }
    crate::database::DatabaseService::bulk_import(config, options).await
}

#[tauri::command]
pub(crate) async fn export_csv<R: Runtime>(
    app: tauri::AppHandle<R>,
    csv: String,
) -> Result<bool, String> {
    if csv.len() > 30_000_000 {
        return Err("This CSV is too large to export.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let destination = choose_file(&app, "Export query results", |picker| {
            picker
                .set_file_name("query-results.csv")
                .add_filter("CSV", &["csv"])
                .blocking_save_file()
        });
        let Some(destination) = destination else {
            return Ok(false);
        };
        let path = destination.into_path().map_err(|error| error.to_string())?;
        let original = match std::fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() => {
                let mut options = std::fs::OpenOptions::new();
                options.write(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.custom_flags(nix::libc::O_NOFOLLOW);
                }
                Some(options.open(&path).map_err(|error| error.to_string())?)
            }
            Ok(_) => return Err("Select a regular CSV file destination.".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.to_string()),
        };
        let parent = path
            .parent()
            .ok_or_else(|| "Select a CSV destination folder.".to_string())?;
        let mut staging = tempfile::Builder::new();
        staging.prefix(".taube-csv-");
        #[cfg(unix)]
        if original.is_none() {
            use std::os::unix::fs::PermissionsExt;
            staging.permissions(std::fs::Permissions::from_mode(0o666));
        }
        let mut temporary = staging
            .tempfile_in(parent)
            .map_err(|error| error.to_string())?;
        use std::io::Write;
        temporary
            .as_file_mut()
            .write_all(csv.as_bytes())
            .map_err(|error| error.to_string())?;
        if let Some(original) = &original {
            crate::sql_files::preserve_file_metadata(original, temporary.as_file()).map_err(
                |error| {
                    format!(
                        "The CSV file's permissions and metadata could not be preserved: {error}"
                    )
                },
            )?;
        }
        temporary
            .as_file()
            .sync_all()
            .map_err(|error| error.to_string())?;
        temporary
            .persist(&path)
            .map_err(|error| error.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn normalized_backup_and_postgres_tool_path_edge_cases_behave_safely() {
        let dir = tempfile::tempdir().unwrap();
        let missing_in_dir = dir.path().join("missing.backup");
        assert_eq!(
            normalized_backup_path(&missing_in_dir),
            dir.path().canonicalize().unwrap().join("missing.backup")
        );
        let unresolvable = PathBuf::from("/nonexistent-taube-root/sub/missing.backup");
        assert_eq!(normalized_backup_path(&unresolvable), unresolvable);

        assert!(authorize_postgres_tool_path("pg_dump", None).is_ok());
        assert!(authorize_postgres_tool_path("pg_dump", Some("   ")).is_ok());
        assert!(authorize_postgres_tool_path("pg_dump", Some("relative/pg_dump")).is_err());
        assert!(
            authorize_postgres_tool_path("pg_dump", dir.path().join("pg_dump").to_str()).is_err()
        );
        assert!(authorize_postgres_tool_path("pg_dump", dir.path().to_str()).is_err());
    }
}
