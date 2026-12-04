use super::files::read_xml;
use super::{ImportedSource, SOURCE_LIMIT, XML_LIMIT};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::Path;

pub fn load_profiles(path: &Path) -> Result<Vec<ImportedSource>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text =
        read_xml(path).map_err(|_| "Could not read saved connection profiles.".to_string())?;
    let profiles: Vec<ImportedSource> = serde_json::from_str(&text)
        .map_err(|_| "Saved connection profiles are invalid.".to_string())?;
    strip_profiles(profiles)
}

pub(crate) fn strip_profiles(sources: Vec<ImportedSource>) -> Result<Vec<ImportedSource>, String> {
    if sources.len() > SOURCE_LIMIT {
        return Err("Connection profiles exceed the 1,000 profile limit.".into());
    }
    let mut profiles = Vec::new();
    let mut positions = BTreeMap::new();
    for mut source in sources {
        if source.id.is_empty() || source.id.len() > 512 {
            return Err("A saved profile has an invalid identifier.".into());
        }
        crate::secret_sources::validate(&source.config).map_err(|error| error.message)?;
        source.config.password.clear();
        if let Some(ssh) = &mut source.config.ssh {
            ssh.password.clear();
            ssh.passphrase.clear();
        }
        source.requires_password = source
            .config
            .credential_sources
            .as_ref()
            .is_none_or(|sources| sources.database_password.is_none());
        source.warnings.retain(|warning| {
            warning
                != "A supplied password is included in this import. BirdSQL saves credentials separately from connection settings."
                && warning != "A supplied password is available for this session only and will not be saved."
                && warning != "Supplied SSH passwords and passphrases are included in this import. BirdSQL saves credentials separately from connection settings."
                && warning != "Supplied SSH passwords and passphrases are available for this session only and will not be saved."
        });
        if let Some(position) = positions.get(&source.id) {
            profiles[*position] = source;
        } else {
            positions.insert(source.id.clone(), profiles.len());
            profiles.push(source);
        }
    }
    Ok(profiles)
}

pub fn save_profiles(
    path: &Path,
    sources: Vec<ImportedSource>,
) -> Result<Vec<ImportedSource>, String> {
    let profiles = strip_profiles(sources)?;
    let bytes = serde_json::to_vec_pretty(&profiles)
        .map_err(|_| "Could not serialize connection profiles.".to_string())?;
    if bytes.len() > XML_LIMIT {
        return Err("Connection profiles exceed the 8 MiB storage limit.".into());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "Connection profile storage requires a parent directory.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|_| "Could not create the connection profile directory.".to_string())?;
    let mut staging = tempfile::Builder::new();
    staging.prefix(".profiles-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        staging.permissions(fs::Permissions::from_mode(0o600));
    }
    let mut temporary = staging
        .tempfile_in(parent)
        .map_err(|_| "Could not create a temporary connection profile file.".to_string())?;
    temporary
        .as_file_mut()
        .write_all(&bytes)
        .and_then(|()| temporary.as_file().sync_all())
        .map_err(|_| "Could not save connection profiles.".to_string())?;
    temporary
        .persist(path)
        .map(|_| profiles)
        .map_err(|_| "Could not replace saved connection profiles.".to_string())
}
