#[cfg(target_os = "macos")]
use crate::credentials;
#[cfg(any(target_os = "macos", test))]
use crate::credentials::CredentialSecrets;
use crate::datagrip::ImportedSource;
#[cfg(any(target_os = "macos", test))]
use crate::{datagrip, ssh::SshAuth};
use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CredentialImportResult {
    pub profile_id: String,
    pub name: String,
    pub database_password: bool,
    pub ssh_password: bool,
    pub ssh_passphrase: bool,
    pub warnings: Vec<String>,
}

impl CredentialImportResult {
    fn new(profile: &ImportedSource) -> Self {
        Self {
            profile_id: profile.id.clone(),
            name: profile.config.name.clone(),
            database_password: false,
            ssh_password: false,
            ssh_passphrase: false,
            warnings: Vec::new(),
        }
    }
}

#[cfg(any(target_os = "macos", test))]
trait DataGripStore {
    fn read(&self, service: &str) -> Result<Option<Vec<u8>>, String>;
}

#[cfg(target_os = "macos")]
struct NativeDataGripStore;

#[cfg(target_os = "macos")]
impl DataGripStore for NativeDataGripStore {
    fn read(&self, service: &str) -> Result<Option<Vec<u8>>, String> {
        use security_framework::item::{ItemClass, ItemSearchOptions, SearchResult};
        let mut options = ItemSearchOptions::new();
        options
            .class(ItemClass::generic_password())
            .service(service)
            .case_insensitive(Some(false))
            .load_data(true)
            .limit(2);
        let mut items = match options.search() {
            Ok(items) => items,
            Err(error) if error.code() == -25300 => return Ok(None),
            Err(error) => {
                return Err(format!(
                    "macOS denied access to this DataGrip credential (status {}). Unlock your login Keychain and allow BirdSQL access, then retry the transfer.",
                    error.code()
                ));
            }
        };
        if items.len() > 1 {
            return Err("Multiple Keychain entries match this DataGrip credential. The transfer did not choose one automatically.".into());
        }
        match items.pop() {
            Some(SearchResult::Data(bytes)) => Ok(Some(bytes)),
            None => Ok(None),
            _ => Err(
                "macOS returned an unsupported DataGrip Keychain item. No credential was copied."
                    .into(),
            ),
        }
    }
}

#[cfg(any(target_os = "macos", test))]
fn decode_password(bytes: Vec<u8>) -> Result<String, String> {
    if bytes.len() > 64 * 1024 {
        return Err("The DataGrip credential exceeds BirdSQL's 64 KiB Keychain limit.".into());
    }
    String::from_utf8(bytes)
        .map_err(|_| "The DataGrip credential has an unsupported text encoding.".into())
}

#[cfg(any(target_os = "macos", test))]
fn service(subsystem: &str, key: &str) -> String {
    format!("IntelliJ Platform {subsystem} — {key}")
}

#[cfg(any(target_os = "macos", test))]
fn copy_found(
    store: &impl DataGripStore,
    service: &str,
    label: &str,
    destination: &mut String,
    warnings: &mut Vec<String>,
) -> bool {
    match store
        .read(service)
        .and_then(|bytes| bytes.map(decode_password).transpose())
    {
        Ok(Some(password)) if !password.is_empty() => {
            *destination = password;
            true
        }
        Ok(_) => {
            warnings.push(format!("DataGrip has no saved {label} in macOS Keychain for this source. The existing BirdSQL credential was kept."));
            false
        }
        Err(error) => {
            warnings.push(format!("Cannot copy the {label}: {error}"));
            false
        }
    }
}

#[cfg(any(target_os = "macos", test))]
fn merge_source(
    store: &impl DataGripStore,
    fresh: &ImportedSource,
    existing: &mut CredentialSecrets,
    report: &mut CredentialImportResult,
) -> Result<(), String> {
    let source_id = fresh.source_id.as_deref().ok_or_else(|| {
        "This source has no original DataGrip identifier. Import the original DataGrip source file before transferring its saved credentials.".to_string()
    })?;
    if source_id.trim().is_empty()
        || source_id.len() > 512
        || source_id.chars().any(char::is_control)
    {
        return Err("The original DataGrip source identifier is invalid.".into());
    }
    report.database_password = copy_found(
        store,
        &service("DB", source_id),
        "database password",
        &mut existing.password,
        &mut report.warnings,
    );
    if let Some(ssh) = fresh.config.ssh.as_ref().filter(|ssh| ssh.enabled) {
        if matches!(ssh.auth, SshAuth::Agent) {
            return Ok(());
        }
        let Some(reference) = fresh.ssh_credential_reference.as_ref() else {
            report.warnings.push("This SSH configuration has no original DataGrip credential reference. Its existing BirdSQL credential was kept.".into());
            return Ok(());
        };
        let host = if reference.host.is_empty() {
            "<host>"
        } else {
            &reference.host
        };
        let port = if reference.port.is_empty() {
            "<port>"
        } else {
            &reference.port
        };
        let key = format!("{host}:{port} {}", reference.id);
        match ssh.auth {
            SshAuth::Password => {
                report.ssh_password = copy_found(
                    store,
                    &service("SshConfigPassword", &key),
                    "SSH password",
                    &mut existing.ssh_password,
                    &mut report.warnings,
                );
            }
            SshAuth::Key => {
                report.ssh_passphrase = copy_found(
                    store,
                    &service("SshConfigPassphrase", &key),
                    "SSH key passphrase",
                    &mut existing.ssh_passphrase,
                    &mut report.warnings,
                );
            }
            SshAuth::Agent => {}
        }
    }
    Ok(())
}

pub fn import_saved_credentials(
    app: &str,
    project: &str,
    profiles: &[ImportedSource],
) -> Vec<CredentialImportResult> {
    profiles
        .iter()
        .map(|profile| {
            let mut report = CredentialImportResult::new(profile);
            #[cfg(target_os = "macos")]
            {
                let result = (|| -> Result<(), String> {
                    let fresh = datagrip::credential_source(profile)?;
                    let mut secrets =
                        credentials::load(app, project, &profile.id, &profile.config)?;
                    merge_source(&NativeDataGripStore, &fresh, &mut secrets, &mut report)?;
                    if report.database_password || report.ssh_password || report.ssh_passphrase {
                        credentials::save(app, project, &profile.id, &profile.config, secrets)?;
                    }
                    Ok(())
                })();
                if let Err(error) = result {
                    report.database_password = false;
                    report.ssh_password = false;
                    report.ssh_passphrase = false;
                    report.warnings.push(error);
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (app, project);
                report.warnings.push(
                    "Copying DataGrip's saved credentials requires macOS Keychain on this build."
                        .into(),
                );
            }
            report
        })
        .collect()
}

#[cfg(test)]
mod tests;
