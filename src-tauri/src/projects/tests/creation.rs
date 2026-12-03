use crate::ipc::tests as ipc_tests;
use crate::ipc::tests::{app, invoke, window};
use crate::ipc::workspace::{create_project_with_window, profiles_path, workspace_path};
use crate::projects::{self, ProjectWorkspace};
use crate::windows::ProjectWindows;
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::{Listener, Manager, WebviewWindow, test::MockRuntime};

fn setup() -> (
    tempfile::TempDir,
    tauri::App<MockRuntime>,
    WebviewWindow<MockRuntime>,
) {
    let directory = tempfile::tempdir().unwrap();
    let app = app(directory.path());
    let window = window(&app, "main");
    app.state::<ProjectWindows>()
        .load(
            &workspace_path(app.handle()).unwrap(),
            &profiles_path(app.handle()).unwrap(),
            "main",
        )
        .unwrap();
    (directory, app, window)
}

fn project(id: &str) -> ProjectWorkspace {
    let mut project = projects::default_workspace(Vec::new()).projects.remove(0);
    project.id = id.into();
    project.name = format!("Project {id}");
    project.tabs[0].sql = "SELECT 'unsaved 水';".into();
    project
}

fn notifications(target: &impl Listener<MockRuntime>) -> Arc<AtomicUsize> {
    let count = Arc::new(AtomicUsize::new(0));
    let observed = count.clone();
    target.listen("projects-changed", move |_| {
        observed.fetch_add(1, Ordering::SeqCst);
    });
    count
}

#[test]
fn creation_command_returns_saved_workspace_and_successful_window_outcome() {
    let (_directory, app, window) = setup();
    let count = notifications(&app);
    let first = invoke(
        &window,
        "create_project",
        json!({"project": project("first"), "separateWindow": false}),
    )
    .unwrap();
    assert_eq!(first["workspace"]["activeProjectId"], "first");
    assert_eq!(first["workspace"]["projects"].as_array().unwrap().len(), 2);
    assert!(first["windowWarning"].is_null());

    let second = invoke(
        &window,
        "create_project",
        json!({"project": project("second"), "separateWindow": true}),
    )
    .unwrap();
    assert_eq!(second["workspace"]["activeProjectId"], "first");
    assert_eq!(second["workspace"]["projects"].as_array().unwrap().len(), 3);
    assert!(second["windowWarning"].is_null());
    let state = app.state::<ProjectWindows>();
    let owner = state.owner("second").unwrap();
    assert_ne!(owner, "main");
    assert!(app.get_webview_window(&owner).is_some());
    assert_eq!(count.load(Ordering::SeqCst), 2);
    let saved = projects::read_workspace_snapshot(&workspace_path(app.handle()).unwrap()).unwrap();
    assert_eq!(saved.active_project_id, "first");
    assert_eq!(saved.projects[2].tabs[0].sql, "SELECT 'unsaved 水';");
}

#[test]
fn failed_window_launch_preserves_creation_notifies_other_windows_and_can_be_retried() {
    let (_directory, app, window) = setup();
    let state = app.state::<ProjectWindows>();
    let path = workspace_path(app.handle()).unwrap();
    let legacy = profiles_path(app.handle()).unwrap();
    state
        .add(&path, &legacy, "main", project("other"), false)
        .unwrap();
    let other_window = ipc_tests::window(&app, "other-window");
    state.bind("other-window", "other").unwrap();
    let count = notifications(&other_window);
    let caller_database = state.database("main").unwrap();
    let result = tauri::async_runtime::block_on(create_project_with_window(
        app.handle(),
        &window,
        &state,
        project("saved"),
        true,
        |id| {
            assert_eq!(id, "saved");
            assert!(
                projects::read_workspace_snapshot(&path)
                    .unwrap()
                    .projects
                    .iter()
                    .any(|project| project.id == id)
            );
            Err("Window service unavailable".into())
        },
    ))
    .unwrap();
    assert_eq!(
        result.window_warning.as_deref(),
        Some("Window service unavailable")
    );
    assert_eq!(result.workspace.active_project_id, "default");
    assert_eq!(result.workspace.projects.len(), 3);
    assert!(Arc::ptr_eq(
        &caller_database,
        &state.database("main").unwrap()
    ));
    assert_eq!(count.load(Ordering::SeqCst), 1);
    assert_eq!(state.owner("saved"), None);
    let other = state.load(&path, &legacy, "other-window").unwrap();
    assert_eq!(other.active_project_id, "other");
    assert_eq!(other.projects[2].tabs[0].sql, "SELECT 'unsaved 水';");
    state
        .save_project(&path, &legacy, "other-window", other.projects[1].clone())
        .unwrap();

    let retry = invoke(&window, "open_project_window", json!({"id": "saved"})).unwrap();
    assert_eq!(retry["activeProjectId"], "default");
    assert_eq!(retry["projects"].as_array().unwrap().len(), 3);
    assert!(state.owner("saved").is_some());
    assert_eq!(
        projects::read_workspace_snapshot(&path)
            .unwrap()
            .projects
            .len(),
        3
    );
}

#[cfg(unix)]
#[test]
fn creation_storage_failure_remains_an_error_without_changing_projects_or_windows() {
    use std::os::unix::fs::PermissionsExt;

    let (_directory, app, window) = setup();
    let state = app.state::<ProjectWindows>();
    let path = workspace_path(app.handle()).unwrap();
    let original = std::fs::read(&path).unwrap();
    let count = notifications(&app);
    let parent = path.parent().unwrap();
    let permissions = std::fs::metadata(parent).unwrap().permissions();
    std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o500)).unwrap();
    let result = invoke(
        &window,
        "create_project",
        json!({"project": project("unsaved"), "separateWindow": true}),
    );
    std::fs::set_permissions(parent, permissions).unwrap();
    assert!(
        result
            .unwrap_err()
            .as_str()
            .unwrap()
            .contains("temporary project workspace file")
    );
    assert_eq!(std::fs::read(&path).unwrap(), original);
    assert_eq!(state.owner("unsaved"), None);
    assert_eq!(state.owner("default").as_deref(), Some("main"));
    assert_eq!(count.load(Ordering::SeqCst), 0);
}
