#![cfg(target_os = "macos")]

use serde_json::Value;
use std::path::PathBuf;
use std::process::Command;
use tauri_plugin_updater::UpdaterExt;

#[test]
#[ignore = "requires explicitly selected, notarized release artifacts; uses only a temporary app"]
fn notarized_release_installs_in_an_isolated_app_and_rejects_tampering() {
    let release = PathBuf::from(std::env::var_os("BIRDSQL_TEST_UPDATE_RELEASE").unwrap());
    let previous = PathBuf::from(std::env::var_os("BIRDSQL_TEST_PREVIOUS_APP").unwrap());
    let signer = std::env::var("BIRDSQL_TEST_UPDATE_SIGNER").unwrap();
    let manifest: Value =
        serde_json::from_slice(&std::fs::read(release.join("latest.json")).unwrap()).unwrap();
    let record: Value =
        serde_json::from_slice(&std::fs::read(release.join("release.json")).unwrap()).unwrap();
    let bytes = std::fs::read(release.join(record["updateFilename"].as_str().unwrap())).unwrap();
    let expected_helper =
        std::fs::read(previous.join("Contents/Helpers/birdsql-credentials")).unwrap();
    fieldwork_lib::updates::verify_archive(
        &bytes,
        manifest["version"].as_str().unwrap(),
        &signer,
        &expected_helper,
    )
    .unwrap();
    assert!(
        fieldwork_lib::updates::verify_archive(
            &bytes,
            manifest["version"].as_str().unwrap(),
            &signer,
            b"changed helper"
        )
        .is_err()
    );

    let directory = tempfile::tempdir().unwrap();
    let app_path = directory.path().join("BirdSQL.app");
    assert!(
        Command::new("/usr/bin/ditto")
            .arg(&previous)
            .arg(&app_path)
            .status()
            .unwrap()
            .success()
    );
    let executable = app_path.join("Contents/MacOS/fieldwork");
    let old_executable = std::fs::read(&executable).unwrap();
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".into(),
        serde_json::json!({
            "pubkey": include_str!("../updater-public-key.txt").trim(),
            "endpoints": ["https://example.invalid/latest.json"],
            "requireSignedVersion": true
        }),
    );
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let updater = app
        .updater_builder()
        .executable_path(&executable)
        .target("darwin-aarch64")
        .configure_client(|_| panic!("offline release verification must not access the network"))
        .build()
        .unwrap();
    let update = updater.restore_update(manifest.clone()).unwrap().unwrap();
    update.verify(&bytes).unwrap();
    let mut changed = bytes.clone();
    let index = changed.len() / 2;
    changed[index] ^= 1;
    assert!(update.install(&changed).is_err());
    assert_eq!(std::fs::read(&executable).unwrap(), old_executable);
    let mut substituted = manifest.clone();
    substituted["version"] = "99.0.0".into();
    assert!(
        updater
            .restore_update(substituted)
            .unwrap()
            .unwrap()
            .verify(&bytes)
            .is_err()
    );
    let mut older = manifest.clone();
    older["version"] = "0.0.1".into();
    assert!(updater.restore_update(older).unwrap().is_none());
    update.install(&bytes).unwrap();
    assert_eq!(
        std::fs::read(&executable).unwrap(),
        std::fs::read(release.join("BirdSQL.app/Contents/MacOS/fieldwork")).unwrap()
    );
    assert_eq!(
        std::fs::read(app_path.join("Contents/Helpers/birdsql-credentials")).unwrap(),
        expected_helper
    );
    for (command, args) in [
        ("/usr/bin/codesign", vec!["--verify", "--deep", "--strict"]),
        ("/usr/bin/xcrun", vec!["stapler", "validate"]),
        ("/usr/sbin/spctl", vec!["--assess", "--type", "execute"]),
    ] {
        assert!(
            Command::new(command)
                .args(args)
                .arg(&app_path)
                .status()
                .unwrap()
                .success()
        );
    }
}
