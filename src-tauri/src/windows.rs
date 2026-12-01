use crate::database::{AppError, DatabaseService, SessionTransition};
use crate::grid::TransactionStatus;
use crate::projects::{self, ProjectWorkspace, WorkspaceState};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::{Arc, Mutex};

type DatabaseSessions = Vec<(Option<String>, Arc<DatabaseService>)>;

#[derive(Default)]
struct WindowSession {
    project: String,
    database: Arc<DatabaseService>,
    consoles: BTreeMap<String, Arc<DatabaseService>>,
    transitioning: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseSessionStatus {
    pub session_id: Option<String>,
    pub transaction: Option<TransactionStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
}

struct WindowTransition<'a> {
    windows: &'a ProjectWindows,
    label: String,
}

impl Drop for WindowTransition<'_> {
    fn drop(&mut self) {
        if let Ok(mut sessions) = self.windows.sessions.lock()
            && let Some(session) = sessions.get_mut(&self.label)
        {
            session.transitioning = false;
        }
    }
}

#[derive(Default)]
pub struct ProjectWindows {
    sessions: Mutex<BTreeMap<String, WindowSession>>,
    pub operations: tokio::sync::Mutex<()>,
    pub quit: Mutex<crate::shutdown::Shutdown>,
}

impl ProjectWindows {
    pub fn database(&self, label: &str) -> Result<Arc<DatabaseService>, String> {
        self.database_session(label, None)
    }

    pub fn database_session(
        &self,
        label: &str,
        session_id: Option<&str>,
    ) -> Result<Arc<DatabaseService>, String> {
        validate_session_id(session_id)?;
        let sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        let session = sessions
            .get(label)
            .ok_or_else(|| "Open a project before connecting.".to_string())?;
        if session.transitioning {
            return Err("A project or console change is already in progress.".into());
        }
        match session_id {
            Some(id) => session
                .consoles
                .get(id)
                .cloned()
                .ok_or_else(|| "Connect this console before using its session.".into()),
            None => Ok(session.database.clone()),
        }
    }

    pub fn open_database_session(
        &self,
        label: &str,
        session_id: Option<&str>,
    ) -> Result<Arc<DatabaseService>, String> {
        validate_session_id(session_id)?;
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        let session = sessions
            .get_mut(label)
            .ok_or_else(|| "Open a project before connecting.".to_string())?;
        if session.transitioning {
            return Err("A project or console change is already in progress.".into());
        }
        let Some(id) = session_id else {
            return Ok(session.database.clone());
        };
        if !session.consoles.contains_key(id) && session.consoles.len() >= 64 {
            return Err("Close an independent console session before opening another one.".into());
        }
        Ok(session.consoles.entry(id.to_string()).or_default().clone())
    }

    pub fn database_by_connection(
        &self,
        label: &str,
        connection_id: &str,
    ) -> Result<Arc<DatabaseService>, String> {
        self.databases(label)?
            .into_iter()
            .find_map(|(_, database)| {
                database
                    .check_session(connection_id)
                    .is_ok()
                    .then_some(database)
            })
            .ok_or_else(|| "The database connection changed. Reopen the query assistant.".into())
    }

    fn databases(&self, label: &str) -> Result<DatabaseSessions, String> {
        let sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        let session = sessions
            .get(label)
            .ok_or_else(|| "Open a project before connecting.".to_string())?;
        if session.transitioning {
            return Err("A project or console change is already in progress.".into());
        }
        Ok(std::iter::once((None, session.database.clone()))
            .chain(
                session
                    .consoles
                    .iter()
                    .map(|(id, database)| (Some(id.clone()), database.clone())),
            )
            .collect())
    }

    fn begin_transition(
        &self,
        label: &str,
    ) -> Result<(WindowTransition<'_>, DatabaseSessions), String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        let session = sessions
            .get_mut(label)
            .ok_or_else(|| "Open a project before connecting.".to_string())?;
        if session.transitioning {
            return Err("A project or console change is already in progress.".into());
        }
        session.transitioning = true;
        let databases = std::iter::once((None, session.database.clone()))
            .chain(
                session
                    .consoles
                    .iter()
                    .map(|(id, database)| (Some(id.clone()), database.clone())),
            )
            .collect();
        Ok((
            WindowTransition {
                windows: self,
                label: label.to_string(),
            },
            databases,
        ))
    }

    pub async fn database_session_statuses(
        &self,
        label: &str,
    ) -> Result<Vec<DatabaseSessionStatus>, String> {
        let mut statuses = Vec::new();
        for (session_id, database) in self.databases(label)? {
            let (transaction, error) = match database.session_transaction_status().await {
                Ok(transaction) => (transaction, None),
                Err(error) => (None, Some(error)),
            };
            statuses.push(DatabaseSessionStatus {
                session_id,
                transaction,
                error,
            });
        }
        Ok(statuses)
    }

    pub async fn close_database_session(
        &self,
        label: &str,
        session_id: &str,
    ) -> Result<(), AppError> {
        validate_session_id(Some(session_id)).map_err(AppError::message)?;
        let (_window, databases) = self.begin_transition(label).map_err(AppError::message)?;
        let Some(database) = databases
            .into_iter()
            .find_map(|(id, database)| (id.as_deref() == Some(session_id)).then_some(database))
        else {
            return Ok(());
        };
        let transition = database.prepare_transition().await?;
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| AppError::message("Project windows are unavailable."))?;
        let session = sessions
            .get_mut(label)
            .ok_or_else(|| AppError::message("This project window has closed."))?;
        transition.disconnect(true)?;
        session.consoles.remove(session_id);
        Ok(())
    }

    async fn transitions(
        &self,
        label: &str,
    ) -> Result<(WindowTransition<'_>, Vec<SessionTransition>), String> {
        let (window, databases) = self.begin_transition(label)?;
        let mut transitions = Vec::new();
        for (_, database) in databases {
            transitions.push(
                database
                    .prepare_transition()
                    .await
                    .map_err(|error| error.message)?,
            );
        }
        Ok((window, transitions))
    }

    pub async fn disconnect_after<T>(
        &self,
        label: &str,
        mutate: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        self.disconnect_after_async(label, async { mutate() }).await
    }

    pub async fn disconnect_after_async<T>(
        &self,
        label: &str,
        action: impl std::future::Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let (_window, transitions) = self.transitions(label).await?;
        let result = action.await?;
        for transition in transitions {
            transition.disconnect(true).map_err(|error| error.message)?;
        }
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        let session = sessions
            .get_mut(label)
            .ok_or_else(|| "This project window has closed.".to_string())?;
        session.database = Arc::default();
        session.consoles.clear();
        Ok(result)
    }

    pub async fn run_database_tool<T>(
        &self,
        label: &str,
        action: impl std::future::Future<Output = Result<T, AppError>>,
    ) -> Result<T, AppError> {
        let (_window, _transitions) = self.transitions(label).await.map_err(AppError::message)?;
        action.await
    }

    pub async fn verify_idle(&self, label: &str) -> Result<(), String> {
        let (_window, _transitions) = self.transitions(label).await?;
        Ok(())
    }

    pub fn owner(&self, project: &str) -> Option<String> {
        self.sessions
            .lock()
            .ok()?
            .iter()
            .find(|(_, session)| session.project == project)
            .map(|(label, _)| label.clone())
    }

    pub fn bind(&self, label: &str, project: &str) -> Result<(), String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        if sessions
            .iter()
            .any(|(other, session)| other != label && session.project == project)
        {
            return Err("This project is already open in another window.".into());
        }
        sessions.entry(label.to_string()).or_default().project = project.to_string();
        Ok(())
    }

    pub fn remove_window(&self, label: &str) -> Option<Vec<Arc<DatabaseService>>> {
        self.sessions.lock().ok()?.remove(label).map(|session| {
            std::iter::once(session.database)
                .chain(session.consoles.into_values())
                .collect()
        })
    }

    pub fn with_open_projects<T>(
        &self,
        run: impl FnOnce(&BTreeSet<String>) -> Result<T, String>,
    ) -> Result<T, String> {
        let sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        run(&sessions
            .values()
            .map(|session| session.project.clone())
            .collect())
    }

    pub fn load(&self, path: &Path, legacy: &Path, label: &str) -> Result<WorkspaceState, String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        let mut workspace = projects::load_workspace(path, legacy)?;
        if !sessions.contains_key(label) {
            if sessions
                .values()
                .any(|session| session.project == workspace.active_project_id)
            {
                return Err("The project is already open in another window.".into());
            }
            sessions.insert(
                label.to_string(),
                WindowSession {
                    project: workspace.active_project_id.clone(),
                    ..Default::default()
                },
            );
        }
        workspace.active_project_id = sessions[label].project.clone();
        if !workspace
            .projects
            .iter()
            .any(|project| project.id == workspace.active_project_id)
        {
            return Err("This project no longer exists.".into());
        }
        Ok(workspace)
    }

    pub fn save_project(
        &self,
        path: &Path,
        legacy: &Path,
        label: &str,
        mut project: ProjectWorkspace,
    ) -> Result<WorkspaceState, String> {
        let sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        let session = sessions
            .get(label)
            .ok_or_else(|| "Open a project first.".to_string())?;
        if session.project != project.id {
            return Err("This project belongs to a different window.".into());
        }
        let mut workspace = projects::load_workspace(path, legacy)?;
        let current = workspace
            .projects
            .iter_mut()
            .find(|current| current.id == project.id)
            .ok_or_else(|| "This project no longer exists.".to_string())?;
        project.name.clone_from(&current.name);
        *current = project;
        let mut saved = projects::save_workspace(path, workspace)?;
        saved.active_project_id.clone_from(&session.project);
        Ok(saved)
    }

    pub fn add(
        &self,
        path: &Path,
        legacy: &Path,
        label: &str,
        project: ProjectWorkspace,
        activate: bool,
    ) -> Result<WorkspaceState, String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        let current_id = sessions
            .get(label)
            .ok_or_else(|| "Open a project first.".to_string())?
            .project
            .clone();
        let mut workspace = projects::load_workspace(path, legacy)?;
        if workspace.projects.iter().any(|current| {
            current.id == project.id || current.name.to_lowercase() == project.name.to_lowercase()
        }) {
            return Err("A project with this name or identifier already exists.".into());
        }
        let new_id = project.id.clone();
        workspace.projects.push(project);
        if activate {
            workspace.active_project_id.clone_from(&new_id);
        }
        let mut saved = projects::save_workspace(path, workspace)?;
        if activate {
            sessions.get_mut(label).unwrap().project.clone_from(&new_id);
        }
        saved.active_project_id = if activate { new_id } else { current_id };
        Ok(saved)
    }

    pub fn select(
        &self,
        path: &Path,
        legacy: &Path,
        label: &str,
        id: &str,
    ) -> Result<WorkspaceState, String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        if sessions
            .iter()
            .any(|(other, session)| other != label && session.project == id)
        {
            return Err("This project is already open in another window.".into());
        }
        let mut workspace = projects::load_workspace(path, legacy)?;
        if !workspace.projects.iter().any(|project| project.id == id) {
            return Err("This project no longer exists.".into());
        }
        workspace.active_project_id = id.to_string();
        let saved = projects::save_workspace(path, workspace)?;
        sessions
            .get_mut(label)
            .ok_or_else(|| "Open a project first.".to_string())?
            .project = id.to_string();
        Ok(saved)
    }

    pub fn rename(
        &self,
        path: &Path,
        legacy: &Path,
        label: &str,
        name: String,
    ) -> Result<WorkspaceState, String> {
        let sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        let id = &sessions
            .get(label)
            .ok_or_else(|| "Open a project first.".to_string())?
            .project;
        let mut workspace = projects::load_workspace(path, legacy)?;
        if workspace
            .projects
            .iter()
            .any(|project| project.id != *id && project.name.to_lowercase() == name.to_lowercase())
        {
            return Err("A project with this name already exists.".into());
        }
        workspace
            .projects
            .iter_mut()
            .find(|project| project.id == *id)
            .ok_or_else(|| "This project no longer exists.".to_string())?
            .name = name;
        let mut saved = projects::save_workspace(path, workspace)?;
        saved.active_project_id.clone_from(id);
        Ok(saved)
    }

    pub fn remove_project(
        &self,
        path: &Path,
        legacy: &Path,
        label: &str,
    ) -> Result<Option<WorkspaceState>, String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "Project windows are unavailable.".to_string())?;
        let id = sessions
            .get(label)
            .ok_or_else(|| "Open a project first.".to_string())?
            .project
            .clone();
        let mut workspace = projects::load_workspace(path, legacy)?;
        if workspace.projects.len() < 2 {
            return Err("Keep at least one project.".into());
        }
        workspace.projects.retain(|project| project.id != id);
        let next = workspace
            .projects
            .iter()
            .find(|project| {
                !sessions
                    .values()
                    .any(|session| session.project == project.id)
            })
            .map(|project| project.id.clone());
        if workspace.active_project_id == id {
            workspace
                .active_project_id
                .clone_from(&workspace.projects[0].id);
        }
        let mut saved = projects::save_workspace(path, workspace)?;
        if let Some(next) = next {
            sessions.get_mut(label).unwrap().project.clone_from(&next);
            saved.active_project_id = next;
            Ok(Some(saved))
        } else {
            Ok(None)
        }
    }
}

fn validate_session_id(session_id: Option<&str>) -> Result<(), String> {
    if session_id.is_some_and(|id| {
        id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_:".contains(&byte))
    }) {
        return Err("Choose a valid console session identifier.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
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
}
