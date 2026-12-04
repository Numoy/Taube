use crate::database::ConnectionConfig;
use crate::ssh::SshAuth;
use serde::{Deserialize, Serialize};

#[cfg(target_os = "macos")]
#[path = "credential_broker.rs"]
mod broker;

#[derive(Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CredentialSecrets {
    pub password: String,
    pub ssh_password: String,
    pub ssh_passphrase: String,
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
struct SshTarget {
    host: String,
    port: u16,
    user: String,
    auth: String,
    key: Option<String>,
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
struct DatabaseTarget {
    host: String,
    port: u16,
    database: String,
    user: String,
    tunnel: Option<(String, u16, String)>,
}

#[derive(Deserialize, Serialize)]
struct StoredCredentials {
    version: u32,
    database: DatabaseTarget,
    ssh: Option<SshTarget>,
    secrets: CredentialSecrets,
}

fn database_target(config: &ConnectionConfig) -> DatabaseTarget {
    DatabaseTarget {
        host: config.host.trim().to_ascii_lowercase(),
        port: config.port,
        database: config.database.clone(),
        user: config.user.clone(),
        tunnel: config.ssh.as_ref().filter(|ssh| ssh.enabled).map(|ssh| {
            (
                ssh.host.trim().to_ascii_lowercase(),
                ssh.port,
                ssh.user.clone(),
            )
        }),
    }
}

fn ssh_target(config: &ConnectionConfig) -> Option<SshTarget> {
    config
        .ssh
        .as_ref()
        .filter(|ssh| ssh.enabled)
        .map(|ssh| SshTarget {
            host: ssh.host.trim().to_ascii_lowercase(),
            port: ssh.port,
            user: ssh.user.clone(),
            auth: match ssh.auth {
                SshAuth::Agent => "agent",
                SshAuth::Key => "key",
                SshAuth::Password => "password",
            }
            .into(),
            key: if matches!(ssh.auth, SshAuth::Key) {
                ssh.private_key.clone()
            } else {
                None
            },
        })
}

pub fn same_target(left: &ConnectionConfig, right: &ConnectionConfig) -> bool {
    database_target(left) == database_target(right) && ssh_target(left) == ssh_target(right)
}

fn keychain_identity(app: &str, project: &str, profile: &str) -> Result<(String, String), String> {
    if [app, project, profile].iter().any(|value| {
        value.trim().is_empty() || value.len() > 512 || value.chars().any(char::is_control)
    }) {
        return Err("The credential identity is invalid.".into());
    }
    Ok((
        format!("{app}.birdsql.credentials.v1"),
        serde_json::to_string(&[project, profile])
            .map_err(|_| "The credential identity is invalid.".to_string())?,
    ))
}

fn decode(bytes: &[u8], config: &ConnectionConfig) -> Result<CredentialSecrets, String> {
    let stored: StoredCredentials = serde_json::from_slice(bytes).map_err(|_| {
        "BirdSQL's saved Keychain entry is invalid. Save the credentials again to replace it."
            .to_string()
    })?;
    if stored.version != 1 {
        return Err("BirdSQL's saved Keychain entry has an unsupported version.".into());
    }
    let mut secrets = CredentialSecrets::default();
    if stored.database == database_target(config) {
        secrets.password = stored.secrets.password;
    }
    if stored.ssh.is_some() && stored.ssh == ssh_target(config) {
        secrets.ssh_password = stored.secrets.ssh_password;
        secrets.ssh_passphrase = stored.secrets.ssh_passphrase;
    }
    Ok(secrets)
}

fn encode(config: &ConnectionConfig, mut secrets: CredentialSecrets) -> Result<Vec<u8>, String> {
    if [
        secrets.password.len(),
        secrets.ssh_password.len(),
        secrets.ssh_passphrase.len(),
    ]
    .iter()
    .any(|length| *length > 64 * 1024)
    {
        return Err("A credential exceeds the 64 KiB Keychain limit.".into());
    }
    match config
        .ssh
        .as_ref()
        .filter(|ssh| ssh.enabled)
        .map(|ssh| &ssh.auth)
    {
        Some(SshAuth::Password) => secrets.ssh_passphrase.clear(),
        Some(SshAuth::Key) => secrets.ssh_password.clear(),
        _ => {
            secrets.ssh_password.clear();
            secrets.ssh_passphrase.clear();
        }
    }
    serde_json::to_vec(&StoredCredentials {
        version: 1,
        database: database_target(config),
        ssh: ssh_target(config),
        secrets,
    })
    .map_err(|_| "Cannot encode the Keychain credentials.".to_string())
}

#[cfg(target_os = "macos")]
fn keychain_error(error: security_framework::base::Error) -> String {
    format!(
        "macOS Keychain access failed (status {}). Unlock your login keychain and allow BirdSQL access, then retry.",
        error.code()
    )
}

#[cfg(any(target_os = "macos", test))]
trait CredentialStore {
    fn read(&self, service: &str, account: &str) -> Result<Option<Vec<u8>>, String>;
    fn write(&self, service: &str, account: &str, bytes: &[u8]) -> Result<(), String>;
    fn remove(&self, service: &str, account: &str) -> Result<(), String>;
}

#[cfg(target_os = "macos")]
struct Keychain;

#[cfg(target_os = "macos")]
impl CredentialStore for Keychain {
    fn read(&self, service: &str, account: &str) -> Result<Option<Vec<u8>>, String> {
        if broker::required() {
            return broker::request("read", service, account, None);
        }
        use security_framework::passwords::{PasswordOptions, generic_password};
        match generic_password(PasswordOptions::new_generic_password(service, account)) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.code() == -25300 => Ok(None),
            Err(error) => Err(keychain_error(error)),
        }
    }

    fn write(&self, service: &str, account: &str, bytes: &[u8]) -> Result<(), String> {
        if broker::required() {
            return broker::request("write", service, account, Some(bytes)).map(|_| ());
        }
        security_framework::passwords::set_generic_password(service, account, bytes)
            .map_err(keychain_error)
    }

    fn remove(&self, service: &str, account: &str) -> Result<(), String> {
        if broker::required() {
            return broker::request("delete", service, account, None).map(|_| ());
        }
        match security_framework::passwords::delete_generic_password(service, account) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == -25300 => Ok(()),
            Err(error) => Err(keychain_error(error)),
        }
    }
}

#[cfg(any(target_os = "macos", test))]
fn remove_with_compensation<T>(
    store: &impl CredentialStore,
    identities: &[(String, String)],
    mutate: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let snapshots = identities
        .iter()
        .map(|(service, account)| {
            store
                .read(service, account)
                .map(|bytes| (service, account, bytes))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut deleted = Vec::new();
    let result = (|| {
        for (service, account, bytes) in &snapshots {
            if let Some(bytes) = bytes {
                store.remove(service, account)?;
                deleted.push((service, account, bytes));
            }
        }
        mutate()
    })();
    match result {
        Ok(value) => Ok(value),
        Err(error) => {
            let failures = deleted
                .iter()
                .filter_map(|(service, account, bytes)| store.write(service, account, bytes).err())
                .collect::<Vec<_>>();
            if failures.is_empty() {
                Err(error)
            } else {
                Err(format!(
                    "{error} Credential restoration also failed for {} Keychain entries. Unlock your login keychain and restore those credentials before restarting BirdSQL. {}",
                    failures.len(),
                    failures[0]
                ))
            }
        }
    }
}

pub fn remove_project<T>(
    app: &str,
    project: &str,
    profiles: &[String],
    mutate: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    #[cfg(target_os = "macos")]
    {
        let identities = profiles
            .iter()
            .map(|profile| keychain_identity(app, project, profile))
            .collect::<Result<Vec<_>, _>>()?;
        remove_with_compensation(&Keychain, &identities, mutate)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, project, profiles);
        mutate()
    }
}

fn hide_linked(config: &ConnectionConfig, mut secrets: CredentialSecrets) -> CredentialSecrets {
    if let Some(sources) = &config.credential_sources {
        if sources.database_password.is_some() {
            secrets.password.clear();
        }
        if sources.ssh_password.is_some() {
            secrets.ssh_password.clear();
        }
        if sources.ssh_passphrase.is_some() {
            secrets.ssh_passphrase.clear();
        }
    }
    secrets
}

fn preserve_linked(
    config: &ConnectionConfig,
    mut secrets: CredentialSecrets,
    previous: CredentialSecrets,
) -> CredentialSecrets {
    if let Some(sources) = &config.credential_sources {
        if sources.database_password.is_some() {
            secrets.password = previous.password;
        }
        if sources.ssh_password.is_some() {
            secrets.ssh_password = previous.ssh_password;
        }
        if sources.ssh_passphrase.is_some() {
            secrets.ssh_passphrase = previous.ssh_passphrase;
        }
    }
    secrets
}

#[cfg(target_os = "macos")]
pub fn load(
    app: &str,
    project: &str,
    profile: &str,
    config: &ConnectionConfig,
) -> Result<CredentialSecrets, String> {
    let (service, account) = keychain_identity(app, project, profile)?;
    match Keychain.read(&service, &account)? {
        Some(bytes) => decode(&bytes, config).map(|secrets| hide_linked(config, secrets)),
        None => Ok(CredentialSecrets::default()),
    }
}

fn save_into(
    store: &impl CredentialStore,
    app: &str,
    project: &str,
    profile: &str,
    config: &ConnectionConfig,
    secrets: CredentialSecrets,
) -> Result<(), String> {
    let (service, account) = keychain_identity(app, project, profile)?;
    let secrets = if config.credential_sources.is_some() {
        let previous = match store.read(&service, &account)? {
            Some(bytes) => decode(&bytes, config).unwrap_or_default(),
            None => CredentialSecrets::default(),
        };
        preserve_linked(config, secrets, previous)
    } else {
        secrets
    };
    let bytes = encode(config, secrets)?;
    let stored: StoredCredentials = serde_json::from_slice(&bytes)
        .map_err(|_| "Cannot encode the Keychain credentials.".to_string())?;
    if stored.secrets == CredentialSecrets::default() {
        return store.remove(&service, &account);
    }
    store.write(&service, &account, &bytes)
}

#[cfg(target_os = "macos")]
pub fn save(
    app: &str,
    project: &str,
    profile: &str,
    config: &ConnectionConfig,
    secrets: CredentialSecrets,
) -> Result<(), String> {
    save_into(&Keychain, app, project, profile, config, secrets)
}

#[cfg(target_os = "macos")]
pub fn delete(app: &str, project: &str, profile: &str) -> Result<(), String> {
    let (service, account) = keychain_identity(app, project, profile)?;
    Keychain.remove(&service, &account)
}

#[cfg(not(target_os = "macos"))]
pub fn load(
    _app: &str,
    _project: &str,
    _profile: &str,
    _config: &ConnectionConfig,
) -> Result<CredentialSecrets, String> {
    Err("Secure credential storage requires macOS Keychain on this build.".into())
}

#[cfg(not(target_os = "macos"))]
pub fn save(
    _app: &str,
    _project: &str,
    _profile: &str,
    _config: &ConnectionConfig,
    _secrets: CredentialSecrets,
) -> Result<(), String> {
    Err("Secure credential storage requires macOS Keychain on this build.".into())
}

#[cfg(not(target_os = "macos"))]
pub fn delete(_app: &str, _project: &str, _profile: &str) -> Result<(), String> {
    Err("Secure credential storage requires macOS Keychain on this build.".into())
}

#[cfg(test)]
mod tests;
