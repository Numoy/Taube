use super::*;
use flate2::{Compression, write::GzEncoder};
use serde_json::json;
use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};

struct Fixture {
    app: tauri::App<MockRuntime>,
    directory: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let mut context = mock_context(noop_assets());
        context.config_mut().app.app_directories_override = Some(
            tauri::utils::config::AppDirectoriesOverride::Root(directory.path().to_owned()),
        );
        context.config_mut().plugins.0.insert(
            "updater".into(),
            json!({
                "pubkey": "fixture",
                "endpoints": ["https://updates.invalid/latest.json"],
                "requireSignedVersion": true
            }),
        );
        let app = mock_builder()
            .manage(Updates::default())
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        app.state::<Updates>().status.lock().unwrap().enabled = true;
        Self { app, directory }
    }

    fn updater(&self) -> tauri_plugin_updater::Updater {
        self.app
            .updater_builder()
            .executable_path(
                self.directory
                    .path()
                    .join("Test.app/Contents/MacOS/fixture"),
            )
            .target("darwin-aarch64")
            .no_proxy()
            .configure_client(|client| client.user_agent("\n"))
            .build()
            .unwrap()
    }

    fn release(&self, address: &str, notes: &str) -> Update {
        self.updater()
            .restore_update(json!({
                "version": "9.2.1",
                "notes": notes,
                "platforms": { "darwin-aarch64": { "url": address, "signature": "fixture" } }
            }))
            .unwrap()
            .unwrap()
    }
}

async fn unexpected_lookup() -> tauri_plugin_updater::Result<Option<Update>> {
    panic!("a skipped check must never poll the release lookup")
}

#[tokio::test]
async fn newer_release_resets_progress_and_an_up_to_date_response_clears_it() {
    let fixture = Fixture::new();
    let app = fixture.app.handle();
    let state = app.state::<Updates>();
    {
        let mut status = state.status.lock().unwrap();
        status.downloaded = 42;
        status.total = Some(123);
        status.error = Some("old failure".into());
    }
    let notes = "é".repeat(17_000);
    let update = fixture.release("https://updates.invalid/release", &notes);
    let available = check_for_release(app, true, async {
        assert_eq!(status(app).phase, "checking");
        assert!(status(app).error.is_none());
        Ok(Some(update))
    })
    .await
    .unwrap();
    assert_eq!(available.revision, 2);
    assert_eq!(available.phase, "available");
    assert_eq!(available.available_version.as_deref(), Some("9.2.1"));
    assert_eq!(available.notes.unwrap(), "é".repeat(16_384));
    assert_eq!((available.downloaded, available.total), (0, None));
    {
        let package = state.package.lock().await;
        let package = package.as_ref().unwrap();
        assert_eq!(package.update.timeout, Some(Duration::from_secs(300)));
        assert!(package.bytes.is_none());
    }
    let throttled = check_for_release(app, true, unexpected_lookup())
        .await
        .unwrap();
    assert_eq!(throttled.revision, available.revision);
    let current = check_for_release(app, false, async {
        fixture
            .updater()
            .restore_update(json!({"version":"0.0.0","platforms":{}}))
    })
    .await
    .unwrap();
    assert_eq!(current.revision, 4);
    assert_eq!(current.phase, "current");
    assert!(current.available_version.is_none() && current.notes.is_none());
    assert!(state.package.lock().await.is_none());
}

#[tokio::test]
async fn disabled_busy_and_installing_checks_never_query_the_release_service() {
    let fixture = Fixture::new();
    let app = fixture.app.handle();
    let state = app.state::<Updates>();
    state.status.lock().unwrap().enabled = false;
    let disabled = check_for_release(app, false, unexpected_lookup())
        .await
        .unwrap();
    assert!(!disabled.enabled);
    assert_eq!(disabled.revision, 0);
    state.status.lock().unwrap().enabled = true;
    {
        let _guard = state.package.lock().await;
        let busy = check_for_release(app, true, unexpected_lookup())
            .await
            .unwrap();
        assert_eq!(busy.phase, "idle");
        assert!(state.last_check.lock().unwrap().is_none());
    }
    for phase in ["ready", "preparing", "installing"] {
        state.status.lock().unwrap().phase = phase;
        let skipped = check_for_release(app, false, unexpected_lookup())
            .await
            .unwrap();
        assert_eq!(skipped.phase, phase);
        assert_eq!(skipped.revision, 0);
    }
    state.status.lock().unwrap().phase = "current";
    *state.last_check.lock().unwrap() = Some(Instant::now() - Duration::from_secs(7 * 3600));
    let checked = check_for_release(app, true, async { Ok(None) })
        .await
        .unwrap();
    assert_eq!(checked.revision, 2);
}

#[tokio::test]
async fn invalid_release_addresses_and_invalid_manifests_report_actionable_errors() {
    let fixture = Fixture::new();
    let app = fixture.app.handle();
    let invalid = fixture.release("http://updates.invalid/release", "fixture");
    let message = check_for_release(app, false, async { Ok(Some(invalid)) })
        .await
        .err()
        .unwrap();
    assert_eq!(
        message,
        "The update service returned an unsafe download address."
    );
    assert_eq!(status(app).phase, "error");
    assert_eq!(status(app).error.as_deref(), Some(message.as_str()));
    assert!(app.state::<Updates>().package.lock().await.is_none());
    let message = check_for_release(app, false, async {
        fixture
            .updater()
            .restore_update(json!({"version":"bad_fixture_version"}))
    })
    .await
    .err()
    .unwrap();
    assert_eq!(message, "Could not check for updates. Try again later.");
    assert_eq!(status(app).error.as_deref(), Some(message.as_str()));
    assert_eq!(status(app).revision, 4);
}

#[tokio::test]
async fn downloading_requires_a_package_and_keeps_unverified_bytes_out_of_the_installer() {
    let fixture = Fixture::new();
    let app = fixture.app.handle();
    let state = app.state::<Updates>();
    assert_eq!(
        download(app.clone()).await.err().as_deref(),
        Some("Check for updates before downloading.")
    );
    {
        let _guard = state.package.lock().await;
        assert_eq!(
            download(app.clone()).await.err().as_deref(),
            Some("An update operation is already in progress.")
        );
    }
    assert_eq!(
        prepare(app).err().as_deref(),
        Some("Download and verify the update before installing it.")
    );
    let release = fixture.release("https://updates.invalid/release", "fixture");
    check_for_release(app, false, async { Ok(Some(release)) })
        .await
        .unwrap();
    let message = download(app.clone()).await.err().unwrap();
    assert!(message.contains("could not be downloaded or its signature could not be verified"));
    assert_eq!(status(app).phase, "error");
    assert_eq!(status(app).revision, 4);
    assert_eq!(status(app).error.as_deref(), Some(message.as_str()));
    assert!(state.package.lock().await.as_ref().unwrap().bytes.is_none());
    assert!(prepare(app).is_err());
}

#[tokio::test]
async fn prepared_downloads_survive_a_cancel_and_cannot_install_from_the_test_executable() {
    let fixture = Fixture::new();
    let app = fixture.app.handle();
    let state = app.state::<Updates>();
    let update = fixture.release("https://updates.invalid/release", "fixture");
    *state.package.lock().await = Some(Package {
        update,
        bytes: Some(b"fixture".to_vec()),
    });
    for phase in ["ready", "preparing", "installing"] {
        state.status.lock().unwrap().phase = phase;
        let unchanged = download(app.clone()).await.unwrap();
        assert_eq!(unchanged.phase, phase);
        assert_eq!(unchanged.revision, 0);
    }
    cancel(app);
    let retry = status(app);
    assert_eq!(retry.phase, "ready");
    assert!(retry.error.unwrap().contains("Installation canceled"));
    assert_eq!(retry.revision, 1);
    assert!(
        prepare(app)
            .unwrap_err()
            .contains("Move Taube into Applications")
    );
    assert_eq!(
        state
            .package
            .lock()
            .await
            .as_ref()
            .unwrap()
            .bytes
            .as_deref(),
        Some(b"fixture".as_slice())
    );
}

const HELPER: &str = "Taube.app/Contents/Helpers/taube-credentials";
const PLIST: &str = "Taube.app/Contents/Info.plist";

fn bundle(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut archive = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
    for &(path, bytes) in entries {
        let mut header = tar::Header::new_gnu();
        header.set_mode(0o644);
        header.set_size(bytes.len() as u64);
        header.set_cksum();
        archive.append_data(&mut header, path, bytes).unwrap();
    }
    archive.into_inner().unwrap().finish().unwrap()
}

#[test]
fn archive_verification_requires_a_valid_policy_and_the_exact_frozen_helper() {
    let signer = "0".repeat(40);
    let helper = b"fixture-helper";
    let invalid_hex = "x".repeat(40);
    for (identity, expected) in [
        ("short", helper.as_slice()),
        (invalid_hex.as_str(), helper),
        (&signer, b""),
    ] {
        assert_eq!(
            verify_archive(b"", "1.0.0", identity, expected).unwrap_err(),
            "Invalid update signing policy."
        );
    }
    assert_eq!(
        verify_archive(&bundle(&[(PLIST, b"fixture")]), "1.0.0", &signer, helper).unwrap_err(),
        "The update is missing its credential helper."
    );
    for changed in [
        b"fixture-helpe".as_slice(),
        b"fixture-helper-extra",
        b"other",
    ] {
        assert_eq!(
            verify_archive(&bundle(&[(HELPER, changed)]), "1.0.0", &signer, helper).unwrap_err(),
            "The update changed the frozen credential helper."
        );
    }
}

#[cfg(target_os = "macos")]
#[test]
fn a_bundle_must_match_the_advertised_version_identifier_and_executable() {
    let signer = "0".repeat(40);
    let helper = b"fixture-helper";
    for (id, name, version) in [
        ("example.fixture", "taube", "1.0.0"),
        ("local.taube.postgres", "fixture", "1.0.0"),
        ("local.taube.postgres", "taube", "0.9.0"),
    ] {
        let plist = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>{id}</string>
<key>CFBundleExecutable</key><string>{name}</string>
<key>CFBundleShortVersionString</key><string>{version}</string>
</dict></plist>"#
        );
        let bytes = bundle(&[(HELPER, helper), (PLIST, plist.as_bytes())]);
        assert_eq!(
            verify_archive(&bytes, "1.0.0", &signer, helper).unwrap_err(),
            "The update application identity or version differs from its signed release."
        );
    }
}

#[test]
fn unpack_archive_rejects_gzip_bombs_exceeding_expansion_limit() {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    let mut builder = tar::Builder::new(&mut encoder);
    let oversized = MAX_EXPANDED + 4096;
    let mut header = tar::Header::new_gnu();
    header.set_entry_type(tar::EntryType::Regular);
    header.set_mode(0o644);
    header.set_size(oversized);
    header.set_cksum();
    builder
        .append_data(
            &mut header,
            "Taube.app/Contents/MacOS/taube",
            std::io::repeat(0).take(oversized),
        )
        .unwrap();
    drop(builder);
    let compressed = encoder.finish().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let error = unpack_archive(&compressed, directory.path()).unwrap_err();
    assert!(error.contains("too large"), "{error}");
}

#[tokio::test]
async fn failed_automatic_check_allows_immediate_retry_and_prepare_serializes_phases() {
    let fixture = Fixture::new();
    let app = fixture.app.handle();
    let err = check_for_release(app, true, async {
        Err(tauri_plugin_updater::Error::Network("offline".to_owned()))
    })
    .await
    .err()
    .expect("offline check should fail");
    assert!(err.contains("Could not check for updates"), "{err}");
    assert!(app.state::<Updates>().last_check.lock().unwrap().is_none());

    let retry = check_for_release(app, true, async { Ok(None) })
        .await
        .unwrap();
    assert_eq!(retry.phase, "current");
    assert!(app.state::<Updates>().last_check.lock().unwrap().is_some());

    app.state::<Updates>().status.lock().unwrap().phase = "preparing";
    let prepare_err = prepare(app).unwrap_err();
    assert!(prepare_err.contains("Download and verify"), "{prepare_err}");
    relaunch_on_exit(app);
}

#[tokio::test]
async fn complete_install_schedules_exit_relaunch_for_bundles_and_recovers_on_failure() {
    let fixture = Fixture::new();
    let app = fixture.app.handle();
    let state = app.state::<Updates>();

    let pkg = Package {
        update: fixture.release("https://updates.invalid/release", "fixture"),
        bytes: Some(b"fixture".to_vec()),
    };
    let action = complete_install(
        app,
        Some((pkg, Ok(()))),
        Some(Path::new("/Applications/Taube.app/Contents/MacOS/taube")),
    )
    .await;
    assert_eq!(action, Some(RelaunchAction::Exit));
    assert!(state.relaunch_on_exit.swap(false, Ordering::SeqCst));

    let pkg = Package {
        update: fixture.release("https://updates.invalid/release", "fixture"),
        bytes: Some(b"fixture".to_vec()),
    };
    let action = complete_install(app, Some((pkg, Ok(()))), Some(Path::new("/tmp/taube"))).await;
    assert_eq!(action, Some(RelaunchAction::Restart));
    assert!(!state.relaunch_on_exit.load(Ordering::SeqCst));

    state.installing.store(true, Ordering::SeqCst);
    let pkg = Package {
        update: fixture.release("https://updates.invalid/release", "fixture"),
        bytes: Some(b"fixture".to_vec()),
    };
    let action = complete_install(
        app,
        Some((pkg, Err("swap failed".into()))),
        Some(Path::new("/Applications/Taube.app/Contents/MacOS/taube")),
    )
    .await;
    assert_eq!(action, None);
    assert!(!state.installing.load(Ordering::SeqCst));
    assert!(!state.relaunch_on_exit.load(Ordering::SeqCst));
    assert_eq!(status(app).phase, "ready");
    assert!(state.package.lock().await.is_some());

    state.installing.store(true, Ordering::SeqCst);
    let action = complete_install(
        app,
        None,
        Some(Path::new("/Applications/Taube.app/Contents/MacOS/taube")),
    )
    .await;
    assert_eq!(action, None);
    assert!(!state.installing.load(Ordering::SeqCst));
    assert!(!state.relaunch_on_exit.load(Ordering::SeqCst));
    assert_eq!(status(app).phase, "error");
}
