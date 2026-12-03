use super::workspace::{profiles_path, workspace_path};
use crate::datagrip::{batch as datagrip_batch, credentials as datagrip_credentials};
use crate::{
    application_context, data_directory,
    datagrip::{self, ConfigurationCandidate, ImportResult, ImportedSource},
    home_and_identity,
    projects::{self, ProjectWorkspace},
    windows::ProjectWindows,
};
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub(crate) async fn import_datagrip_credentials(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, ProjectWindows>,
    profile_ids: Vec<String>,
) -> Result<Vec<datagrip_credentials::CredentialImportResult>, String> {
    let _operation = state.operations.lock().await;
    let workspace = state.load(
        &workspace_path(&app)?,
        &profiles_path(&app)?,
        window.label(),
    )?;
    let project = workspace
        .projects
        .into_iter()
        .find(|project| project.id == workspace.active_project_id)
        .ok_or_else(|| "This project no longer exists.".to_string())?;
    let profiles = selected_credential_profiles(&project, &profile_ids)?;
    let identity = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || {
        datagrip_credentials::import_saved_credentials(&identity, &project.id, &profiles)
    })
    .await
    .map_err(|_| "The DataGrip credential migration could not complete.".to_string())
}

fn selected_credential_profiles(
    project: &ProjectWorkspace,
    profile_ids: &[String],
) -> Result<Vec<ImportedSource>, String> {
    if profile_ids.is_empty() || profile_ids.len() > 1_000 {
        return Err("Choose between 1 and 1,000 saved DataGrip sources.".into());
    }
    let mut profiles = Vec::new();
    let mut selected = std::collections::BTreeSet::new();
    for id in profile_ids {
        if !selected.insert(id.clone()) {
            continue;
        }
        let profile = project
            .profiles
            .iter()
            .find(|profile| profile.id == *id)
            .ok_or_else(|| "A selected data source does not belong to this project.".to_string())?;
        profiles.push(profile.clone());
    }
    Ok(profiles)
}

pub fn migrate_datagrip_passwords(
    profile_ids: &[String],
) -> Result<Vec<datagrip_credentials::CredentialImportResult>, String> {
    #[cfg(target_os = "macos")]
    {
        let context = application_context::<tauri::Wry>();
        let identity = context.config().identifier.clone();
        let home = std::env::var_os("HOME")
            .ok_or_else(|| "The application data directory is unavailable.".to_string())?;
        let directory = std::path::PathBuf::from(home)
            .join("Library/Application Support")
            .join(&identity);
        let path = directory.join("projects.json");
        if !path.is_file() {
            return Err("Open a BirdSQL project and import its DataGrip settings first.".into());
        }
        let workspace = projects::load_workspace(&path, &directory.join("connections.json"))?;
        let project = workspace
            .projects
            .iter()
            .find(|project| project.id == workspace.active_project_id)
            .ok_or_else(|| "The active project is unavailable.".to_string())?;
        let profiles = selected_credential_profiles(project, profile_ids)?;
        Ok(datagrip_credentials::import_saved_credentials(
            &identity,
            &project.id,
            &profiles,
        ))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = profile_ids;
        Err("Copying DataGrip's saved credentials requires macOS Keychain.".into())
    }
}

pub fn import_all_datagrip_projects() -> Result<datagrip_batch::BatchImportStatus, String> {
    let (home, identity) = home_and_identity()?;
    let path = data_directory(&home, &identity).join("projects.json");
    datagrip_batch::stage_all(&identity, &home, &path)
}

#[tauri::command]
pub(crate) async fn discover_datagrip() -> Result<Vec<ConfigurationCandidate>, String> {
    tauri::async_runtime::spawn_blocking(datagrip::discover_datagrip)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn import_datagrip_xml(xml: String) -> Result<ImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || datagrip::parse_datagrip_xml(&xml, None))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn import_datagrip_file(
    app: tauri::AppHandle,
    path: Option<String>,
) -> Result<Option<ImportResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = match path {
            Some(path) => std::path::PathBuf::from(path),
            None => {
                let selected = app
                    .dialog()
                    .file()
                    .set_title("Import DataGrip data sources")
                    .add_filter("DataGrip configuration", &["xml", "zip"])
                    .blocking_pick_file();
                let Some(selected) = selected else {
                    return Ok(None);
                };
                selected.into_path().map_err(|error| error.to_string())?
            }
        };
        datagrip::import_file(&path).map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod credential_selection_tests {
    use super::*;

    #[test]
    fn migration_selects_only_owned_profiles_and_rejects_foreign_or_empty_requests() {
        let sources = datagrip::parse_datagrip_xml(
            "<data-sources><data-source name=\"Owned\" uuid=\"owned\"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://localhost/postgres</jdbc-url><user-name>reader</user-name></data-source></data-sources>",
            None,
        )
        .unwrap()
        .sources;
        let workspace = projects::default_workspace(sources);
        let project = &workspace.projects[0];
        assert!(selected_credential_profiles(project, &[]).is_err());
        assert!(selected_credential_profiles(project, &["foreign".into()]).is_err());
        assert!(
            selected_credential_profiles(project, &["datagrip:owned".into(), "foreign".into()])
                .is_err()
        );
        assert!(
            selected_credential_profiles(project, &vec!["datagrip:owned".into(); 1_001]).is_err()
        );
        let profiles = selected_credential_profiles(
            project,
            &["datagrip:owned".into(), "datagrip:owned".into()],
        )
        .unwrap();
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].id, "datagrip:owned");
    }
}
