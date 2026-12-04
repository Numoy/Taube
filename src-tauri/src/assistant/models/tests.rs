use super::*;

#[test]
fn readiness_requires_a_complete_model_and_matching_download_receipt() {
    let directory = tempfile::tempdir().unwrap();
    let mut model = catalog().remove(0);
    model.bytes = 3;
    model.sha256 = digest_hex(Sha256::new().chain_update(b"abc"));
    let path = directory.path().join(&model.filename);
    fs::write(&path, b"abc").unwrap();
    assert!(!ready(directory.path(), &model));
    fs::write(receipt(&path), "0".repeat(64)).unwrap();
    assert!(!ready(directory.path(), &model));
    fs::write(receipt(&path), &model.sha256).unwrap();
    assert!(ready(directory.path(), &model));
    fs::write(path, b"ab").unwrap();
    assert!(!ready(directory.path(), &model));
}

fn model_app(root: &Path) -> tauri::App<tauri::test::MockRuntime> {
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().app.app_directories_override = Some(
        tauri::utils::config::AppDirectoriesOverride::Root(root.to_owned()),
    );
    tauri::test::mock_builder()
        .manage(Assistant::default())
        .build(context)
        .unwrap()
}

fn fixture_model() -> ModelSpec {
    let mut model = catalog().remove(0);
    model.bytes = 6;
    model.sha256 = digest_hex(Sha256::new().chain_update(b"sample"));
    model
}

#[cfg(unix)]
#[test]
fn a_symlinked_model_folder_is_refused_before_changing_its_target_permissions() {
    use std::os::unix::fs::{PermissionsExt, symlink};

    let root = tempfile::tempdir().unwrap();
    let app = model_app(root.path());
    let models = directory(app.handle()).unwrap();
    assert_eq!(
        fs::metadata(&models).unwrap().permissions().mode() & 0o777,
        0o700
    );
    fs::remove_dir(&models).unwrap();
    let elsewhere = root.path().join("other-directory");
    fs::create_dir(&elsewhere).unwrap();
    fs::set_permissions(&elsewhere, fs::Permissions::from_mode(0o755)).unwrap();
    symlink(&elsewhere, models).unwrap();
    assert_eq!(
        directory(app.handle()).unwrap_err(),
        "The local model folder must be a real directory."
    );
    assert_eq!(
        fs::metadata(elsewhere).unwrap().permissions().mode() & 0o777,
        0o755
    );
}

fn streamed_response(chunks: Vec<Result<&'static [u8], std::io::Error>>) -> reqwest::Response {
    let body = reqwest::Body::wrap_stream(futures_util::stream::iter(chunks));
    tauri::http::Response::builder().body(body).unwrap().into()
}

#[tokio::test]
async fn verified_download_publishes_progress_saves_receipt_skips_redownload_and_removes() {
    use std::sync::{Arc, Mutex};
    use tauri::Listener;

    let root = tempfile::tempdir().unwrap();
    let app = model_app(root.path());
    let handle = app.handle();
    let directory = directory(handle).unwrap();
    assert!(directory.starts_with(root.path()));
    let model = fixture_model();
    let path = directory.join(&model.filename);
    let id = model.id.clone();
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorded = events.clone();
    app.listen("assistant-status", move |event| {
        let status: serde_json::Value = serde_json::from_str(event.payload()).unwrap();
        let model = status["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|model| model["id"] == id)
            .unwrap();
        recorded.lock().unwrap().push((
            model["phase"].as_str().unwrap().to_owned(),
            status["busy"].as_bool().unwrap(),
        ));
    });
    let response = streamed_response(vec![Ok(b"sam"), Ok(b"ple")]);
    download_model(
        handle,
        "console",
        "install-01",
        model.clone(),
        std::future::ready(Ok(response)),
    )
    .await
    .unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"sample");
    assert_eq!(fs::read_to_string(receipt(&path)).unwrap(), model.sha256);
    let status = status(handle).unwrap();
    let installed = status
        .models
        .iter()
        .find(|entry| entry.model.id == model.id)
        .unwrap();
    assert!(installed.present && installed.ready && !status.busy);
    assert_eq!(installed.downloaded, model.bytes);
    assert!(installed.error.is_none());
    {
        let events = events.lock().unwrap();
        assert_eq!(events.first().unwrap(), &("downloading".to_owned(), true));
        assert!(events.contains(&("verifying".to_owned(), true)));
        assert_eq!(events.last().unwrap(), &("ready".to_owned(), false));
    }
    download_model(handle, "console", "install-02", model.clone(), async {
        panic!("a verified model must not be downloaded again")
    })
    .await
    .unwrap();
    let unrelated = directory.join("unrelated");
    fs::write(&unrelated, b"keep").unwrap();
    remove(handle, "console", "remove-01", &model.id)
        .await
        .unwrap();
    assert!(!path.exists() && !receipt(&path).exists());
    assert_eq!(fs::read(unrelated).unwrap(), b"keep");
    assert_eq!(
        events.lock().unwrap().last().unwrap(),
        &("missing".to_owned(), false)
    );
}

#[tokio::test]
async fn failed_transfers_preserve_existing_weights_and_leave_no_receipt_or_partial_files() {
    let root = tempfile::tempdir().unwrap();
    let app = model_app(root.path());
    let handle = app.handle();
    let directory = directory(handle).unwrap();
    let model = fixture_model();
    let path = directory.join(&model.filename);
    fs::write(&path, b"old").unwrap();
    let wrong_length: reqwest::Response = tauri::http::Response::builder()
        .body("short")
        .unwrap()
        .into();
    let rejected: reqwest::Response = tauri::http::Response::builder()
        .status(403)
        .body("")
        .unwrap()
        .into();
    for (failure, response) in [
        ("host could not provide", rejected),
        ("size differs", wrong_length),
        (
            "exceeds its pinned size",
            streamed_response(vec![Ok(b"too long")]),
        ),
        ("checksum verification", streamed_response(vec![Ok(b"sam")])),
        (
            "checksum verification",
            streamed_response(vec![Ok(b"tamper")]),
        ),
        (
            "interrupted",
            streamed_response(vec![
                Ok(b"sam"),
                Err(std::io::Error::other("fixture transport interrupted")),
            ]),
        ),
    ] {
        let error = download_model(
            handle,
            "console",
            "install-01",
            model.clone(),
            std::future::ready(Ok(response)),
        )
        .await
        .unwrap_err();
        assert!(error.contains(failure), "{error}");
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);
        let state = status(handle).unwrap();
        let snapshot = state
            .models
            .iter()
            .find(|entry| entry.model.id == model.id)
            .unwrap();
        assert!(!state.busy && snapshot.present && !snapshot.ready);
        assert_eq!(snapshot.phase, "error");
        assert_eq!(snapshot.error.as_deref(), Some(error.as_str()));
    }
}

#[tokio::test]
async fn canceling_a_stalled_download_releases_the_job_and_permits_retry() {
    let root = tempfile::tempdir().unwrap();
    let app = model_app(root.path());
    let handle = app.handle();
    let model = fixture_model();
    let (pending, waiting) = tokio::sync::oneshot::channel();
    let request = async {
        pending.send(()).unwrap();
        std::future::pending().await
    };
    let download = download_model(handle, "console", "install-01", model.clone(), request);
    tokio::pin!(download);
    tokio::select! {
        result = &mut download => panic!("unexpected download result: {result:?}"),
        result = waiting => result.unwrap()
    }
    assert!(status(handle).unwrap().busy);
    handle.state::<Assistant>().cancel("console", "install-01");
    let error = tokio::time::timeout(Duration::from_secs(2), download)
        .await
        .unwrap()
        .unwrap_err();
    assert_eq!(error, "Download canceled.");
    let state = status(handle).unwrap();
    assert!(!state.busy);
    let snapshot = state
        .models
        .iter()
        .find(|entry| entry.model.id == model.id)
        .unwrap();
    assert!(!snapshot.present && !snapshot.ready && snapshot.error.is_none());
    assert_eq!(snapshot.phase, "missing");
    assert_eq!(fs::read_dir(directory(handle).unwrap()).unwrap().count(), 0);
    let response = streamed_response(vec![Ok(b"sample")]);
    download_model(
        handle,
        "console",
        "install-02",
        model,
        std::future::ready(Ok(response)),
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn external_weight_deletion_invalidates_cached_ready_status() {
    let root = tempfile::tempdir().unwrap();
    let app = model_app(root.path());
    let handle = app.handle();
    let model = fixture_model();
    let response = streamed_response(vec![Ok(b"sample")]);
    download_model(
        handle,
        "console",
        "install-01",
        model.clone(),
        std::future::ready(Ok(response)),
    )
    .await
    .unwrap();
    let ready = status(handle).unwrap();
    assert!(
        ready
            .models
            .iter()
            .find(|entry| entry.model.id == model.id)
            .unwrap()
            .ready
    );

    let path = directory(handle).unwrap().join(&model.filename);
    fs::remove_file(&path).unwrap();
    let refreshed = status(handle).unwrap();
    let entry = refreshed
        .models
        .iter()
        .find(|entry| entry.model.id == model.id)
        .unwrap();
    assert!(!entry.ready);
    assert!(!entry.present);
}
