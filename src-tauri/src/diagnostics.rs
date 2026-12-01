use crate::assistant;
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    format: &'static str,
    version: u32,
    app_version: &'static str,
    revision: Option<String>,
    source_hash: Option<String>,
    modified_build: Option<bool>,
    build_mode: &'static str,
    credential_storage: &'static str,
    operating_system: &'static str,
    operating_system_version: Option<String>,
    architecture: &'static str,
    memory_gb: Option<u64>,
    local_ai_available: bool,
    local_ai_busy: bool,
    models: Vec<ModelDiagnostic>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelDiagnostic {
    id: String,
    ready: bool,
    present: bool,
    downloaded_bytes: u64,
    total_bytes: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuildIdentity {
    version: String,
    revision: String,
    source_hash: String,
    dirty: bool,
}

fn build_identity(bytes: &[u8]) -> Option<BuildIdentity> {
    if bytes.len() > 4096 {
        return None;
    }
    let value: BuildIdentity = serde_json::from_slice(bytes).ok()?;
    if value.version != env!("CARGO_PKG_VERSION")
        || value.revision.len() != 40
        || !value.revision.bytes().all(|byte| byte.is_ascii_hexdigit())
        || value.source_hash.len() != 64
        || !value
            .source_hash
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return None;
    }
    Some(value)
}

fn version_number(bytes: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(bytes).ok()?.trim();
    if text.len() > 32
        || text.is_empty()
        || !text
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return None;
    }
    Some(text.into())
}

fn report(
    identity: Option<BuildIdentity>,
    os_version: Option<String>,
    status: Option<assistant::AssistantStatus>,
) -> Diagnostics {
    let known_models = assistant::catalog();
    Diagnostics {
        format: "birdsql-diagnostics",
        version: 1,
        app_version: env!("CARGO_PKG_VERSION"),
        revision: identity.as_ref().map(|value| value.revision.clone()),
        source_hash: identity.as_ref().map(|value| value.source_hash.clone()),
        modified_build: identity.map(|value| value.dirty),
        build_mode: if cfg!(debug_assertions) {
            "development"
        } else {
            "release"
        },
        credential_storage: if cfg!(birdsql_credential_broker) {
            "signed-helper"
        } else if cfg!(debug_assertions) {
            "development-keychain"
        } else {
            "unavailable"
        },
        operating_system: std::env::consts::OS,
        operating_system_version: os_version,
        architecture: std::env::consts::ARCH,
        memory_gb: status
            .as_ref()
            .and_then(|value| (value.memory_gb > 0).then_some(value.memory_gb)),
        local_ai_available: status.is_some(),
        local_ai_busy: status.as_ref().is_some_and(|value| value.busy),
        models: known_models
            .into_iter()
            .map(|model| {
                let state = status
                    .as_ref()
                    .and_then(|value| value.models.iter().find(|value| value.model.id == model.id));
                ModelDiagnostic {
                    id: model.id,
                    ready: state.is_some_and(|value| value.ready),
                    present: state.is_some_and(|value| value.present),
                    downloaded_bytes: state.map_or(0, |value| value.downloaded.min(model.bytes)),
                    total_bytes: model.bytes,
                }
            })
            .collect(),
    }
}

async fn collect(app: &tauri::AppHandle) -> Diagnostics {
    let identity = app.path().resource_dir().ok().and_then(|directory| {
        let file = std::fs::File::open(directory.join("BirdSQL-build.json")).ok()?;
        let mut bytes = Vec::new();
        file.take(4097).read_to_end(&mut bytes).ok()?;
        build_identity(&bytes)
    });
    let os_version = if cfg!(target_os = "macos") {
        tokio::time::timeout(
            Duration::from_secs(2),
            tokio::process::Command::new("/usr/bin/sw_vers")
                .arg("-productVersion")
                .kill_on_drop(true)
                .output(),
        )
        .await
        .ok()
        .and_then(Result::ok)
        .filter(|value| value.status.success())
        .and_then(|value| version_number(&value.stdout))
    } else {
        None
    };
    report(identity, os_version, assistant::status(app).ok())
}

fn write(path: &Path, report: &Diagnostics) -> Result<(), String> {
    let parent = path.parent().ok_or("Choose a report destination.")?;
    let mut file = tempfile::Builder::new()
        .prefix(".birdsql-diagnostics-")
        .tempfile_in(parent)
        .map_err(|_| "The diagnostic report could not be created.")?;
    serde_json::to_writer_pretty(&mut file, report)
        .map_err(|_| "The diagnostic report could not be written.")?;
    file.write_all(b"\n")
        .map_err(|_| "The diagnostic report could not be written.")?;
    file.as_file()
        .sync_all()
        .map_err(|_| "The diagnostic report could not be saved.")?;
    file.persist(path)
        .map_err(|_| "The diagnostic report could not be saved.")?;
    Ok(())
}

#[tauri::command]
pub async fn support_diagnostics(app: tauri::AppHandle) -> Diagnostics {
    collect(&app).await
}

#[tauri::command]
pub async fn export_support_diagnostics(app: tauri::AppHandle) -> Result<bool, String> {
    let chooser = app.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        chooser
            .dialog()
            .file()
            .set_title("Save BirdSQL diagnostic report")
            .set_file_name("BirdSQL-diagnostics.json")
            .add_filter("Diagnostic report", &["json"])
            .blocking_save_file()
    })
    .await
    .map_err(|_| "The report destination could not be selected.")?;
    let Some(selected) = selected else {
        return Ok(false);
    };
    let path = selected
        .into_path()
        .map_err(|_| "The report destination is unavailable.")?;
    let snapshot = collect(&app).await;
    tauri::async_runtime::spawn_blocking(move || write(&path, &snapshot))
        .await
        .map_err(|_| "The diagnostic report could not be saved.")??;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metadata_only_accepts_matching_versions_and_bounded_hashes() {
        let good = serde_json::json!({"version":env!("CARGO_PKG_VERSION"), "revision":"a".repeat(40), "sourceHash":"b".repeat(64), "dirty":false});
        assert!(build_identity(&serde_json::to_vec(&good).unwrap()).is_some());
        for (key, value) in [
            ("revision", "/Users/private-secret"),
            ("sourceHash", "postgres://password@host"),
            ("version", "different"),
        ] {
            let mut bad = good.clone();
            bad[key] = value.into();
            assert!(build_identity(&serde_json::to_vec(&bad).unwrap()).is_none());
        }
        assert!(build_identity(&vec![b' '; 4097]).is_none());
        assert_eq!(version_number(b"27.0.1\n"), Some("27.0.1".into()));
        assert!(version_number(b"private-host.local").is_none());
        assert!(version_number(b"27..1").is_none());
    }

    #[test]
    fn report_excludes_model_paths_urls_errors_and_unrecognized_models() {
        let mut model = assistant::catalog().remove(0);
        let id = model.id.clone();
        model.filename = "/Users/private-secret/model.gguf".into();
        model.url = "https://private-secret?token=secret".into();
        model.label = "private-secret".into();
        let mut state = assistant::ModelStatus {
            model,
            ready: true,
            present: true,
            phase: "private-secret".into(),
            downloaded: u64::MAX,
            error: Some("private-secret SQL password".into()),
        };
        let mut unknown = state.clone();
        unknown.model.id = "private-secret".into();
        let value = report(
            None,
            None,
            Some(assistant::AssistantStatus {
                models: vec![state.clone(), unknown],
                busy: false,
                memory_gb: 32,
            }),
        );
        let bytes = serde_json::to_vec(&value).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("private-secret"));
        let first = value.models.iter().find(|model| model.id == id).unwrap();
        assert_eq!(first.downloaded_bytes, first.total_bytes);
        state.error = None;
        assert_eq!(
            serde_json::to_vec(&report(
                None,
                None,
                Some(assistant::AssistantStatus {
                    models: vec![state],
                    busy: false,
                    memory_gb: 32
                })
            ))
            .unwrap(),
            bytes
        );
    }

    #[test]
    fn export_is_atomic_private_and_does_not_follow_destination_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("report.json");
        let snapshot = report(None, None, None);
        write(&target, &snapshot).unwrap();
        let parsed: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&target).unwrap()).unwrap();
        assert_eq!(parsed["format"], "birdsql-diagnostics");
        assert_eq!(parsed.as_object().unwrap().len(), 15);
        #[cfg(unix)]
        {
            use std::os::unix::fs::{PermissionsExt, symlink};
            assert_eq!(
                std::fs::metadata(&target).unwrap().permissions().mode() & 0o777,
                0o600
            );
            let original = dir.path().join("original");
            std::fs::write(&original, "keep").unwrap();
            std::fs::remove_file(&target).unwrap();
            symlink(&original, &target).unwrap();
            write(&target, &snapshot).unwrap();
            assert_eq!(std::fs::read_to_string(original).unwrap(), "keep");
            assert!(
                !std::fs::symlink_metadata(target)
                    .unwrap()
                    .file_type()
                    .is_symlink()
            );
        }
    }
}
