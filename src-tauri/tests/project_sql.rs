use fieldwork_lib::project_sql::ProjectSqlFolders;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let settings = directory.path().join("settings.json");
    let root = directory.path().join("queries");
    fs::create_dir(&root).unwrap();
    (directory, settings, root)
}
fn put(root: &Path, path: &str, sql: impl AsRef<[u8]>) -> PathBuf {
    let file = root.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(&file, sql).unwrap();
    file
}
#[test]
fn recursively_indexes_unopened_sql_and_excludes_generated_or_private_directories() {
    let (_directory, settings, root) = setup();
    put(&root, "z.SQL", "SELECT 2;");
    put(&root, "nested/a.sql", "SELECT 1;");
    put(&root, "notes.txt", "not SQL");
    for name in [".git", "node_modules", "target", ".idea", ".birdsql"] {
        put(&root, &format!("{name}/hidden.sql"), "SELECT secret;");
    }
    let service = ProjectSqlFolders::default();
    let snapshot = service.add(&settings, "alpha", &root).unwrap();
    assert_eq!(snapshot.project_id, "alpha");
    assert_eq!(
        snapshot.roots,
        vec![root.canonicalize().unwrap().to_str().unwrap()]
    );
    assert_eq!(
        snapshot
            .files
            .iter()
            .map(|file| file.name.as_str())
            .collect::<Vec<_>>(),
        vec!["a.sql", "z.SQL"]
    );
    assert!(!snapshot.truncated);
    assert!(snapshot.warnings.is_empty());
    assert!(
        snapshot
            .files
            .iter()
            .all(|file| Path::new(&file.path).is_absolute())
    );
}
#[test]
fn preserves_utf8_utf16_positions_and_crlf_while_removing_only_utf8_bom() {
    let (_directory, settings, root) = setup();
    let file = put(
        &root,
        "emoji.sql",
        "\u{feff}SELECT '🚀', 'ä';\r\nSELECT 2;\r\n",
    );
    put(&root, "utf16.sql", [0xff, 0xfe, b'S', 0, b'Q', 0]);
    let service = ProjectSqlFolders::default();
    let snapshot = service.add(&settings, "alpha", &root).unwrap();
    assert_eq!(snapshot.files.len(), 1);
    assert_eq!(snapshot.files[0].sql, "SELECT '🚀', 'ä';\r\nSELECT 2;\r\n");
    assert_eq!(
        snapshot.files[0]
            .sql
            .encode_utf16()
            .position(|value| value == 0xd83d),
        Some(8)
    );
    assert!(
        snapshot
            .warnings
            .iter()
            .any(|warning| warning.contains("UTF-8"))
    );
    let reread = service.read(&settings, "alpha", &file).unwrap();
    assert_eq!(reread.project_id, "alpha");
    assert_eq!(reread.file.sql, snapshot.files[0].sql);
}
#[test]
fn roots_persist_per_project_and_removing_one_never_grants_another_project_access() {
    let (directory, settings, root) = setup();
    let first = put(&root, "first.sql", "SELECT 'alpha';");
    let second_root = directory.path().join("second");
    fs::create_dir(&second_root).unwrap();
    let second = put(&second_root, "second.sql", "SELECT 'beta';");
    let service = ProjectSqlFolders::default();
    service.add(&settings, "alpha", &root).unwrap();
    service.add(&settings, "beta", &second_root).unwrap();
    let restarted = ProjectSqlFolders::default();
    assert_eq!(
        restarted
            .snapshot(&settings, "alpha", &[])
            .unwrap()
            .files
            .len(),
        1
    );
    assert!(restarted.read(&settings, "alpha", &second).is_err());
    assert!(restarted.read(&settings, "beta", &first).is_err());
    let canonical = root.canonicalize().unwrap();
    assert!(
        restarted
            .remove(&settings, "alpha", canonical.to_str().unwrap())
            .unwrap()
            .files
            .is_empty()
    );
    assert_eq!(
        restarted
            .snapshot(&settings, "beta", &[])
            .unwrap()
            .files
            .len(),
        1
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(settings).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}
#[test]
fn missing_roots_warn_and_do_not_prevent_reading_other_authorized_files() {
    let (directory, settings, root) = setup();
    put(&root, "old.sql", "SELECT 1;");
    let other = directory.path().join("other");
    fs::create_dir(&other).unwrap();
    let readable = put(&other, "kept.sql", "SELECT 2;");
    let service = ProjectSqlFolders::default();
    service.add(&settings, "alpha", &root).unwrap();
    service.add(&settings, "alpha", &other).unwrap();
    fs::remove_dir_all(root).unwrap();
    let snapshot = service.snapshot(&settings, "alpha", &[]).unwrap();
    assert_eq!(snapshot.roots.len(), 2);
    assert_eq!(snapshot.files.len(), 1);
    assert!(
        snapshot
            .warnings
            .iter()
            .any(|warning| warning.contains("missing"))
    );
    assert_eq!(
        service
            .read(&settings, "alpha", &readable)
            .unwrap()
            .file
            .sql,
        "SELECT 2;"
    );
    fs::remove_file(readable.clone()).unwrap();
    assert!(service.read(&settings, "alpha", &readable).is_err());
}
#[test]
fn rejects_outside_non_sql_non_regular_and_oversized_files_with_explicit_warnings() {
    let (directory, settings, root) = setup();
    let good = put(&root, "good.sql", "SELECT 1;");
    put(&root, "large.sql", vec![b' '; 2 * 1024 * 1024 + 1]);
    put(&root, "nul.sql", b"SELECT\0 1");
    put(&root, "other.txt", "SELECT 2;");
    fs::create_dir(root.join("directory.sql")).unwrap();
    let outside = put(directory.path(), "outside.sql", "SELECT secret;");
    let service = ProjectSqlFolders::default();
    let snapshot = service.add(&settings, "alpha", &root).unwrap();
    assert_eq!(snapshot.files.len(), 1);
    assert!(
        snapshot
            .warnings
            .iter()
            .any(|warning| warning.contains("2 MiB"))
    );
    assert!(
        snapshot
            .warnings
            .iter()
            .any(|warning| warning.contains("NUL"))
    );
    for path in [
        outside,
        root.join("directory.sql"),
        root.join("other.txt"),
        root.join("large.sql"),
        root.join("../outside.sql"),
    ] {
        assert!(service.read(&settings, "alpha", &path).is_err());
    }
    let alias = root.join("./good.sql");
    let snapshot = service
        .snapshot(&settings, "alpha", &[alias.to_str().unwrap().into()])
        .unwrap();
    assert_eq!(
        snapshot.aliases[alias.to_str().unwrap()],
        good.canonicalize().unwrap().to_str().unwrap()
    );
}
#[test]
fn overlapping_roots_are_deduplicated_and_invalid_open_aliases_never_reveal_outside_files() {
    let (directory, settings, root) = setup();
    let file = put(&root, "nested/a.sql", "SELECT 1;");
    let outside = put(directory.path(), "secret.sql", "secret");
    let service = ProjectSqlFolders::default();
    service.add(&settings, "alpha", &root).unwrap();
    let snapshot = service
        .add(&settings, "alpha", &root.join("nested"))
        .unwrap();
    assert_eq!(snapshot.files.len(), 1);
    let snapshot = service
        .snapshot(
            &settings,
            "alpha",
            &[
                outside.to_str().unwrap().into(),
                file.to_str().unwrap().into(),
            ],
        )
        .unwrap();
    assert_eq!(snapshot.aliases.len(), 1);
    assert!(!snapshot.aliases.contains_key(outside.to_str().unwrap()));
}
#[test]
fn total_sql_bytes_and_file_count_are_bounded_and_report_partial_coverage() {
    let (_directory, settings, root) = setup();
    for at in 0..17 {
        put(&root, &format!("{at:02}.sql"), vec![b' '; 2 * 1024 * 1024]);
    }
    let service = ProjectSqlFolders::default();
    let snapshot = service.add(&settings, "alpha", &root).unwrap();
    assert!(snapshot.truncated);
    assert_eq!(snapshot.files.len(), 16);
    assert!(
        snapshot
            .warnings
            .iter()
            .any(|warning| warning.contains("32 MiB"))
    );
    let (directory, settings, root) = setup();
    for at in 0..5001 {
        put(&root, &format!("{at:04}.sql"), "SELECT 1;");
    }
    let snapshot = service.add(&settings, "beta", &root).unwrap();
    assert_eq!(snapshot.files.len(), 5000);
    assert!(snapshot.truncated);
    assert!(
        snapshot
            .warnings
            .iter()
            .any(|warning| warning.contains("5000"))
    );
    drop(directory);
}
#[test]
fn nesting_and_root_count_limits_are_explicit_and_settings_errors_are_not_silently_ignored() {
    let (directory, settings, root) = setup();
    let mut nested = root.clone();
    for _ in 0..66 {
        nested.push("d");
    }
    put(&nested, "deep.sql", "SELECT 1;");
    let service = ProjectSqlFolders::default();
    let snapshot = service.add(&settings, "alpha", &root).unwrap();
    assert!(snapshot.truncated);
    assert!(
        snapshot
            .warnings
            .iter()
            .any(|warning| warning.contains("64 levels"))
    );
    for at in 1..32 {
        let folder = directory.path().join(format!("root-{at}"));
        fs::create_dir(&folder).unwrap();
        service.add(&settings, "alpha", &folder).unwrap();
    }
    let extra = directory.path().join("extra");
    fs::create_dir(&extra).unwrap();
    assert!(service.add(&settings, "alpha", &extra).is_err());
    fs::write(&settings, "{invalid}").unwrap();
    assert!(service.snapshot(&settings, "alpha", &[]).is_err());
    assert!(
        service
            .read(&settings, "alpha", &root.join("no.sql"))
            .is_err()
    );
}
#[test]
fn concurrent_project_updates_preserve_each_projects_roots() {
    let (directory, settings, root) = setup();
    let service = Arc::new(ProjectSqlFolders::default());
    let threads = (0..8)
        .map(|at| {
            let service = service.clone();
            let settings = settings.clone();
            let root = root.clone();
            std::thread::spawn(move || {
                service
                    .add(&settings, &format!("project-{at}"), &root)
                    .unwrap()
            })
        })
        .collect::<Vec<_>>();
    for thread in threads {
        thread.join().unwrap();
    }
    for at in 0..8 {
        assert_eq!(
            service
                .snapshot(&settings, &format!("project-{at}"), &[])
                .unwrap()
                .roots
                .len(),
            1
        );
    }
    assert!(service.snapshot(&settings, &"p".repeat(512), &[]).is_ok());
    assert!(service.snapshot(&settings, &"p".repeat(513), &[]).is_err());
    drop(directory);
}
#[cfg(unix)]
#[test]
fn symbolic_links_are_excluded_and_alias_mapping_only_points_to_verified_snapshot_members() {
    use std::os::unix::fs::symlink;
    let (directory, settings, root) = setup();
    let inside = put(&root, "inside.sql", "SELECT 'safe';");
    let outside = put(directory.path(), "outside.sql", "SELECT 'secret';");
    let local_link = root.join("linked.sql");
    symlink(&inside, &local_link).unwrap();
    symlink(&outside, root.join("escape.sql")).unwrap();
    symlink(&root, root.join("loop")).unwrap();
    let service = ProjectSqlFolders::default();
    let snapshot = service.add(&settings, "alpha", &root).unwrap();
    assert_eq!(snapshot.files.len(), 1);
    assert!(
        snapshot
            .warnings
            .iter()
            .any(|warning| warning.contains("symbolic link"))
    );
    assert!(service.read(&settings, "alpha", &local_link).is_err());
    assert!(
        service
            .read(&settings, "alpha", &root.join("escape.sql"))
            .is_err()
    );
    let snapshot = service
        .snapshot(
            &settings,
            "alpha",
            &[
                local_link.to_str().unwrap().into(),
                root.join("escape.sql").to_str().unwrap().into(),
            ],
        )
        .unwrap();
    assert_eq!(snapshot.aliases.len(), 1);
    assert_eq!(
        snapshot.aliases[local_link.to_str().unwrap()],
        inside.canonicalize().unwrap().to_str().unwrap()
    );
    let selected_link = directory.path().join("linked-root");
    symlink(&root, &selected_link).unwrap();
    assert!(service.add(&settings, "alpha", &selected_link).is_err());
}
#[cfg(unix)]
#[test]
fn moved_roots_cannot_be_retargeted_through_symbolic_links() {
    use std::os::unix::fs::symlink;
    let (directory, settings, root) = setup();
    put(&root, "inside.sql", "safe");
    let external = directory.path().join("external");
    fs::create_dir(&external).unwrap();
    put(&external, "inside.sql", "secret");
    let service = ProjectSqlFolders::default();
    service.add(&settings, "alpha", &root).unwrap();
    fs::rename(&root, directory.path().join("moved")).unwrap();
    symlink(&external, &root).unwrap();
    let snapshot = service.snapshot(&settings, "alpha", &[]).unwrap();
    assert!(snapshot.files.is_empty());
    assert!(!snapshot.warnings.is_empty());
    assert!(
        service
            .read(&settings, "alpha", &root.join("inside.sql"))
            .is_err()
    );
}

#[test]
fn excluded_configured_roots_and_invalid_alias_batches_cannot_expand_project_scope() {
    let (directory, settings, root) = setup();
    let excluded = directory.path().join("node_modules");
    fs::create_dir(&excluded).unwrap();
    let file = put(&excluded, "secret.sql", "SELECT secret;");
    let service = ProjectSqlFolders::default();
    assert!(service.add(&settings, "alpha", &excluded).is_err());
    let root_string = excluded
        .canonicalize()
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    fs::write(
        &settings,
        serde_json::json!({"version":1,"projects":{"alpha":[root_string]}}).to_string(),
    )
    .unwrap();
    assert!(
        service
            .snapshot(&settings, "alpha", &[])
            .unwrap()
            .files
            .is_empty()
    );
    assert!(service.read(&settings, "alpha", &file).is_err());
    assert!(
        service
            .snapshot(
                &settings,
                "alpha",
                &vec![root.to_str().unwrap().into(); 5001]
            )
            .is_err()
    );
}
#[cfg(unix)]
#[test]
fn symlinked_folder_settings_are_rejected_even_when_the_target_is_missing() {
    use std::os::unix::fs::symlink;
    let (directory, settings, _root) = setup();
    symlink(directory.path().join("missing.json"), &settings).unwrap();
    assert!(
        ProjectSqlFolders::default()
            .snapshot(&settings, "alpha", &[])
            .is_err()
    );
}
