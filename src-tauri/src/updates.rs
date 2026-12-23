use flate2::read::GzDecoder;
use serde::Serialize;
use std::collections::BTreeSet;
use std::io::Read;
use std::path::{Component, Path};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const MAX_DOWNLOAD: u64 = 128 * 1024 * 1024;
const MAX_EXPANDED: u64 = 512 * 1024 * 1024;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(150);

struct DownloadProgressThrottle {
    downloaded: u64,
    total: Option<u64>,
    last_emit: Option<Instant>,
}

impl DownloadProgressThrottle {
    fn new() -> Self {
        Self {
            downloaded: 0,
            total: None,
            last_emit: None,
        }
    }

    fn record(
        &mut self,
        chunk: usize,
        total: Option<u64>,
        now: Instant,
    ) -> (Option<(u64, Option<u64>)>, bool) {
        self.downloaded = self.downloaded.saturating_add(chunk as u64);
        self.total = total;
        let over_limit =
            self.downloaded > MAX_DOWNLOAD || total.is_some_and(|size| size > MAX_DOWNLOAD);
        let should_emit = match self.last_emit {
            None => true,
            Some(previous) => now.saturating_duration_since(previous) >= PROGRESS_EMIT_INTERVAL,
        };
        let update = if should_emit {
            self.last_emit = Some(now);
            Some((self.downloaded, self.total))
        } else {
            None
        };
        (update, over_limit)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub revision: u64,
    pub phase: &'static str,
    pub current_version: String,
    pub available_version: Option<String>,
    pub notes: Option<String>,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub error: Option<String>,
    pub enabled: bool,
}

impl Default for UpdateStatus {
    fn default() -> Self {
        Self {
            revision: 0,
            phase: "idle",
            current_version: env!("CARGO_PKG_VERSION").into(),
            available_version: None,
            notes: None,
            downloaded: 0,
            total: None,
            error: None,
            enabled: cfg!(all(target_os = "macos", taube_credential_broker))
                && option_env!("TAUBE_DISTRIBUTION_SIGNER").is_some(),
        }
    }
}

struct Package {
    update: Update,
    bytes: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct Updates {
    status: Mutex<UpdateStatus>,
    package: tokio::sync::Mutex<Option<Package>>,
    last_check: Mutex<Option<Instant>>,
    pub installing: AtomicBool,
    relaunch_on_exit: AtomicBool,
}

pub fn relaunch_on_exit<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    relaunch::run_pending(
        &app.state::<Updates>().relaunch_on_exit,
        std::env::current_exe().ok().as_deref(),
        app.env().args_os.iter().skip(1).cloned(),
        Path::new(relaunch::SHELL),
        Path::new(relaunch::LSREGISTER),
        Path::new(relaunch::OPEN),
        std::process::id(),
        || tauri::process::restart(&app.env()),
    );
}

pub fn status(app: &tauri::AppHandle<impl tauri::Runtime>) -> UpdateStatus {
    app.state::<Updates>()
        .status
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default()
}

fn publish(app: &tauri::AppHandle<impl tauri::Runtime>, change: impl FnOnce(&mut UpdateStatus)) {
    let state = app.state::<Updates>();
    if let Ok(mut value) = state.status.lock() {
        change(&mut value);
        value.revision = value.revision.wrapping_add(1);
        let snapshot = value.clone();
        drop(value);
        let _ = app.emit("update-status", snapshot);
    }
}

fn failure(app: &tauri::AppHandle<impl tauri::Runtime>, message: &str, ready: bool) -> String {
    publish(app, |s| {
        s.phase = if ready { "ready" } else { "error" };
        s.error = Some(message.into());
    });
    message.into()
}

pub async fn check(app: tauri::AppHandle, automatic: bool) -> Result<UpdateStatus, String> {
    check_for_release(&app, automatic, async {
        app.updater_builder()
            .timeout(Duration::from_secs(30))
            .configure_client(|client| client.https_only(true))
            .build()?
            .check()
            .await
    })
    .await
}

async fn check_for_release(
    app: &tauri::AppHandle<impl tauri::Runtime>,
    automatic: bool,
    lookup: impl Future<Output = tauri_plugin_updater::Result<Option<Update>>>,
) -> Result<UpdateStatus, String> {
    if !status(app).enabled {
        return Ok(status(app));
    }
    let state = app.state::<Updates>();
    let Ok(mut package) = state.package.try_lock() else {
        return Ok(status(app));
    };
    if matches!(status(app).phase, "ready" | "preparing" | "installing") {
        return Ok(status(app));
    }
    if let Ok(previous) = state.last_check.lock()
        && automatic
        && previous.is_some_and(|time| time.elapsed() < Duration::from_secs(6 * 60 * 60))
    {
        return Ok(status(app));
    }
    publish(app, |s| {
        s.phase = "checking";
        s.error = None;
    });
    match lookup.await {
        Ok(Some(mut update)) => {
            if let Ok(mut previous) = state.last_check.lock() {
                *previous = Some(Instant::now());
            }
            if !secure_url(&update.download_url) {
                return Err(failure(
                    app,
                    "The update service returned an unsafe download address.",
                    false,
                ));
            }
            update.timeout = Some(Duration::from_secs(5 * 60));
            publish(app, |s| {
                s.phase = "available";
                s.available_version = Some(update.version.clone());
                s.notes = update
                    .body
                    .as_ref()
                    .map(|notes| notes.chars().take(16_384).collect());
                s.downloaded = 0;
                s.total = None;
            });
            *package = Some(Package {
                update,
                bytes: None,
            });
        }
        Ok(None) => {
            if let Ok(mut previous) = state.last_check.lock() {
                *previous = Some(Instant::now());
            }
            *package = None;
            publish(app, |s| {
                s.phase = "current";
                s.available_version = None;
                s.notes = None;
            });
        }
        Err(error) => {
            eprintln!("Taube update check failed: {error}");
            return Err(failure(
                app,
                "Could not check for updates. Try again later.",
                false,
            ));
        }
    }
    Ok(status(app))
}

fn secure_url(url: &url::Url) -> bool {
    url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
}

pub async fn download(app: tauri::AppHandle<impl tauri::Runtime>) -> Result<UpdateStatus, String> {
    let state = app.state::<Updates>();
    let mut guard = state
        .package
        .try_lock()
        .map_err(|_| "An update operation is already in progress.")?;
    let package = guard
        .as_mut()
        .ok_or("Check for updates before downloading.")?;
    if matches!(status(&app).phase, "ready" | "preparing" | "installing") {
        return Ok(status(&app));
    }
    publish(&app, |s| {
        s.phase = "downloading";
        s.downloaded = 0;
        s.total = None;
        s.error = None;
    });
    let stop = Arc::new(tokio::sync::Notify::new());
    let limit = stop.clone();
    let progress_app = app.clone();
    let tracker = Arc::new(Mutex::new(DownloadProgressThrottle::new()));
    let operation = package.update.download(
        move |chunk, total| {
            handle_download_progress(
                &tracker,
                &limit,
                &progress_app,
                chunk,
                total,
                Instant::now(),
            );
        },
        || {},
    );
    let bytes = tokio::select! {
        result = operation => result.map_err(|error| {
            eprintln!("Taube update download/signature verification failed: {error}");
            failure(&app, "The update could not be downloaded or its signature could not be verified. Your current version is unchanged.", false)
        })?,
        () = stop.notified() => return Err(failure(&app, "The update exceeds the supported download size.", false)),
    };
    if bytes.len() as u64 > MAX_DOWNLOAD {
        return Err(failure(
            &app,
            "The update exceeds the supported download size.",
            false,
        ));
    }
    let version = package.update.version.clone();
    let checked = tauri::async_runtime::spawn_blocking(move || {
        verify_release_archive(&bytes, &version)?;
        Ok::<_, String>(bytes)
    })
    .await
    .map_err(|_| failure(&app, "The update could not be validated.", false))?;
    package.bytes = Some(checked.map_err(|error| {
        eprintln!("Taube update package validation failed: {error}");
        failure(&app, "The update did not pass Taube's application and credential-helper checks. Your current version is unchanged.", false)
    })?);
    publish(&app, |s| {
        s.phase = "ready";
    });
    Ok(status(&app))
}

fn handle_download_progress<R: tauri::Runtime>(
    tracker: &Mutex<DownloadProgressThrottle>,
    limit: &tokio::sync::Notify,
    app: &tauri::AppHandle<R>,
    chunk: usize,
    total: Option<u64>,
    now: Instant,
) {
    let update = tracker.lock().ok().and_then(|mut throttle| {
        let (update, over_limit) = throttle.record(chunk, total, now);
        if over_limit {
            limit.notify_one();
        }
        update
    });
    if let Some((downloaded, total)) = update {
        publish(app, |s| {
            s.downloaded = downloaded;
            s.total = total;
        });
    }
}

pub fn prepare(app: &tauri::AppHandle<impl tauri::Runtime>) -> Result<(), String> {
    let state = app.state::<Updates>();
    let mut current = state
        .status
        .lock()
        .map_err(|_| "The update status is unavailable.".to_string())?;
    if current.phase != "ready" {
        return Err("Download and verify the update before installing it.".into());
    }
    let executable =
        std::env::current_exe().map_err(|_| "The running application path is unavailable.")?;
    if executable != Path::new("/Applications/Taube.app/Contents/MacOS/taube") {
        return Err("Move Taube into Applications, quit it, then reopen it from Applications before installing updates.".into());
    }
    current.phase = "preparing";
    current.error = None;
    current.revision = current.revision.wrapping_add(1);
    let snapshot = current.clone();
    drop(current);
    let _ = app.emit("update-status", snapshot);
    Ok(())
}

pub fn cancel(app: &tauri::AppHandle<impl tauri::Runtime>) {
    failure(
        app,
        "Installation canceled. Finish open operations, commit or roll back transactions, then try Restart and Install again.",
        true,
    );
}

pub fn install_and_restart<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let app = app.clone();
    let state = app.state::<Updates>();
    if state.installing.swap(true, Ordering::SeqCst) {
        return;
    }
    publish(&app, |s| {
        s.phase = "installing";
    });
    tauri::async_runtime::spawn(async move {
        let state = app.state::<Updates>();
        let package = state.package.lock().await.take();
        let Some(package) = package else {
            state.installing.store(false, Ordering::SeqCst);
            failure(
                &app,
                "The downloaded update is unavailable. Check for updates again.",
                false,
            );
            let _ = app.emit("workspace-quit-cancelled", ());
            return;
        };
        let result = tauri::async_runtime::spawn_blocking(move || {
            let result = package
                .bytes
                .as_ref()
                .ok_or_else(|| "The downloaded update is unavailable.".to_string())
                .and_then(|bytes| {
                    package
                        .update
                        .install(bytes)
                        .map_err(|error| error.to_string())
                });
            (package, result)
        })
        .await;
        match complete_install(&app, result.ok(), std::env::current_exe().ok().as_deref()).await {
            Some(RelaunchAction::Exit) => app.exit(0),
            Some(RelaunchAction::Restart) => app.restart(),
            None => {}
        }
    });
}

#[derive(Debug, PartialEq, Eq)]
enum RelaunchAction {
    Exit,
    Restart,
}

async fn complete_install<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    result: Option<(Package, Result<(), String>)>,
    executable: Option<&Path>,
) -> Option<RelaunchAction> {
    let state = app.state::<Updates>();
    match result {
        Some((_, Ok(()))) => Some(if relaunch::schedule(&state.relaunch_on_exit, executable) {
            RelaunchAction::Exit
        } else {
            RelaunchAction::Restart
        }),
        other => {
            let mut retained = false;
            if let Some((package, Err(error))) = other {
                eprintln!("Taube update installation failed: {error}");
                *state.package.lock().await = Some(package);
                retained = true;
            }
            state.installing.store(false, Ordering::SeqCst);
            failure(
                app,
                "The update could not be installed. Your project remains open; try again or install the DMG manually.",
                retained,
            );
            let _ = app.emit("workspace-quit-cancelled", ());
            None
        }
    }
}

fn unpack_archive(bytes: &[u8], directory: &Path) -> Result<(), String> {
    let mut limited = GzDecoder::new(bytes).take(MAX_EXPANDED + 1);
    let mut archive = tar::Archive::new(&mut limited);
    let mut seen = BTreeSet::new();
    let mut total = 0u64;
    for entry in archive.entries().map_err(|_| "Invalid update archive.")? {
        let mut entry = entry.map_err(|_| "Invalid update archive entry.")?;
        let path = entry
            .path()
            .map_err(|_| "Invalid update archive path.")?
            .into_owned();
        if path.components().next() != Some(Component::Normal("Taube.app".as_ref()))
            || path
                .components()
                .any(|part| !matches!(part, Component::Normal(_)))
            || !seen.insert(path)
            || seen.len() > 10_000
            || !(entry.header().entry_type().is_file() || entry.header().entry_type().is_dir())
            || entry
                .header()
                .mode()
                .map_err(|_| "Invalid update permissions.")?
                & 0o7022
                != 0
        {
            return Err("The update archive has unsupported paths, links or permissions.".into());
        }
        total = total
            .checked_add(entry.size())
            .ok_or("Update archive size overflow.")?;
        if total > MAX_EXPANDED {
            return Err("The expanded update is too large.".into());
        }
        if !entry
            .unpack_in(directory)
            .map_err(|_| "The update could not be extracted.")?
        {
            return Err("The update archive escapes its application folder.".into());
        }
    }
    if limited.limit() == 0 {
        return Err("The expanded update is too large.".into());
    }
    Ok(())
}

fn run_command_with_timeout(
    command: &mut Command,
    limit: Duration,
    failure_message: &str,
) -> Result<std::process::Output, String> {
    let mut child = command
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|_| failure_message.to_string())?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let deadline = Instant::now() + limit;
    std::thread::scope(|scope| {
        let out_handle = scope.spawn(move || {
            let mut buffer = Vec::new();
            if let Some(pipe) = stdout {
                let _ = pipe.take(1_048_576).read_to_end(&mut buffer);
            }
            buffer
        });
        let err_handle = scope.spawn(move || {
            let mut buffer = Vec::new();
            if let Some(pipe) = stderr {
                let _ = pipe.take(1_048_576).read_to_end(&mut buffer);
            }
            buffer
        });
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Ok(None) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("{failure_message} (timed out)"));
                }
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(failure_message.to_string());
                }
            }
        };
        Ok(std::process::Output {
            status,
            stdout: out_handle.join().unwrap_or_default(),
            stderr: err_handle.join().unwrap_or_default(),
        })
    })
}

#[cfg(taube_credential_broker)]
fn verify_release_archive(bytes: &[u8], version: &str) -> Result<(), String> {
    let signer = option_env!("TAUBE_DISTRIBUTION_SIGNER")
        .ok_or("This build cannot install public updates.")?;
    verify_archive(
        bytes,
        version,
        signer,
        include_bytes!(concat!(env!("OUT_DIR"), "/taube-credentials")),
    )
}

#[cfg(not(taube_credential_broker))]
fn verify_release_archive(_bytes: &[u8], _version: &str) -> Result<(), String> {
    Err("This build does not contain the public credential helper.".into())
}

pub fn verify_archive(
    bytes: &[u8],
    version: &str,
    signer: &str,
    expected_helper: &[u8],
) -> Result<(), String> {
    if signer.len() != 40
        || !signer.bytes().all(|b| b.is_ascii_hexdigit())
        || expected_helper.is_empty()
    {
        return Err("Invalid update signing policy.".into());
    }
    let directory =
        tempfile::tempdir().map_err(|_| "Cannot create the update verification folder.")?;
    unpack_archive(bytes, directory.path())?;
    let app = directory.path().join("Taube.app");
    let helper = app.join("Contents/Helpers/taube-credentials");
    let mut actual = Vec::new();
    std::fs::File::open(&helper)
        .map_err(|_| "The update is missing its credential helper.")?
        .take(expected_helper.len() as u64 + 1)
        .read_to_end(&mut actual)
        .map_err(|_| "The update helper could not be read.")?;
    if actual != expected_helper {
        return Err("The update changed the frozen credential helper.".into());
    }
    for (key, expected) in [
        ("CFBundleIdentifier", "local.taube.postgres"),
        ("CFBundleExecutable", "taube"),
        ("CFBundleShortVersionString", version),
    ] {
        let mut cmd = Command::new("/usr/libexec/PlistBuddy");
        cmd.args(["-c", &format!("Print :{key}")])
            .arg(app.join("Contents/Info.plist"));
        let value = run_command_with_timeout(
            &mut cmd,
            Duration::from_secs(30),
            "The update metadata could not be read.",
        )?;
        if !value.status.success() || String::from_utf8_lossy(&value.stdout).trim() != expected {
            return Err(
                "The update application identity or version differs from its signed release."
                    .into(),
            );
        }
    }
    let requirement = format!(
        "=identifier \"local.taube.postgres\" and anchor apple generic and certificate leaf = H\"{signer}\""
    );
    for (command, args) in [
        (
            "/usr/bin/codesign",
            vec!["--verify", "--deep", "--strict", "-R", requirement.as_str()],
        ),
        ("/usr/sbin/spctl", vec!["--assess", "--type", "execute"]),
    ] {
        let mut cmd = Command::new(command);
        cmd.args(args).arg(&app);
        let result = run_command_with_timeout(
            &mut cmd,
            Duration::from_secs(60),
            "The update application signature could not be checked.",
        )?;
        if !result.status.success() {
            return Err(
                "The update is not accepted as the expected notarized Taube application.".into(),
            );
        }
    }
    Ok(())
}

mod relaunch;

#[cfg(test)]
mod offline_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};

    fn archive(path: &str, kind: tar::EntryType, mode: u32, duplicate: bool) -> Vec<u8> {
        let mut builder = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
        for _ in 0..if duplicate { 2 } else { 1 } {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(kind);
            header.set_mode(mode);
            header.set_size(0);
            header.set_cksum();
            builder.append_data(&mut header, path, &[][..]).unwrap();
        }
        builder.into_inner().unwrap().finish().unwrap()
    }

    #[test]
    fn downloaded_archives_cannot_replace_foreign_paths_links_or_privileged_files() {
        for bytes in [
            archive("Other.app/file", tar::EntryType::Regular, 0o644, false),
            archive("Taube.app/link", tar::EntryType::Symlink, 0o777, false),
            archive("Taube.app/file", tar::EntryType::Regular, 0o4755, false),
            archive("Taube.app/file", tar::EntryType::Regular, 0o644, true),
            b"invalid gzip".to_vec(),
        ] {
            let directory = tempfile::tempdir().unwrap();
            assert!(unpack_archive(&bytes, directory.path()).is_err());
        }
        let directory = tempfile::tempdir().unwrap();
        unpack_archive(
            &archive("Taube.app/file", tar::EntryType::Regular, 0o644, false),
            directory.path(),
        )
        .unwrap();
        assert!(directory.path().join("Taube.app/file").is_file());
    }

    #[test]
    fn update_downloads_require_https_without_embedded_credentials() {
        for url in [
            "http://example.com/update",
            "https://user:password@example.com/update",
            "file:///tmp/update",
            "https://example.com/update#fragment",
        ] {
            assert!(!secure_url(&url.parse().unwrap()));
        }
        assert!(secure_url(
            &"https://example.com/releases/Taube.app.tar.gz"
                .parse()
                .unwrap()
        ));
    }

    #[test]
    fn download_progress_throttle_coalesces_frequent_chunks() {
        let mut throttle = DownloadProgressThrottle::new();
        let start = Instant::now();
        assert_eq!(
            throttle.record(100, Some(1000), start),
            (Some((100, Some(1000))), false)
        );
        assert_eq!(
            throttle.record(200, Some(1000), start + Duration::from_millis(50)),
            (None, false)
        );
        assert_eq!(
            throttle.record(300, Some(1000), start + PROGRESS_EMIT_INTERVAL),
            (Some((600, Some(1000))), false)
        );
        assert!(
            throttle
                .record(
                    0,
                    Some(MAX_DOWNLOAD + 1),
                    start + PROGRESS_EMIT_INTERVAL * 2
                )
                .1
        );
    }

    #[tokio::test]
    async fn handle_download_progress_publishes_updates_and_signals_limit() {
        let context = tauri::test::mock_context(tauri::test::noop_assets());
        let app = tauri::test::mock_builder()
            .manage(Updates::default())
            .build(context)
            .unwrap();
        let tracker = Mutex::new(DownloadProgressThrottle::new());
        let limit = tokio::sync::Notify::new();
        let start = Instant::now();
        handle_download_progress(&tracker, &limit, app.handle(), 256, Some(1024), start);
        let status = app.state::<Updates>().status.lock().unwrap().clone();
        assert_eq!(status.downloaded, 256);
        assert_eq!(status.total, Some(1024));
        assert_eq!(status.revision, 1);

        let notified = limit.notified();
        handle_download_progress(
            &tracker,
            &limit,
            app.handle(),
            0,
            Some(MAX_DOWNLOAD + 1),
            start + PROGRESS_EMIT_INTERVAL,
        );
        notified.await;
    }
}
