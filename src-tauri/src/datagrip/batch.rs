use crate::credentials;
use crate::datagrip;
use crate::datagrip::credentials::{self as datagrip_credentials, CredentialImportResult};
use crate::projects::{self, ProjectWorkspace};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectImportStatus {
    pub project_id: String,
    pub name: String,
    pub sources: usize,
    pub credentials: Vec<CredentialImportResult>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchImportStatus {
    pub projects: Vec<ProjectImportStatus>,
    pub warnings: Vec<String>,
}

fn project_id(path: &Path) -> String {
    let hash = path
        .to_string_lossy()
        .as_bytes()
        .iter()
        .fold(0xcbf29ce484222325_u64, |hash, byte| {
            (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3)
        });
    format!("datagrip-project:{hash:016x}")
}

pub fn stage_all(
    app: &str,
    home: &Path,
    workspace_path: &Path,
) -> Result<BatchImportStatus, String> {
    let current = projects::read_workspace_snapshot(workspace_path)?;
    let mut incoming = BTreeMap::new();
    let mut warnings = Vec::new();
    for candidate in datagrip::discover_datagrip_in(home)? {
        let path = std::fs::canonicalize(&candidate.path)
            .map_err(|_| "An original DataGrip configuration is unavailable.".to_string())?;
        let id = project_id(&path);
        if current.projects.iter().any(|project| project.id == id) {
            continue;
        }
        let imported = datagrip::import_file_with_home(&path, Some(home))?;
        if imported.sources.is_empty() {
            continue;
        }
        warnings.extend(imported.warnings);
        let name = candidate
            .label
            .split(" · ")
            .next()
            .unwrap_or("DataGrip")
            .chars()
            .take(110)
            .collect::<String>();
        incoming.entry(id.clone()).or_insert(ProjectWorkspace {
            id,
            name,
            profiles: imported.sources,
            tabs: Vec::new(),
            active_tab_id: String::new(),
            history: Vec::new(),
            snippets: Vec::new(),
            sidebar_width: Some(300.0),
            schema_cache: BTreeMap::new(),
        });
    }
    if incoming.is_empty() {
        return Ok(BatchImportStatus {
            projects: Vec::new(),
            warnings: vec!["No additional PostgreSQL DataGrip projects were found.".into()],
        });
    }
    let queued =
        projects::stage_datagrip_projects(workspace_path, incoming.values().cloned().collect())?;
    if queued.is_empty() {
        return Ok(BatchImportStatus {
            projects: Vec::new(),
            warnings,
        });
    }
    let staged =
        projects::read_workspace_snapshot(&workspace_path.with_file_name("datagrip-imports.json"))?;
    let mut reports = Vec::new();
    for id in queued {
        let Some(project) = staged.projects.iter().find(|project| project.id == id) else {
            continue;
        };
        for source in &project.profiles {
            let explicit = incoming.get(&id).and_then(|project| {
                project
                    .profiles
                    .iter()
                    .find(|original| original.id == source.id)
            });
            if explicit.is_none_or(|original| {
                original.config.password.is_empty()
                    && original
                        .config
                        .ssh
                        .as_ref()
                        .is_none_or(|ssh| ssh.password.is_empty() && ssh.passphrase.is_empty())
            }) {
                continue;
            }
            match datagrip::credential_source(source).and_then(|fresh| {
                let mut secrets = credentials::load(app, &id, &source.id, &source.config)?;
                if !fresh.config.password.is_empty() {
                    secrets.password = fresh.config.password;
                }
                if let Some(ssh) = fresh.config.ssh {
                    if !ssh.password.is_empty() {
                        secrets.ssh_password = ssh.password;
                    }
                    if !ssh.passphrase.is_empty() {
                        secrets.ssh_passphrase = ssh.passphrase;
                    }
                }
                credentials::save(app, &id, &source.id, &source.config, secrets)
            }) {
                Ok(()) => {}
                Err(error) => warnings.push(format!(
                    "Could not copy explicit credentials for {}: {error}",
                    source.config.name
                )),
            }
        }
        reports.push(ProjectImportStatus {
            project_id: id,
            name: project.name.clone(),
            sources: project.profiles.len(),
            credentials: datagrip_credentials::import_saved_credentials(
                app,
                &project.id,
                &project.profiles,
            ),
        });
    }
    Ok(BatchImportStatus {
        projects: reports,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staging_waits_for_activation_and_reports_profiles_without_an_original_credential_identity() {
        let home = tempfile::tempdir().unwrap();
        let origin = home
            .path()
            .join(".config/JetBrains/DataGrip2025.3/options/dataSources.xml");
        std::fs::create_dir_all(origin.parent().unwrap()).unwrap();
        std::fs::write(&origin, r#"<data-sources><data-source name="Reporting"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://db.example.test/report</jdbc-url></data-source></data-sources>"#).unwrap();
        let path = home.path().join("projects.json");
        let legacy = home.path().join("connections.json");
        let original = projects::load_workspace(&path, &legacy).unwrap();
        let before = std::fs::read(&path).unwrap();
        let staged = stage_all("owned.batch.fixture", home.path(), &path).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(staged.projects.len(), 1);
        let project = &staged.projects[0];
        assert_eq!(project.sources, 1);
        let credentials = &project.credentials[0];
        assert_eq!(credentials.name, "Reporting");
        assert!(
            !credentials.database_password
                && !credentials.ssh_password
                && !credentials.ssh_passphrase
        );
        assert!(!credentials.warnings.is_empty());
        let workspace = projects::activate_staged_projects(&path, &legacy).unwrap();
        assert_eq!(workspace.active_project_id, original.active_project_id);
        assert_eq!(workspace.projects.len(), original.projects.len() + 1);
        let imported = workspace
            .projects
            .iter()
            .find(|entry| entry.id == project.project_id)
            .unwrap();
        assert_eq!(imported.profiles[0].config.database, "report");
        assert!(
            stage_all("owned.batch.fixture", home.path(), &path)
                .unwrap()
                .projects
                .is_empty()
        );
    }

    #[test]
    fn repeated_discovery_preserves_existing_project_sources_and_unsaved_sql() {
        let home = tempfile::tempdir().unwrap();
        let origin = home
            .path()
            .join(".config/JetBrains/DataGrip2025.3/options/dataSources.xml");
        std::fs::create_dir_all(origin.parent().unwrap()).unwrap();
        std::fs::write(&origin, "<data-sources><data-source name=\"Original\" uuid=\"batch-fixture\"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://localhost/postgres</jdbc-url><user-name>reader</user-name></data-source></data-sources>").unwrap();
        let sources = datagrip::import_file_with_home(&origin, Some(home.path()))
            .unwrap()
            .sources;
        let mut workspace = projects::default_workspace(sources);
        workspace.active_project_id = project_id(&std::fs::canonicalize(&origin).unwrap());
        workspace.projects[0]
            .id
            .clone_from(&workspace.active_project_id);
        workspace.projects[0].tabs[0].sql = "SELECT 'unsaved draft';".into();
        workspace.projects[0].profiles[0].config.name = "Locally edited".into();
        let path = home.path().join("projects.json");
        projects::save_workspace(&path, workspace).unwrap();
        let before = std::fs::read(&path).unwrap();
        let result = stage_all("owned.batch.fixture", home.path(), &path).unwrap();
        assert!(result.projects.is_empty());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert!(!path.with_file_name("datagrip-imports.json").exists());
    }
}
