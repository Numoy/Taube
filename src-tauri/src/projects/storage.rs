use super::{WorkspaceState, default_workspace, prepare_workspace};
use crate::datagrip::load_profiles;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;

const WORKSPACE_LIMIT: usize = 32 * 1024 * 1024;

pub fn read_workspace_snapshot(path: &Path) -> Result<WorkspaceState, String> {
    let file =
        File::open(path).map_err(|_| "Could not read the saved project workspace.".to_string())?;
    let mut bytes = Vec::new();
    file.take(WORKSPACE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the saved project workspace.".to_string())?;
    if bytes.len() > WORKSPACE_LIMIT {
        return Err("The project workspace exceeds the 32 MiB storage limit.".into());
    }
    let workspace = serde_json::from_slice(&bytes)
        .map_err(|_| "The saved project workspace is invalid.".to_string())?;
    prepare_workspace(workspace)
}

pub fn load_workspace(path: &Path, legacy_path: &Path) -> Result<WorkspaceState, String> {
    match File::open(path) {
        Ok(_) => read_workspace_snapshot(path),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            save_workspace(path, default_workspace(load_profiles(legacy_path)?))
        }
        Err(_) => Err("Could not read the saved project workspace.".into()),
    }
}

pub fn save_workspace(path: &Path, workspace: WorkspaceState) -> Result<WorkspaceState, String> {
    let workspace = prepare_workspace(workspace)?;
    let bytes = serde_json::to_vec_pretty(&workspace)
        .map_err(|_| "Could not serialize the project workspace.".to_string())?;
    if bytes.len() > WORKSPACE_LIMIT {
        return Err("The project workspace exceeds the 32 MiB storage limit.".into());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "Project workspace storage requires a parent directory.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|_| "Could not create the project workspace directory.".to_string())?;
    let mut staging = tempfile::Builder::new();
    staging.prefix(".projects-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        staging.permissions(fs::Permissions::from_mode(0o600));
    }
    let mut temporary = staging
        .tempfile_in(parent)
        .map_err(|_| "Could not create a temporary project workspace file.".to_string())?;
    temporary
        .as_file_mut()
        .write_all(&bytes)
        .and_then(|()| temporary.as_file().sync_all())
        .map_err(|_| "Could not save the project workspace.".to_string())?;
    temporary
        .persist(path)
        .map(|_| workspace)
        .map_err(|_| "Could not replace the saved project workspace.".to_string())
}
