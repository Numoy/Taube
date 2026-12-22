use crate::projects::{ProjectWorkspace, WorkspaceState, prepare_workspace};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;

pub const PACKAGE_LIMIT: usize = 32 * 1024 * 1024;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PortableProject {
    pub format: String,
    pub version: u32,
    pub project: ProjectWorkspace,
    #[serde(default)]
    pub preferences: serde_json::Value,
}

pub fn sanitize(mut package: PortableProject) -> Result<PortableProject, String> {
    if package.format != "taube-project" || package.version != 1 {
        return Err("This Taube project format is not supported.".into());
    }
    let mut source_ids = BTreeSet::new();
    for source in &package.project.profiles {
        if source.id.trim().is_empty()
            || source.id.chars().any(char::is_control)
            || !source_ids.insert(source.id.as_str())
        {
            return Err(
                "The project contains an invalid or duplicate connection identifier.".into(),
            );
        }
    }
    if package.project.tabs.iter().any(|tab| {
        tab.data_source_id
            .as_ref()
            .is_some_and(|id| !source_ids.contains(id.as_str()))
    }) {
        return Err("A SQL document refers to a connection missing from the project.".into());
    }
    package.project.history.clear();
    package.project.schema_cache.clear();
    for profile in &mut package.project.profiles {
        profile.config.password.clear();
        profile.config.mcp_access = false;
        profile.config.ssl_root_cert = None;
        profile.config.ssl_client_cert = None;
        profile.config.ssl_client_key = None;
        profile.config.credential_sources = None;
        if let Some(ssh) = &mut profile.config.ssh {
            ssh.password.clear();
            ssh.passphrase.clear();
            ssh.private_key = None;
            ssh.known_hosts_path = None;
            ssh.agent_socket_path = None;
        }
        profile.source_path = None;
        profile.source_id = None;
        profile.ssh_credential_reference = None;
    }
    for tab in &mut package.project.tabs {
        tab.path = None;
        tab.recovered_edits.clear();
        tab.transaction_interrupted = false;
        tab.pinned_result_recipes.clear();
        tab.selected_pinned_result_id = None;
    }
    let mut preferences = serde_json::Map::new();
    if let Some(values) = package.preferences.as_object() {
        for key in [
            "theme",
            "editorFontSize",
            "density",
            "defaultPageSize",
            "executionBehavior",
        ] {
            if let Some(value) = values.get(key)
                && (value.is_string() || value.is_number())
            {
                if value.to_string().len() > 100 {
                    return Err("A project preference is too large.".into());
                }
                preferences.insert(key.into(), value.clone());
            }
        }
    }
    package.preferences = serde_json::Value::Object(preferences);
    let workspace = prepare_workspace(WorkspaceState {
        version: 1,
        active_project_id: package.project.id.clone(),
        projects: vec![package.project],
    })?;
    package.project = workspace
        .projects
        .into_iter()
        .next()
        .ok_or("The project is empty.")?;
    Ok(package)
}

pub fn encode(package: PortableProject) -> Result<Vec<u8>, String> {
    let package = sanitize(package)?;
    let bytes =
        serde_json::to_vec_pretty(&package).map_err(|_| "The project could not be encoded.")?;
    if bytes.len() > PACKAGE_LIMIT {
        return Err("Portable projects must be 32 MiB or smaller.".into());
    }
    Ok(bytes)
}

pub fn read(path: &Path) -> Result<PortableProject, String> {
    let file = File::open(path).map_err(|_| "The project file could not be opened.")?;
    if !file
        .metadata()
        .map_err(|_| "The project file could not be inspected.")?
        .is_file()
    {
        return Err("Choose a Taube project file.".into());
    }
    let mut bytes = Vec::new();
    file.take(PACKAGE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The project file could not be read.")?;
    if bytes.len() > PACKAGE_LIMIT {
        return Err("Portable projects must be 32 MiB or smaller.".into());
    }
    let mut package: PortableProject = serde_json::from_slice(&bytes)
        .map_err(|_| "This is not a valid Taube or BirdSQL project file.")?;
    if package.format == "birdsql-project" && package.version == 1 {
        package.format = "taube-project".into();
    }
    sanitize(package)
}

pub fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("Choose a project destination.")?;
    let mut file = tempfile::Builder::new()
        .prefix(".taube-project-")
        .tempfile_in(parent)
        .map_err(|_| "The project destination could not be created.")?;
    file.write_all(bytes)
        .map_err(|_| "The project could not be written.")?;
    file.as_file()
        .sync_all()
        .map_err(|_| "The project could not be saved.")?;
    file.persist(path)
        .map_err(|_| "The project destination could not be replaced.")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn package() -> PortableProject {
        serde_json::from_value(serde_json::json!({
            "format":"taube-project","version":1,
            "project":{"id":"project","name":"Portable","profiles":[{
                "id":"source","config":{"name":"Local","host":"localhost","port":5432,"database":"postgres","user":"tester","password":"database-secret","tls":"disable"},
                "sourcePath":"/private/settings.xml","sourceId":"datagrip-id","warnings":[],"requiresPassword":true
            }],"tabs":[{"id":"tab","name":"SQL","sql":"SELECT 'ü';","savedSql":"","path":"/private/query.sql"}],"activeTabId":"tab","history":[],"sidebarWidth":300},
            "preferences":{"theme":"dark","password":"do-not-export"}
        })).unwrap()
    }

    #[test]
    fn export_strips_credentials_paths_and_unsupported_preferences() {
        let text = String::from_utf8(encode(package()).unwrap()).unwrap();
        assert!(!text.contains("database-secret"));
        assert!(!text.contains("do-not-export"));
        assert!(!text.contains("/private/"));
        assert!(!text.contains("datagrip-id"));
        assert!(text.contains("SELECT 'ü';"));
    }

    #[test]
    fn birdsql_import_is_read_only_and_uses_the_same_sanitizer() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("work.birdsql");
        let mut original = package();
        original.format = "birdsql-project".into();
        original.project.tabs[0].data_source_id = Some("source".into());
        let bytes = serde_json::to_vec(&original).unwrap();
        fs::write(&path, &bytes).unwrap();
        assert!(encode(original.clone()).is_err());
        let imported = read(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(imported.format, "taube-project");
        let tab = &imported.project.tabs[0];
        assert_eq!(tab.sql, "SELECT 'ü';");
        assert_eq!(tab.data_source_id.as_deref(), Some("source"));
        assert!(tab.path.is_none());
        assert!(imported.project.profiles[0].config.password.is_empty());
        assert_eq!(imported.preferences, serde_json::json!({"theme":"dark"}));
        original.version = 2;
        fs::write(&path, serde_json::to_vec(&original).unwrap()).unwrap();
        assert!(read(&path).is_err());
    }

    #[test]
    fn round_trip_is_atomic_and_rejects_unknown_versions() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("project.taube");
        write(&path, &encode(package()).unwrap()).unwrap();
        assert_eq!(read(&path).unwrap().project.name, "Portable");
        let mut invalid = package();
        invalid.version = 2;
        assert!(encode(invalid).is_err());
        assert_eq!(read(&path).unwrap().project.tabs[0].sql, "SELECT 'ü';");
        fs::write(&path, b"{}").unwrap();
        assert!(read(&path).is_err());
    }

    #[test]
    fn corrupt_connection_and_document_identities_are_rejected_without_rebinding() {
        let mut duplicate_source = package();
        let mut other = duplicate_source.project.profiles[0].clone();
        other.config.host = "another-server.invalid".into();
        duplicate_source.project.profiles.push(other);
        assert!(
            sanitize(duplicate_source)
                .err()
                .unwrap()
                .contains("duplicate connection")
        );
        let mut dangling_source = package();
        dangling_source.project.tabs[0].data_source_id = Some("missing".into());
        assert!(sanitize(dangling_source).err().unwrap().contains("missing"));
        let mut duplicate_tab = package();
        duplicate_tab
            .project
            .tabs
            .push(duplicate_tab.project.tabs[0].clone());
        assert!(sanitize(duplicate_tab).is_err());
        let mut missing_active = package();
        missing_active.project.active_tab_id = "missing".into();
        assert!(sanitize(missing_active).is_err());
    }

    #[test]
    fn sanitize_clears_local_certificate_credential_and_ssh_paths() {
        let mut portable = package();
        portable.project.profiles[0].config.ssl_root_cert = Some("/private/ca.pem".into());
        portable.project.profiles[0].config.credential_sources =
            Some(crate::secret_sources::CredentialSources {
                database_password: Some(crate::secret_sources::SecretSource::Onepassword {
                    reference: "op://vault/item/password".into(),
                    account: String::new(),
                }),
                ssh_password: None,
                ssh_passphrase: None,
            });
        portable.project.profiles[0].config.ssh = Some(crate::ssh::SshConfig {
            enabled: true,
            host: "bastion.example.test".into(),
            port: 22,
            user: "bird".into(),
            auth: crate::ssh::SshAuth::Key,
            password: "ssh-password".into(),
            passphrase: "ssh-passphrase".into(),
            private_key: Some("/Users/private/.ssh/id_ed25519".into()),
            known_hosts_path: Some("/Users/private/.ssh/known_hosts".into()),
            agent_socket_path: Some("/private/tmp/agent.sock".into()),
            host_key_fingerprint: Some("SHA256:abc".into()),
        });
        let sanitized = sanitize(portable).unwrap();
        let config = &sanitized.project.profiles[0].config;
        assert!(config.ssl_root_cert.is_none());
        assert!(config.credential_sources.is_none());
        let ssh = config.ssh.as_ref().unwrap();
        assert!(ssh.private_key.is_none());
        assert!(ssh.known_hosts_path.is_none());
        assert!(ssh.agent_socket_path.is_none());
        assert!(ssh.password.is_empty());
        assert!(ssh.passphrase.is_empty());
        assert_eq!(ssh.host_key_fingerprint.as_deref(), Some("SHA256:abc"));
    }

    #[test]
    fn oversized_and_truncated_documents_fail_instead_of_importing_partial_sql() {
        let mut oversized = package();
        oversized.project.tabs[0].sql = "x".repeat(2 * 1024 * 1024 + 1);
        assert!(encode(oversized).err().unwrap().contains("2 MiB"));
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("project.taube");
        let mut bytes = encode(package()).unwrap();
        bytes.truncate(bytes.len() - 1);
        fs::write(&path, bytes).unwrap();
        assert!(read(&path).is_err());
        fs::write(&path, vec![b' '; PACKAGE_LIMIT + 1]).unwrap();
        assert!(read(&path).err().unwrap().contains("32 MiB"));
    }
}
