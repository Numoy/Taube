mod backup;
mod restore;
#[cfg(test)]
mod tests;

pub use backup::{backup, inspect_backup};
pub use restore::{list_backup, restore};

use crate::database::{AppError, ConnectionConfig};
use crate::ddl_export::{self, DdlExportOptions};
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

fn plain_sql_allows_single_transaction(path: &Path) -> bool {
    use std::io::Read;
    let Ok(file) = std::fs::File::open(path) else {
        return true;
    };
    let mut bytes = Vec::new();
    if file.take(4 * 1024 * 1024).read_to_end(&mut bytes).is_err() {
        return true;
    }
    let text = String::from_utf8_lossy(&bytes);
    let mut previous = String::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("--") {
            continue;
        }
        for word in trimmed.split(|c: char| !c.is_ascii_alphanumeric() && c != '_') {
            if word.is_empty() {
                continue;
            }
            let upper = word.to_ascii_uppercase();
            if upper == "VACUUM"
                || matches!(
                    (previous.as_str(), upper.as_str()),
                    ("CREATE" | "DROP", "TABLESPACE" | "DATABASE")
                        | ("ALTER", "SYSTEM")
                        | ("REINDEX", "DATABASE" | "SYSTEM")
                        | ("DISCARD", "ALL")
                )
            {
                return false;
            }
            previous = upper;
        }
    }
    true
}

impl RestoreOptions {
    async fn arguments(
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
            None => {
                let single_transaction = if self.file.format != BackupFormat::Plain {
                    true
                } else {
                    let path = self.file.path.clone();
                    tokio::task::spawn_blocking(move || plain_sql_allows_single_transaction(&path))
                        .await
                        .unwrap_or(true)
                };
                if single_transaction {
                    args.push("--single-transaction".into());
                }
            }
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
            args.push("--".into());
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
    #[cfg(unix)]
    command.process_group(0);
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
    if let Some(pid) = child
        .id()
        .and_then(|pid| i32::try_from(pid).ok())
        .filter(|&pid| pid > 0)
    {
        let _ = nix::sys::signal::killpg(
            nix::unistd::Pid::from_raw(pid),
            nix::sys::signal::Signal::SIGINT,
        );
    }
    if tokio::time::timeout(Duration::from_secs(3), child.wait())
        .await
        .is_err()
    {
        #[cfg(unix)]
        if let Some(pid) = child
            .id()
            .and_then(|pid| i32::try_from(pid).ok())
            .filter(|&pid| pid > 0)
        {
            let _ = nix::sys::signal::killpg(
                nix::unistd::Pid::from_raw(pid),
                nix::sys::signal::Signal::SIGKILL,
            );
        }
        let _ = child.kill().await;
    }
    Err(AppError::message(reason))
}
