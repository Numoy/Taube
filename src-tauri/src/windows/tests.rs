use super::*;

fn setup() -> (tempfile::TempDir, Arc<ProjectWindows>, WorkspaceState) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let windows = Arc::new(ProjectWindows::default());
    let mut workspace = windows.load(&path, &legacy, "main").unwrap();
    let mut other = workspace.projects[0].clone();
    other.id = "other".into();
    other.name = "Other".into();
    workspace = windows.add(&path, &legacy, "main", other, false).unwrap();
    windows.bind("project-1", "other").unwrap();
    (directory, windows, workspace)
}

#[test]
fn external_project_tools_see_window_ownership_and_merge_with_window_saves() {
    let (directory, windows, _) = setup();
    let run = |tool: &str, arguments: serde_json::Value| {
        windows.with_open_projects(|open| {
            crate::mcp::execute(directory.path(), open, tool, &arguments)
        })
    };
    let refused = run(
        "save_tab",
        serde_json::json!({ "project": "Other", "sql": "SELECT 1;" }),
    );
    assert!(refused.unwrap_err().contains("open in a BirdSQL window"));
    run("create_project", serde_json::json!({ "name": "External" })).unwrap();
    run(
        "save_tab",
        serde_json::json!({ "project": "External", "sql": "SELECT 2;" }),
    )
    .unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let loaded = windows.load(&path, &legacy, "main").unwrap();
    let saved = windows
        .save_project(&path, &legacy, "main", loaded.projects[0].clone())
        .unwrap();
    assert_eq!(saved.projects[2].name, "External");
    assert_eq!(saved.projects[2].tabs[0].sql, "SELECT 2;");
}

#[test]
fn independent_window_saves_merge_without_overwriting_other_projects() {
    let (directory, windows, workspace) = setup();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let mut first = workspace.projects[0].clone();
    let mut second = workspace.projects[1].clone();
    first.tabs[0].sql = "SELECT 'main draft';".into();
    second.tabs[0].sql = "SELECT 'other draft';".into();
    std::thread::scope(|scope| {
        scope.spawn(|| windows.save_project(&path, &legacy, "main", first).unwrap());
        scope.spawn(|| {
            windows
                .save_project(&path, &legacy, "project-1", second)
                .unwrap()
        });
    });
    let stored = projects::load_workspace(&path, &legacy).unwrap();
    assert_eq!(stored.projects[0].tabs[0].sql, "SELECT 'main draft';");
    assert_eq!(stored.projects[1].tabs[0].sql, "SELECT 'other draft';");
    assert_eq!(
        windows
            .load(&path, &legacy, "main")
            .unwrap()
            .active_project_id,
        "default"
    );
    assert_eq!(
        windows
            .load(&path, &legacy, "project-1")
            .unwrap()
            .active_project_id,
        "other"
    );
}

#[test]
fn window_ownership_and_database_sessions_are_isolated() {
    let (directory, windows, workspace) = setup();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    assert!(!Arc::ptr_eq(
        &windows.database("main").unwrap(),
        &windows.database("project-1").unwrap()
    ));
    assert!(windows.bind("project-2", "other").is_err());
    assert!(
        windows
            .save_project(&path, &legacy, "main", workspace.projects[1].clone())
            .is_err()
    );
    assert!(windows.select(&path, &legacy, "main", "other").is_err());
    windows.remove_window("project-1");
    assert!(windows.database("project-1").is_err());
    assert!(windows.database("main").is_ok());
    assert!(windows.bind("project-2", "other").is_ok());
}

#[test]
fn stale_saves_preserve_renames_and_cannot_resurrect_removed_projects() {
    let (directory, windows, workspace) = setup();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    windows
        .rename(&path, &legacy, "project-1", "Renamed".into())
        .unwrap();
    windows
        .save_project(&path, &legacy, "project-1", workspace.projects[1].clone())
        .unwrap();
    assert_eq!(
        windows.load(&path, &legacy, "project-1").unwrap().projects[1].name,
        "Renamed"
    );
    assert!(
        windows
            .remove_project(&path, &legacy, "project-1")
            .unwrap()
            .is_none()
    );
    assert!(
        windows
            .save_project(&path, &legacy, "project-1", workspace.projects[1].clone())
            .is_err()
    );
    assert_eq!(
        windows.load(&path, &legacy, "main").unwrap().projects.len(),
        1
    );
}

#[test]
fn closing_last_query_preserves_an_empty_project_across_relaunch() {
    let (directory, windows, workspace) = setup();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let mut project = workspace.projects[0].clone();
    project.tabs.clear();
    project.active_tab_id.clear();
    windows
        .save_project(&path, &legacy, "main", project)
        .unwrap();
    windows.remove_window("main");
    let restored = windows.load(&path, &legacy, "main").unwrap();
    assert!(restored.projects[0].tabs.is_empty());
    assert!(restored.projects[0].active_tab_id.is_empty());
}

#[test]
fn named_sessions_are_bounded_validated_and_owned_by_the_window() {
    let (_, windows, _) = setup();
    for id in ["", "../console", "spaces here", "\0"] {
        assert!(windows.open_database_session("main", Some(id)).is_err());
    }
    assert!(
        windows
            .open_database_session("main", Some(&"a".repeat(129)))
            .is_err()
    );
    let first = windows
        .open_database_session("main", Some("query-1"))
        .unwrap();
    assert!(Arc::ptr_eq(
        &first,
        &windows.database_session("main", Some("query-1")).unwrap()
    ));
    let second = windows
        .open_database_session("project-1", Some("query-1"))
        .unwrap();
    assert!(!Arc::ptr_eq(&first, &second));
    assert!(!Arc::ptr_eq(&first, &windows.database("main").unwrap()));
    assert!(windows.database_session("main", Some("unknown")).is_err());
    for index in 1..64 {
        windows
            .open_database_session("main", Some(&format!("console:{index}")))
            .unwrap();
    }
    assert!(
        windows
            .open_database_session("main", Some("too-many"))
            .is_err()
    );
    assert!(
        windows
            .open_database_session("main", Some("query-1"))
            .is_ok()
    );
    assert_eq!(windows.remove_window("main").unwrap().len(), 65);
    assert!(windows.database_session("main", Some("query-1")).is_err());
    assert!(
        windows
            .database_session("project-1", Some("query-1"))
            .is_ok()
    );
}
