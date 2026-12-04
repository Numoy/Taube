use crate::database::{AppError, ConnectionConfig};
use crate::{ddl_export, pg_tools, result_export, windows::ProjectWindows};
use tauri::{Emitter, EventTarget, Runtime, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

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
    pg_tools::backup(config, options, &path, operation.cancelled.clone())
        .await
        .map(Some)
}

#[tauri::command]
pub(crate) async fn choose_backup_file<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<pg_tools::BackupFile>, AppError> {
    let selected = tauri::async_runtime::spawn_blocking(move || {
        choose_file(&app, "Choose PostgreSQL Backup", |picker| {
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
    pg_tools::inspect_backup(
        selected
            .into_path()
            .map_err(|_| AppError::message("The backup file is unavailable."))?,
    )
    .await
    .map(Some)
}

#[tauri::command]
pub(crate) async fn choose_backup_directory<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<pg_tools::BackupFile>, AppError> {
    let selected = tauri::async_runtime::spawn_blocking(move || {
        choose_file(&app, "Choose PostgreSQL Directory Backup", |picker| {
            picker.blocking_pick_folder()
        })
    })
    .await
    .map_err(|_| AppError::message("The backup folder chooser could not be opened."))?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    pg_tools::inspect_backup(
        selected
            .into_path()
            .map_err(|_| AppError::message("The backup folder is unavailable."))?,
    )
    .await
    .map(Some)
}

#[tauri::command]
pub(crate) async fn list_backup_contents(
    file: pg_tools::BackupFile,
    tool_path: Option<String>,
) -> Result<Vec<pg_tools::BackupEntry>, AppError> {
    pg_tools::list_backup(file, tool_path).await
}

#[tauri::command]
pub(crate) async fn restore_database<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<'_, pg_tools::ToolOperations>,
    windows: State<'_, ProjectWindows>,
    request_id: String,
    config: ConnectionConfig,
    options: pg_tools::RestoreOptions,
) -> Result<pg_tools::RestoreResult, AppError> {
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
        staging.prefix(".birdsql-csv-");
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
