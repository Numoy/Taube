use super::{
    ProjectWorkspace, WorkspaceState, load_workspace, prepare_workspace, read_workspace_snapshot,
    save_workspace,
};
use std::collections::BTreeSet;
use std::fs;
use std::fs::File;
use std::path::Path;

fn imported_project_name(name: &str, names: &mut BTreeSet<String>) -> String {
    if names.insert(name.to_lowercase()) {
        return name.to_string();
    }
    for number in 1.. {
        let suffix = if number == 1 {
            " (DataGrip)".to_string()
        } else {
            format!(" (DataGrip {number})")
        };
        let name = format!(
            "{}{}",
            name.chars()
                .take(120 - suffix.chars().count())
                .collect::<String>(),
            suffix
        );
        if names.insert(name.to_lowercase()) {
            return name;
        }
    }
    unreachable!()
}

fn merge_staged_projects(
    mut workspace: WorkspaceState,
    projects: Vec<ProjectWorkspace>,
) -> Result<WorkspaceState, String> {
    let mut ids = workspace
        .projects
        .iter()
        .map(|project| project.id.clone())
        .collect::<BTreeSet<_>>();
    let mut names = workspace
        .projects
        .iter()
        .map(|project| project.name.to_lowercase())
        .collect::<BTreeSet<_>>();
    for mut project in projects {
        if ids.insert(project.id.clone()) {
            project.name = imported_project_name(&project.name, &mut names);
            workspace.projects.push(project);
        }
    }
    prepare_workspace(workspace)
}

fn pending_imports(path: &Path) -> Result<Option<WorkspaceState>, String> {
    match File::open(path) {
        Ok(_) => read_workspace_snapshot(path).map(Some).map_err(|error| {
            format!("The pending DataGrip project import could not be read: {error}")
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("The pending DataGrip project import could not be read.".into()),
    }
}

pub fn stage_datagrip_projects(
    path: &Path,
    incoming: Vec<ProjectWorkspace>,
) -> Result<Vec<String>, String> {
    let workspace = read_workspace_snapshot(path)?;
    let pending_path = path.with_file_name("datagrip-imports.json");
    let pending = pending_imports(&pending_path)?;
    let mut queued = pending.map(|pending| pending.projects).unwrap_or_default();
    let existing = workspace
        .projects
        .iter()
        .map(|project| project.id.clone())
        .collect::<BTreeSet<_>>();
    queued.retain(|project| !existing.contains(&project.id));
    let mut ids = queued
        .iter()
        .map(|project| project.id.clone())
        .collect::<BTreeSet<_>>();
    let mut names = workspace
        .projects
        .iter()
        .chain(queued.iter())
        .map(|project| project.name.to_lowercase())
        .collect::<BTreeSet<_>>();
    let mut accepted = Vec::new();
    for mut project in incoming {
        if existing.contains(&project.id) {
            continue;
        }
        if !accepted.contains(&project.id) {
            accepted.push(project.id.clone());
        }
        if ids.insert(project.id.clone()) {
            project.name = imported_project_name(&project.name, &mut names);
            queued.push(project);
        }
    }
    if !queued.is_empty() {
        merge_staged_projects(workspace, queued.clone())?;
        let active_project_id = queued[0].id.clone();
        save_workspace(
            &pending_path,
            WorkspaceState {
                version: 1,
                active_project_id,
                projects: queued,
            },
        )?;
    }
    Ok(accepted)
}

pub fn activate_staged_projects(path: &Path, legacy_path: &Path) -> Result<WorkspaceState, String> {
    let workspace = load_workspace(path, legacy_path)?;
    if path.file_name().and_then(|name| name.to_str()) != Some("projects.json") {
        return Ok(workspace);
    }
    let pending_path = path.with_file_name("datagrip-imports.json");
    let Some(pending) = pending_imports(&pending_path)? else {
        return Ok(workspace);
    };
    let workspace = merge_staged_projects(workspace, pending.projects)?;
    let workspace = save_workspace(path, workspace)?;
    fs::remove_file(&pending_path).map_err(|_| "The DataGrip projects were imported, but their pending import could not be cleared. Restart to retry.".to_string())?;
    Ok(workspace)
}
