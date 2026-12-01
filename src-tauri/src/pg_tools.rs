use crate::database::{AppError, ConnectionConfig};
use crate::ddl_export::{self, DdlExportOptions, DdlExportResult};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::watch;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum BackupContent {
    All,
    Schema,
    Data,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum BackupFormat {
    Plain,
    Custom,
    Tar,
    Directory,
}

impl BackupFormat {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Plain => "sql",
            Self::Custom => "dump",
            Self::Tar => "tar",
            Self::Directory => "",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupOptions {
    #[serde(flatten)]
    pub export: DdlExportOptions,
    pub content: BackupContent,
    pub format: BackupFormat,
    #[serde(default)]
    pub jobs: Option<u8>,
    #[serde(default)]
    pub globals: bool,
}

fn parallel(jobs: Option<u8>, config: &ConnectionConfig) -> Result<Option<u8>, AppError> {
    if jobs.is_some_and(|jobs| jobs > 1) && config.ssh.as_ref().is_some_and(|ssh| ssh.enabled) {
        return Err(AppError::message(
            "Parallel jobs are unavailable through an SSH tunnel. Use one job.",
        ));
    }
    match jobs {
        None | Some(1) => Ok(None),
        Some(2..=16) => Ok(jobs),
        Some(_) => Err(AppError::message("Choose between 1 and 16 parallel jobs.")),
    }
}

impl BackupOptions {
    fn arguments(&self, config: &ConnectionConfig) -> Result<Vec<String>, AppError> {
        let jobs = parallel(self.jobs, config)?;
        if self.globals {
            if self.format != BackupFormat::Plain || jobs.is_some() {
                return Err(AppError::message(
                    "Roles and tablespaces are saved as one SQL script.",
                ));
            }
            return Ok([
                "--globals-only",
                "--no-role-passwords",
                "--no-password",
                "--encoding=UTF8",
            ]
            .map(str::to_owned)
            .to_vec());
        }
        if jobs.is_some() && self.format != BackupFormat::Directory {
            return Err(AppError::message(
                "Parallel backup requires the directory format.",
            ));
        }
        let mut args = self.export.arguments();
        args.retain(|arg| arg != "--schema-only" && arg != "--format=plain");
        args.push(format!(
            "--format={}",
            match self.format {
                BackupFormat::Plain => "plain",
                BackupFormat::Custom => "custom",
                BackupFormat::Tar => "tar",
                BackupFormat::Directory => "directory",
            }
        ));
        if let Some(jobs) = jobs {
            args.push(format!("--jobs={jobs}"));
        }
        content_argument(self.content, &mut args);
        Ok(args)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFile {
    pub path: PathBuf,
    pub format: BackupFormat,
    pub bytes: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreOptions {
    pub file: BackupFile,
    pub content: BackupContent,
    pub clean: bool,
    pub include_owner: bool,
    pub include_privileges: bool,
    pub tool_path: Option<String>,
    #[serde(default)]
    pub jobs: Option<u8>,
    #[serde(default)]
    pub selected: Option<Vec<u32>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub id: u32,
    pub label: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub warnings: String,
}

impl RestoreOptions {
    fn arguments(
        &self,
        config: &ConnectionConfig,
        use_list: Option<&Path>,
    ) -> Result<Vec<String>, AppError> {
        let jobs = parallel(self.jobs, config)?;
        let mut args = vec!["--no-password".to_owned()];
        match jobs {
            Some(jobs)
                if matches!(
                    self.file.format,
                    BackupFormat::Custom | BackupFormat::Directory
                ) =>
            {
                args.push(format!("--jobs={jobs}"))
            }
            Some(_) => {
                return Err(AppError::message(
                    "Parallel restore requires a custom or directory archive.",
                ));
            }
            None => args.push("--single-transaction".into()),
        }
        if self.file.format == BackupFormat::Plain {
            if self.content != BackupContent::All || self.clean || use_list.is_some() {
                return Err(AppError::message(
                    "SQL backups run as written. Select all contents and disable dropping objects.",
                ));
            }
            args.extend([
                "--no-psqlrc".into(),
                "--set=ON_ERROR_STOP=1".into(),
                "--quiet".into(),
            ]);
            args.push(format!("--file={}", self.file.path.to_string_lossy()));
        } else {
            if self.clean && self.content == BackupContent::Data {
                return Err(AppError::message(
                    "Dropping objects is unavailable for a data-only restore.",
                ));
            }
            args.push("--exit-on-error".into());
            content_argument(self.content, &mut args);
            if self.clean {
                args.extend(["--clean".into(), "--if-exists".into()]);
            }
            if !self.include_owner {
                args.push("--no-owner".into());
            }
            if !self.include_privileges {
                args.push("--no-privileges".into());
            }
            if let Some(list) = use_list {
                args.push(format!("--use-list={}", list.to_string_lossy()));
            }
            args.push(self.file.path.to_string_lossy().into_owned());
        }
        Ok(args)
    }
}

fn content_argument(content: BackupContent, args: &mut Vec<String>) {
    match content {
        BackupContent::All => {}
        BackupContent::Schema => args.push("--schema-only".into()),
        BackupContent::Data => args.push("--data-only".into()),
    }
}

type Jobs = Arc<Mutex<HashMap<String, (String, watch::Sender<bool>)>>>;

#[derive(Default)]
pub struct ToolOperations(Jobs);

pub struct ToolOperation {
    jobs: Jobs,
    window: String,
    pub cancelled: watch::Receiver<bool>,
}

impl ToolOperations {
    pub fn start(&self, window: &str, request_id: String) -> Result<ToolOperation, AppError> {
        let mut jobs = self
            .0
            .lock()
            .map_err(|_| AppError::message("PostgreSQL tools are unavailable."))?;
        if jobs.contains_key(window) {
            return Err(AppError::message(
                "A PostgreSQL tool is already running in this window.",
            ));
        }
        let (sender, cancelled) = watch::channel(false);
        jobs.insert(window.into(), (request_id, sender));
        Ok(ToolOperation {
            jobs: self.0.clone(),
            window: window.into(),
            cancelled,
        })
    }

    pub fn cancel(&self, window: &str, request_id: Option<&str>) -> bool {
        if let Ok(jobs) = self.0.lock()
            && let Some((id, sender)) = jobs.get(window)
            && request_id.is_none_or(|request| request == id)
        {
            return sender.send(true).is_ok();
        }
        false
    }
}

impl Drop for ToolOperation {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.remove(&self.window);
        }
    }
}

async fn controlled<T>(
    mut cancelled: watch::Receiver<bool>,
    action: impl std::future::Future<Output = Result<T, AppError>>,
) -> Result<T, AppError> {
    tokio::select! {
        biased;
        _ = cancelled.wait_for(|cancelled| *cancelled) => Err(AppError::message("PostgreSQL operation cancelled.")),
        result = tokio::time::timeout(Duration::from_secs(24 * 60 * 60), action) => result.map_err(|_| AppError::message("PostgreSQL operation exceeded its 24-hour time limit."))?,
    }
}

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

fn command(
    executable: &Path,
    config: &ConnectionConfig,
    port: u16,
    tunneled: bool,
    isolated: &Path,
) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(executable);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("PG") {
            command.env_remove(key);
        }
    }
    command
        .arg(format!(
            "--dbname={}",
            ddl_export::connection_string(config, port, tunneled)
        ))
        .env("PGPASSWORD", &config.password)
        .env("PGPASSFILE", isolated.join("no-passfile"))
        .env("PGSERVICEFILE", isolated.join("no-servicefile"))
        .env("PGSSLCERT", "")
        .env("PGSSLKEY", "")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    command
}

async fn diagnostics(mut reader: impl AsyncRead + Unpin) -> Result<String, AppError> {
    let mut retained = Vec::new();
    let mut buffer = [0_u8; 8192];
    let mut truncated = false;
    loop {
        let read = reader
            .read(&mut buffer)
            .await
            .map_err(|_| AppError::message("Cannot read PostgreSQL tool diagnostics."))?;
        if read == 0 {
            break;
        }
        let available = 65_536_usize.saturating_sub(retained.len());
        retained.extend_from_slice(&buffer[..read.min(available)]);
        truncated |= read > available;
    }
    let mut text = String::from_utf8_lossy(&retained).trim().to_owned();
    if truncated {
        text.push_str("\nAdditional diagnostics were omitted.");
    }
    Ok(text)
}

async fn run_child<T>(
    child: &mut tokio::process::Child,
    io: impl std::future::Future<Output = Result<T, AppError>>,
    mut cancelled: watch::Receiver<bool>,
) -> Result<(T, std::process::ExitStatus), AppError> {
    tokio::pin!(io);
    let reason = tokio::select! {
        biased;
        _ = cancelled.wait_for(|value| *value) => "PostgreSQL operation cancelled.",
        _ = tokio::time::sleep(Duration::from_secs(24 * 60 * 60)) => "PostgreSQL operation exceeded its 24-hour time limit.",
        result = async {
            let output = (&mut io).await?;
            let status = child.wait().await.map_err(|_| AppError::message("Cannot wait for the PostgreSQL tool."))?;
            Ok::<_, AppError>((output, status))
        } => return result,
    };
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        let _ = tokio::process::Command::new("/bin/kill")
            .args(["-INT", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await;
    }
    if tokio::time::timeout(Duration::from_secs(3), child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
    Err(AppError::message(reason))
}

async fn stored_bytes(path: &Path) -> Result<u64, AppError> {
    use std::os::unix::fs::PermissionsExt;
    let unreadable = |_| AppError::message("Cannot inspect the finished backup.");
    let metadata = tokio::fs::metadata(path).await.map_err(unreadable)?;
    let owner_only = if metadata.is_dir() { 0o700 } else { 0o600 };
    tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(owner_only))
        .await
        .map_err(unreadable)?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancellation_is_scoped_to_the_request_and_window() {
        let jobs = ToolOperations::default();
        let first = jobs.start("one", "a".into()).unwrap();
        let second = jobs.start("two", "b".into()).unwrap();
        assert!(jobs.start("one", "other".into()).is_err());
        assert!(!jobs.cancel("one", Some("b")));
        assert!(!*first.cancelled.borrow());
        assert!(jobs.cancel("one", Some("a")));
        assert!(!*second.cancelled.borrow());
        let result = controlled(first.cancelled.clone(), async { Ok(1) }).await;
        assert!(result.unwrap_err().message.contains("cancelled"));
        drop(first);
        assert!(jobs.start("one", "new".into()).is_ok());
    }
}
