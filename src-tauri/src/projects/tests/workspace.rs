use super::*;
use std::fs;

#[test]
fn legacy_profiles_migrate_once_without_changing_the_legacy_file() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let original = serde_json::to_vec(&vec![profile("legacy")]).unwrap();
    fs::write(&legacy, &original).unwrap();
    let workspace = load_workspace(&path, &legacy).unwrap();
    assert_eq!(workspace.active_project_id, "default");
    assert_eq!(workspace.projects[0].name, "Default");
    assert_eq!(workspace.projects[0].profiles[0].id, "legacy");
    assert!(workspace.projects[0].profiles[0].config.password.is_empty());
    assert_eq!(fs::read(&legacy).unwrap(), original);
    assert!(path.exists());
    fs::write(&legacy, b"not valid JSON").unwrap();
    assert_eq!(load_workspace(&path, &legacy).unwrap().projects.len(), 1);
}

#[test]
fn project_profiles_tabs_and_history_remain_isolated_across_relaunch() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let mut workspace = default_workspace(vec![profile("same-id")]);
    workspace.projects[0].tabs[0].sql = "SELECT 'unsaved work';".into();
    workspace.projects[0].tabs[0].path = Some("/test/query.sql".into());
    workspace.projects[0].history.push(ProjectHistoryEntry {
        sql: "SELECT 1;".into(),
        time: "14:35".into(),
        duration: 2.5,
        ..Default::default()
    });
    workspace.projects[0].sidebar_width = Some(330.0);
    let mut second = default_workspace(vec![profile("same-id")])
        .projects
        .remove(0);
    second.id = "analytics".into();
    second.name = "Analytics".into();
    second.profiles[0].config.database = "analytics".into();
    second.tabs[0].sql = "SELECT 'analytics';".into();
    workspace.projects.push(second);
    workspace.active_project_id = "analytics".into();
    save_workspace(&path, workspace).unwrap();
    let loaded = load_workspace(&path, &legacy).unwrap();
    assert_eq!(loaded.active_project_id, "analytics");
    assert_eq!(
        loaded.projects[0].profiles[0].config.database,
        "development"
    );
    assert_eq!(loaded.projects[1].profiles[0].config.database, "analytics");
    assert_eq!(loaded.projects[0].tabs[0].sql, "SELECT 'unsaved work';");
    assert_ne!(
        loaded.projects[0].tabs[0].sql,
        loaded.projects[0].tabs[0].saved_sql
    );
    assert_eq!(
        loaded.projects[0].tabs[0].path.as_deref(),
        Some("/test/query.sql")
    );
    assert_eq!(loaded.projects[1].tabs[0].sql, "SELECT 'analytics';");
    assert_eq!(loaded.projects[0].history[0].duration, 2.5);
    assert!(loaded.projects[1].history.is_empty());
    assert_eq!(loaded.projects[0].sidebar_width, Some(330.0));
}

#[test]
fn every_projects_database_and_ssh_secrets_are_stripped_before_storage() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let mut workspace = default_workspace(vec![profile("one")]);
    let mut second = default_workspace(vec![profile("two")]).projects.remove(0);
    second.id = "second".into();
    workspace.projects.push(second);
    let saved = save_workspace(&path, workspace).unwrap();
    let raw = fs::read_to_string(&path).unwrap();
    for secret in ["db-secret", "ssh-secret", "key-secret"] {
        assert!(!raw.contains(secret));
    }
    for project in saved.projects {
        let source = &project.profiles[0];
        assert!(source.config.password.is_empty());
        assert!(source.requires_password);
        let ssh = source.config.ssh.as_ref().unwrap();
        assert!(ssh.password.is_empty());
        assert!(ssh.passphrase.is_empty());
        assert_eq!(ssh.agent_socket_path.as_deref(), Some("/test/agent"));
        assert_eq!(ssh.host_key_fingerprint.as_deref(), Some("SHA256:test"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[test]
fn console_data_sources_and_schemas_remain_isolated_across_relaunch() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let mut workspace = default_workspace(vec![profile("shared-id"), profile("reporting")]);
    workspace.projects[0].tabs[0].data_source_id = Some("shared-id".into());
    workspace.projects[0].tabs[0].schema_name = Some("Customer Data".into());
    let mut another_tab = workspace.projects[0].tabs[0].clone();
    another_tab.id = "reporting-query".into();
    another_tab.data_source_id = Some("reporting".into());
    another_tab.schema_name = Some("reporting".into());
    workspace.projects[0].tabs.push(another_tab);
    let mut second = default_workspace(vec![profile("shared-id")])
        .projects
        .remove(0);
    second.id = "analytics".into();
    second.profiles[0].config.database = "analytics".into();
    second.tabs[0].data_source_id = Some("shared-id".into());
    second.tabs[0].schema_name = Some("analytics".into());
    workspace.projects.push(second);
    save_workspace(&path, workspace).unwrap();

    let loaded = load_workspace(&path, &legacy).unwrap();
    assert_eq!(
        loaded.projects[0].tabs[0].data_source_id.as_deref(),
        Some("shared-id")
    );
    assert_eq!(
        loaded.projects[0].tabs[0].schema_name.as_deref(),
        Some("Customer Data")
    );
    assert_eq!(
        loaded.projects[0].tabs[1].data_source_id.as_deref(),
        Some("reporting")
    );
    assert_eq!(
        loaded.projects[0].tabs[1].schema_name.as_deref(),
        Some("reporting")
    );
    assert_eq!(
        loaded.projects[1].tabs[0].data_source_id.as_deref(),
        Some("shared-id")
    );
    assert_eq!(
        loaded.projects[1].tabs[0].schema_name.as_deref(),
        Some("analytics")
    );
    assert_eq!(loaded.projects[1].profiles[0].config.database, "analytics");
    let stored: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(
        stored["projects"][0]["tabs"][0]["dataSourceId"],
        "shared-id"
    );
    assert_eq!(
        stored["projects"][0]["tabs"][0]["schemaName"],
        "Customer Data"
    );
}

#[test]
fn deleted_and_foreign_project_data_sources_detach_only_their_consoles() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let mut workspace = default_workspace(vec![profile("kept"), profile("removed")]);
    workspace.projects[0].tabs[0].data_source_id = Some("kept".into());
    workspace.projects[0].tabs[0].schema_name = Some("public".into());
    for source in ["removed", "foreign"] {
        let mut tab = workspace.projects[0].tabs[0].clone();
        tab.id = format!("{source}-query");
        tab.data_source_id = Some(source.into());
        tab.schema_name = Some("old_schema".into());
        workspace.projects[0].tabs.push(tab);
    }
    let mut second = default_workspace(vec![profile("foreign")])
        .projects
        .remove(0);
    second.id = "second".into();
    workspace.projects.push(second);
    save_workspace(&path, workspace.clone()).unwrap();
    workspace.projects[0]
        .profiles
        .retain(|source| source.id != "removed");
    save_workspace(&path, workspace).unwrap();

    let loaded = load_workspace(&path, &legacy).unwrap();
    assert_eq!(
        loaded.projects[0].tabs[0].data_source_id.as_deref(),
        Some("kept")
    );
    assert_eq!(
        loaded.projects[0].tabs[0].schema_name.as_deref(),
        Some("public")
    );
    for tab in &loaded.projects[0].tabs[1..] {
        assert!(tab.data_source_id.is_none());
        assert!(tab.schema_name.is_none());
        assert_eq!(tab.sql, "SELECT current_database(), current_user;\n");
    }
    assert_eq!(loaded.projects[1].profiles[0].id, "foreign");
}

#[test]
fn legacy_console_documents_load_without_binding_fields() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let mut document = serde_json::to_value(default_workspace(vec![profile("legacy")])).unwrap();
    let tab = document["projects"][0]["tabs"][0].as_object_mut().unwrap();
    tab.remove("dataSourceId");
    tab.remove("schemaName");
    fs::write(&path, serde_json::to_vec(&document).unwrap()).unwrap();

    let loaded = load_workspace(&path, &legacy).unwrap();
    assert!(loaded.projects[0].tabs[0].data_source_id.is_none());
    assert!(loaded.projects[0].tabs[0].schema_name.is_none());
    assert_eq!(loaded.projects[0].active_tab_id, "default-query");
    assert_eq!(loaded.projects[0].profiles[0].id, "legacy");
}

#[test]
fn invalid_console_schemas_leave_the_saved_workspace_intact() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let mut workspace = default_workspace(vec![profile("source")]);
    workspace.projects[0].tabs[0].data_source_id = Some("source".into());
    workspace.projects[0].tabs[0].schema_name = Some("valid_schema".into());
    save_workspace(&path, workspace.clone()).unwrap();
    let original = fs::read(&path).unwrap();
    for invalid in [
        "x".repeat(513),
        "public\nother".into(),
        "public\0other".into(),
    ] {
        let mut candidate = workspace.clone();
        candidate.projects[0].tabs[0].schema_name = Some(invalid);
        assert!(save_workspace(&path, candidate).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
    }
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn invalid_project_updates_leave_the_previous_workspace_intact() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let workspace = default_workspace(vec![]);
    save_workspace(&path, workspace.clone()).unwrap();
    let _ = fs::read(&path).unwrap();
    let mut invalid = Vec::new();
    let mut candidate = workspace.clone();
    candidate.projects[0]
        .snippets
        .push(crate::projects::ProjectSnippet {
            id: "snip-1".into(),
            name: "Good".into(),
            sql: "SELECT 1;".into(),
            description: Some("note".into()),
            tags: vec!["ops".into()],
        });
    save_workspace(&path, candidate.clone()).unwrap();
    let mut bad_snippet = candidate.clone();
    bad_snippet.projects[0]
        .snippets
        .push(crate::projects::ProjectSnippet {
            id: "snip-1".into(),
            name: "Dup".into(),
            sql: "SELECT 2;".into(),
            description: None,
            tags: vec![],
        });
    assert!(save_workspace(&path, bad_snippet).is_err());
    let mut bad_tag = candidate.clone();
    bad_tag.projects[0].snippets[0].tags = vec!["bad\ntag".into()];
    assert!(save_workspace(&path, bad_tag).is_err());
    let mut bad_hist = candidate;
    bad_hist.projects[0].history.push(ProjectHistoryEntry {
        sql: "SELECT 1".into(),
        time: "12:00".into(),
        duration: 1.0,
        source_name: Some("bad\0src".into()),
        ..Default::default()
    });
    assert!(save_workspace(&path, bad_hist).is_err());
    save_workspace(&path, workspace.clone()).unwrap();
    let original = fs::read(&path).unwrap();

    let mut candidate = workspace.clone();
    candidate.active_project_id = "missing".into();
    invalid.push(candidate);
    let mut candidate = workspace.clone();
    candidate.projects.push(candidate.projects[0].clone());
    invalid.push(candidate);
    let mut candidate = workspace.clone();
    let duplicate_tab = candidate.projects[0].tabs[0].clone();
    candidate.projects[0].tabs.push(duplicate_tab);
    invalid.push(candidate);
    let mut candidate = workspace.clone();
    candidate.projects[0].active_tab_id = "missing".into();
    invalid.push(candidate);
    let mut candidate = workspace.clone();
    candidate.projects[0].name = " ".into();
    invalid.push(candidate);
    let mut candidate = workspace.clone();
    candidate.projects[0].tabs[0].sql = "x".repeat(SQL_LIMIT + 1);
    invalid.push(candidate);
    let mut candidate = workspace.clone();
    candidate.projects[0].sidebar_width = Some(20.0);
    invalid.push(candidate);
    let mut candidate = workspace.clone();
    candidate.projects[0].tabs[0].path = Some("relative/query.sql".into());
    invalid.push(candidate);
    let mut candidate = workspace;
    candidate.version = 2;
    invalid.push(candidate);
    for candidate in invalid {
        assert!(save_workspace(&path, candidate).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
    }
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn corrupt_existing_projects_are_reported_without_remigration_or_overwrite() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    fs::write(
        &legacy,
        serde_json::to_vec(&vec![profile("legacy")]).unwrap(),
    )
    .unwrap();
    fs::write(&path, b"corrupt projects").unwrap();
    assert!(load_workspace(&path, &legacy).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"corrupt projects");
}
