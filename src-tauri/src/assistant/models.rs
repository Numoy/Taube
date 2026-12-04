use super::Assistant;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::future::Future;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, Runtime};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSpec {
    pub id: String,
    pub label: String,
    #[serde(rename = "memoryGB")]
    pub memory_gb: u64,
    pub bytes: u64,
    pub filename: String,
    pub sha256: String,
    pub url: String,
}

pub fn catalog() -> Vec<ModelSpec> {
    serde_json::from_str(include_str!("../../models/catalog.json"))
        .expect("Invalid built-in model catalog")
}

pub(super) fn model(id: &str) -> Result<ModelSpec, String> {
    catalog()
        .into_iter()
        .find(|model| model.id == id)
        .ok_or_else(|| "Choose a supported local model.".into())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    #[serde(flatten)]
    pub model: ModelSpec,
    pub present: bool,
    pub ready: bool,
    pub phase: String,
    pub downloaded: u64,
    pub error: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantStatus {
    pub models: Vec<ModelStatus>,
    pub busy: bool,
    #[serde(rename = "memoryGB")]
    pub memory_gb: u64,
}

pub(crate) fn directory<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|_| "Local model storage is unavailable.")?
        .join("local-models");
    fs::create_dir_all(&directory).map_err(|_| "Local model storage could not be created.")?;
    if !fs::symlink_metadata(&directory).is_ok_and(|metadata| metadata.file_type().is_dir()) {
        return Err("The local model folder must be a real directory.".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))
            .map_err(|_| "Local model storage permissions could not be set.")?;
    }
    Ok(directory)
}

fn present(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_file())
}

pub(super) fn digest_hex(hash: Sha256) -> String {
    hash.finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
fn receipt(path: &Path) -> PathBuf {
    path.with_extension("verified")
}
fn ready(directory: &Path, model: &ModelSpec) -> bool {
    let path = directory.join(&model.filename);
    present(&path)
        && fs::metadata(&path).is_ok_and(|m| m.len() == model.bytes)
        && present(&receipt(&path))
        && fs::metadata(receipt(&path)).is_ok_and(|metadata| metadata.len() == 64)
        && fs::read_to_string(receipt(&path)).is_ok_and(|hash| hash == model.sha256)
}

fn memory_gb() -> u64 {
    static MEMORY: OnceLock<u64> = OnceLock::new();
    *MEMORY.get_or_init(detect_memory_gb)
}

fn detect_memory_gb() -> u64 {
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("/usr/sbin/sysctl")
            .args(["-n", "hw.memsize"])
            .output()
            && output.status.success()
        {
            return String::from_utf8_lossy(&output.stdout)
                .trim()
                .parse::<u64>()
                .unwrap_or(0)
                / 1_073_741_824;
        }
    }
    0
}

pub fn status<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<AssistantStatus, String> {
    let directory = directory(app)?;
    let state = app.state::<Assistant>();
    let progress = state
        .0
        .progress
        .lock()
        .map_err(|_| "Local assistant is unavailable.")?;
    let models = catalog()
        .into_iter()
        .map(|model| {
            if let Some(snapshot) = progress.get(&model.id)
                && (!snapshot.ready || ready(&directory, &snapshot.model))
            {
                return snapshot.clone();
            }
            let ready = ready(&directory, &model);
            ModelStatus {
                present: present(&directory.join(&model.filename)),
                phase: if ready { "ready" } else { "missing" }.into(),
                downloaded: if ready { model.bytes } else { 0 },
                model,
                ready,
                error: None,
            }
        })
        .collect();
    let busy = state
        .0
        .jobs
        .lock()
        .map_err(|_| "Local assistant is unavailable.")?
        .active
        .is_some();
    Ok(AssistantStatus {
        models,
        busy,
        memory_gb: memory_gb(),
    })
}

fn progress<R: Runtime>(app: &tauri::AppHandle<R>, snapshot: ModelStatus) {
    if let Ok(mut models) = app.state::<Assistant>().0.progress.lock() {
        models.insert(snapshot.model.id.clone(), snapshot);
    }
    if let Ok(status) = status(app) {
        let _ = app.emit("assistant-status", status);
    }
}

pub async fn download<R: Runtime>(
    app: tauri::AppHandle<R>,
    owner: String,
    id: String,
    model_id: String,
) -> Result<(), String> {
    let model = model(&model_id)?;
    let request = fetch_model(model.url.clone());
    download_model(&app, &owner, &id, model, request).await
}

async fn fetch_model(url: String) -> Result<reqwest::Response, String> {
    reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(3600))
        .build()
        .map_err(|_| "The model download client could not start.")?
        .get(url)
        .send()
        .await
        .map_err(|_| {
            "The model download could not connect. Check your connection and retry.".into()
        })
}

async fn download_model<R: Runtime>(
    app: &tauri::AppHandle<R>,
    owner: &str,
    id: &str,
    model: ModelSpec,
    request: impl Future<Output = Result<reqwest::Response, String>>,
) -> Result<(), String> {
    let directory = directory(app)?;
    let state = app.state::<Assistant>();
    let job = state
        .acquire(owner, id, false)
        .await?
        .ok_or("The assistant is busy.")?;
    if ready(&directory, &model) {
        return Ok(());
    }
    let mut snapshot = ModelStatus {
        model: model.clone(),
        present: false,
        ready: false,
        phase: "downloading".into(),
        downloaded: 0,
        error: None,
    };
    progress(app, snapshot.clone());
    let result = async {
        job.cancellation.check()?;
        let response = request
            .await?
            .error_for_status()
            .map_err(|_| "The model host could not provide the download. Try again later.")?;
        if response
            .content_length()
            .is_some_and(|bytes| bytes != model.bytes)
        {
            return Err("The model download size differs from the pinned release.".into());
        }
        let directory_for_temp = directory.clone();
        let temporary = tokio::task::spawn_blocking(move || {
            tempfile::NamedTempFile::new_in(&directory_for_temp)
                .map_err(|_| "The model download could not create a temporary file.".to_string())
        })
        .await
        .map_err(|_| "The model download could not create a temporary file.".to_string())??;
        let mut file_state = Some((temporary, Sha256::new()));
        let mut stream = response.bytes_stream();
        let mut emitted = Instant::now();
        while let Some(chunk) = stream.next().await {
            job.cancellation.check()?;
            let chunk =
                chunk.map_err(|_| "The model download was interrupted. Retry the download.")?;
            snapshot.downloaded += chunk.len() as u64;
            if snapshot.downloaded > model.bytes {
                return Err("The model download exceeds its pinned size.".into());
            }
            let (mut temp, mut hash) = file_state
                .take()
                .ok_or_else(|| "The model download state was lost.".to_string())?;
            let written = tokio::task::spawn_blocking(move || -> Result<_, String> {
                temp.write_all(&chunk).map_err(|_| {
                    "The model could not be written. Check available disk space and retry."
                        .to_string()
                })?;
                hash.update(&chunk);
                Ok((temp, hash))
            })
            .await
            .map_err(|_| "The model download was interrupted. Retry the download.")??;
            file_state = Some(written);
            if emitted.elapsed() >= Duration::from_millis(150) {
                progress(app, snapshot.clone());
                emitted = Instant::now();
            }
        }
        job.cancellation.check()?;
        snapshot.phase = "verifying".into();
        progress(app, snapshot.clone());
        let (temporary, hash) = file_state
            .take()
            .ok_or_else(|| "The model download state was lost.".to_string())?;
        let downloaded = snapshot.downloaded;
        let expected_bytes = model.bytes;
        let expected_sha256 = model.sha256.clone();
        let target_directory = directory.clone();
        let filename = model.filename.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            if downloaded != expected_bytes || digest_hex(hash) != expected_sha256 {
                return Err(
                    "The downloaded model failed checksum verification. Retry the download.".into(),
                );
            }
            temporary
                .as_file()
                .sync_all()
                .map_err(|_| "The model download could not be saved.")?;
            temporary
                .persist(target_directory.join(&filename))
                .map_err(|_| "The verified model could not be installed.")?;
            let mut verification = tempfile::NamedTempFile::new_in(&target_directory)
                .map_err(|_| "The model verification record could not be created.")?;
            verification
                .write_all(expected_sha256.as_bytes())
                .map_err(|_| "The model verification record could not be written.")?;
            verification
                .as_file()
                .sync_all()
                .map_err(|_| "The model verification record could not be saved.")?;
            verification
                .persist(receipt(&target_directory.join(&filename)))
                .map_err(|_| "The model verification record could not be installed.")?;
            Ok(())
        })
        .await
        .map_err(|_| "The downloaded model could not be verified.")??;
        Ok::<_, String>(())
    };
    let result = tokio::select! { result = result => result, () = job.cancellation.wake.notified() => Err("Download canceled.".into()) };
    snapshot.present = present(&directory.join(&model.filename));
    snapshot.ready = ready(&directory, &model);
    snapshot.phase = if snapshot.ready {
        "ready"
    } else if job.cancellation.stopped() {
        "missing"
    } else {
        "error"
    }
    .into();
    snapshot.error = result
        .as_ref()
        .err()
        .filter(|_| !job.cancellation.stopped())
        .cloned();
    drop(job);
    progress(app, snapshot);
    result
}

pub async fn remove<R: Runtime>(
    app: &tauri::AppHandle<R>,
    owner: &str,
    id: &str,
    model_id: &str,
) -> Result<(), String> {
    let model = model(model_id)?;
    let state = app.state::<Assistant>();
    let job = state
        .acquire(owner, id, false)
        .await?
        .ok_or("The assistant is busy.")?;
    crate::local_inference::unload();
    let directory = directory(app)?;
    for path in [
        directory.join(&model.filename),
        receipt(&directory.join(&model.filename)),
    ] {
        if present(&path) {
            fs::remove_file(path).map_err(|_| "The local model could not be removed.")?;
        }
    }
    state
        .0
        .progress
        .lock()
        .map_err(|_| "Local assistant is unavailable.")?
        .remove(model_id);
    drop(job);
    if let Ok(value) = status(app) {
        let _ = app.emit("assistant-status", value);
    }
    Ok(())
}

pub fn verify_model(
    path: &Path,
    model: &ModelSpec,
    canceled: impl Fn() -> bool,
) -> Result<(), String> {
    if !present(path)
        || fs::metadata(path)
            .map_err(|_| "Download the model first.")?
            .len()
            != model.bytes
    {
        return Err("Download and verify the model before generating queries.".into());
    }
    let mut file = fs::File::open(path).map_err(|_| "The local model could not be read.")?;
    let mut buffer = vec![0; 8 * 1024 * 1024];
    let mut hash = Sha256::new();
    loop {
        if canceled() {
            return Err("Generation canceled.".into());
        }
        let read = file
            .read(&mut buffer)
            .map_err(|_| "The local model could not be verified.")?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
    }
    if digest_hex(hash) != model.sha256 {
        return Err("The local model checksum changed. Remove it and download it again.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
