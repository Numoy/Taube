use super::*;
use std::fs;

#[test]
fn importing_case_variants_of_a_full_length_unicode_name_keeps_each_project() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let mut workspace = default_workspace(Vec::new());
    let prefix = "鳥".repeat(117);
    let existing_name = format!("{prefix}ÅBC");
    let incoming_name = format!("{prefix}åbc");
    workspace.projects[0].name = existing_name.clone();
    save_workspace(&path, workspace).unwrap();
    stage_datagrip_projects(
        &path,
        vec![
            imported_project("north", &incoming_name),
            imported_project("south", &incoming_name),
        ],
    )
    .unwrap();

    let restored = activate_staged_projects(&path, &legacy).unwrap();
    assert_eq!(restored.projects[0].name, existing_name);
    for (project, suffix) in restored.projects[1..]
        .iter()
        .zip([" (DataGrip)", " (DataGrip 2)"])
    {
        assert_eq!(project.name.chars().count(), 120);
        assert!(project.name.ends_with(suffix));
    }
    assert_eq!(
        restored
            .projects
            .iter()
            .map(|project| project.id.as_str())
            .collect::<Vec<_>>(),
        [restored.active_project_id.as_str(), "north", "south"]
    );
}

#[test]
fn staged_imports_leave_the_live_workspace_intact_and_merge_sanitized_projects_once() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let pending_path = directory.path().join("datagrip-imports.json");
    let mut workspace = default_workspace(vec![profile("live-source")]);
    workspace.projects[0].tabs[0].sql = "SELECT 'unsaved live SQL';".into();
    workspace.projects[0].history.push(ProjectHistoryEntry {
        sql: "SELECT 'live history';".into(),
        time: "12:34".into(),
        duration: 4.0,
        ..Default::default()
    });
    workspace.projects[0].sidebar_width = Some(410.0);
    let live = save_workspace(&path, workspace).unwrap();
    let before = fs::read(&path).unwrap();
    let incoming = vec![
        imported_project("datagrip-project:sample", "Sample"),
        imported_project("default", "Must not overwrite"),
        imported_project("datagrip-project:sample", "Duplicate"),
    ];
    assert_eq!(
        stage_datagrip_projects(&path, incoming.clone()).unwrap(),
        vec!["datagrip-project:sample"]
    );
    assert_eq!(fs::read(&path).unwrap(), before);
    let first_queue = fs::read(&pending_path).unwrap();
    assert_eq!(
        stage_datagrip_projects(&path, incoming).unwrap(),
        vec!["datagrip-project:sample"]
    );
    assert_eq!(fs::read(&pending_path).unwrap(), first_queue);
    let staged = read_workspace_snapshot(&pending_path).unwrap();
    assert!(staged.projects[0].profiles[0].config.password.is_empty());
    assert!(
        staged.projects[0].profiles[0]
            .config
            .ssh
            .as_ref()
            .unwrap()
            .password
            .is_empty()
    );
    assert!(
        staged.projects[0].profiles[0]
            .config
            .ssh
            .as_ref()
            .unwrap()
            .passphrase
            .is_empty()
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&pending_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    assert_eq!(load_workspace(&path, &legacy).unwrap().projects.len(), 1);
    assert_eq!(fs::read(&path).unwrap(), before);
    assert!(pending_path.exists());
    let loaded = activate_staged_projects(&path, &legacy).unwrap();
    assert_eq!(loaded.active_project_id, live.active_project_id);
    assert_eq!(
        serde_json::to_value(&loaded.projects[0]).unwrap(),
        serde_json::to_value(&live.projects[0]).unwrap()
    );
    assert_eq!(loaded.projects.len(), 2);
    assert!(!pending_path.exists());
    assert_eq!(load_workspace(&path, &legacy).unwrap().projects.len(), 2);
    assert!(
        stage_datagrip_projects(
            &path,
            vec![imported_project("datagrip-project:sample", "New name")]
        )
        .unwrap()
        .is_empty()
    );
    assert!(!pending_path.exists());
}

#[test]
fn staged_project_replay_preserves_existing_edits_and_resolves_late_name_collisions() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let pending_path = directory.path().join("datagrip-imports.json");
    save_workspace(&path, default_workspace(Vec::new())).unwrap();
    stage_datagrip_projects(&path, vec![imported_project("imported", "Sample")]).unwrap();
    let queue = fs::read(&pending_path).unwrap();
    let mut live = read_workspace_snapshot(&path).unwrap();
    live.projects
        .push(imported_project("manually-created", "Sample"));
    save_workspace(&path, live).unwrap();
    let mut loaded = activate_staged_projects(&path, &legacy).unwrap();
    assert_eq!(loaded.projects[1].name, "Sample");
    assert_eq!(loaded.projects[2].name, "Sample (DataGrip)");
    loaded.projects[2].name = "Edited imported project".into();
    loaded.projects[2].profiles[0].config.host = "edited.example.test".into();
    loaded.projects[2].history.push(ProjectHistoryEntry {
        sql: "SELECT 'do not replace';".into(),
        time: "15:00".into(),
        duration: 1.0,
        ..Default::default()
    });
    save_workspace(&path, loaded.clone()).unwrap();
    fs::write(&pending_path, queue).unwrap();
    let replay = activate_staged_projects(&path, &legacy).unwrap();
    assert_eq!(
        serde_json::to_value(&replay).unwrap(),
        serde_json::to_value(&loaded).unwrap()
    );
    assert!(!pending_path.exists());
}

#[test]
fn staging_merges_pending_projects_and_uses_unique_names_without_touching_existing_projects() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    save_workspace(&path, default_workspace(Vec::new())).unwrap();
    stage_datagrip_projects(&path, vec![imported_project("one", "Default")]).unwrap();
    stage_datagrip_projects(
        &path,
        vec![
            imported_project("two", "Default"),
            imported_project("one", "Ignored reimport"),
        ],
    )
    .unwrap();
    let pending = read_workspace_snapshot(&directory.path().join("datagrip-imports.json")).unwrap();
    assert_eq!(pending.projects.len(), 2);
    assert_eq!(pending.projects[0].name, "Default (DataGrip)");
    assert_eq!(pending.projects[1].name, "Default (DataGrip 2)");
    assert_eq!(read_workspace_snapshot(&path).unwrap().projects.len(), 1);
}

#[test]
fn snapshots_and_non_main_workspace_loads_do_not_consume_pending_imports() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let other = directory.path().join("other.json");
    let legacy = directory.path().join("connections.json");
    save_workspace(&path, default_workspace(Vec::new())).unwrap();
    save_workspace(&other, default_workspace(Vec::new())).unwrap();
    stage_datagrip_projects(&path, vec![imported_project("one", "Sample")]).unwrap();
    assert_eq!(read_workspace_snapshot(&path).unwrap().projects.len(), 1);
    assert_eq!(load_workspace(&path, &legacy).unwrap().projects.len(), 1);
    assert_eq!(load_workspace(&other, &legacy).unwrap().projects.len(), 1);
    assert_eq!(
        activate_staged_projects(&other, &legacy)
            .unwrap()
            .projects
            .len(),
        1
    );
    assert!(directory.path().join("datagrip-imports.json").exists());
}

#[test]
fn malformed_or_invalid_pending_imports_leave_main_workspace_and_queue_intact() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let pending_path = directory.path().join("datagrip-imports.json");
    save_workspace(&path, default_workspace(Vec::new())).unwrap();
    let before = fs::read(&path).unwrap();
    for invalid in [
        b"not JSON".to_vec(),
        br#"{"version":1,"activeProjectId":"missing","projects":[]}"#.to_vec(),
    ] {
        fs::write(&pending_path, &invalid).unwrap();
        assert_eq!(load_workspace(&path, &legacy).unwrap().projects.len(), 1);
        assert!(activate_staged_projects(&path, &legacy).is_err());
        assert!(stage_datagrip_projects(&path, vec![imported_project("one", "Sample")]).is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(fs::read(&pending_path).unwrap(), invalid);
    }
}

#[cfg(unix)]
#[test]
fn failed_pending_merge_save_retains_workspace_and_queue_for_retry() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let pending_path = directory.path().join("datagrip-imports.json");
    save_workspace(&path, default_workspace(Vec::new())).unwrap();
    stage_datagrip_projects(&path, vec![imported_project("one", "Sample")]).unwrap();
    let before = fs::read(&path).unwrap();
    let queue = fs::read(&pending_path).unwrap();
    fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o500)).unwrap();
    let result = activate_staged_projects(&path, &legacy);
    let staged = stage_datagrip_projects(&path, vec![imported_project("two", "Mindnet")]);
    fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
    assert!(result.is_err());
    assert!(staged.is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    assert_eq!(fs::read(&pending_path).unwrap(), queue);
    assert_eq!(
        activate_staged_projects(&path, &legacy)
            .unwrap()
            .projects
            .len(),
        2
    );
    assert!(!pending_path.exists());
}
