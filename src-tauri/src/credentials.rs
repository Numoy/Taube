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

#[cfg(target_os = "macos")]
pub fn save(
    app: &str,
    project: &str,
    profile: &str,
    config: &ConnectionConfig,
    secrets: CredentialSecrets,
) -> Result<(), String> {
    let (service, account) = keychain_identity(app, project, profile)?;
    let secrets = if config.credential_sources.is_some() {
        let previous = match Keychain.read(&service, &account)? {
            Some(bytes) => decode(&bytes, config)?,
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
        return delete(app, project, profile);
    }
    Keychain.write(&service, &account, &bytes)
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
mod tests {
    use super::*;
    use crate::datagrip::parse_datagrip_xml;
    use std::cell::{Cell, RefCell};
    use std::collections::BTreeMap;

    #[derive(Default)]
    struct FailingStore {
        entries: RefCell<BTreeMap<(String, String), Vec<u8>>>,
        denied_read: Option<String>,
        denied_delete: Option<String>,
        denied_write: bool,
    }

    impl CredentialStore for FailingStore {
        fn read(&self, service: &str, account: &str) -> Result<Option<Vec<u8>>, String> {
            if self.denied_read.as_deref() == Some(account) {
                return Err("Synthetic Keychain read denied.".into());
            }
            Ok(self
                .entries
                .borrow()
                .get(&(service.into(), account.into()))
                .cloned())
        }

        fn write(&self, service: &str, account: &str, bytes: &[u8]) -> Result<(), String> {
            if self.denied_write {
                return Err("Synthetic Keychain write denied.".into());
            }
            self.entries
                .borrow_mut()
                .insert((service.into(), account.into()), bytes.to_vec());
            Ok(())
        }

        fn remove(&self, service: &str, account: &str) -> Result<(), String> {
            if self.denied_delete.as_deref() == Some(account) {
                return Err("Synthetic Keychain delete denied.".into());
            }
            self.entries
                .borrow_mut()
                .remove(&(service.into(), account.into()));
            Ok(())
        }
    }

    fn cleanup_fixture() -> (FailingStore, Vec<(String, String)>) {
        let identities = vec![
            keychain_identity("synthetic.app", "project", "one").unwrap(),
            keychain_identity("synthetic.app", "project", "two").unwrap(),
        ];
        let store = FailingStore::default();
        store
            .write(
                &identities[0].0,
                &identities[0].1,
                b"unparseable original envelope\0\xff",
            )
            .unwrap();
        store
            .write(
                &identities[1].0,
                &identities[1].1,
                b"envelope for an old endpoint",
            )
            .unwrap();
        store
            .write(
                "other.app.birdsql.credentials.v1",
                "other-project",
                b"untouched",
            )
            .unwrap();
        (store, identities)
    }

    #[test]
    fn project_disk_failure_restores_exact_entries_and_leaves_absent_entries_absent() {
        let (store, mut identities) = cleanup_fixture();
        let before = store.entries.borrow().clone();
        identities.push(keychain_identity("synthetic.app", "project", "missing").unwrap());
        let result: Result<(), String> = remove_with_compensation(&store, &identities, || {
            Err("Synthetic project save failed: disk full.".into())
        });
        assert!(result.err().unwrap().contains("disk full"));
        assert!(*store.entries.borrow() == before);
        let success = remove_with_compensation(&store, &identities, || Ok("removed"));
        assert!(success.unwrap() == "removed");
        assert!(store.entries.borrow().len() == 1);
        assert!(
            store
                .entries
                .borrow()
                .get(&(
                    "other.app.birdsql.credentials.v1".into(),
                    "other-project".into()
                ))
                .unwrap()
                == b"untouched"
        );
    }

    #[test]
    fn partial_keychain_delete_failure_restores_removed_credentials_before_metadata_changes() {
        let (mut store, identities) = cleanup_fixture();
        store.denied_delete = Some(identities[1].1.clone());
        let before = store.entries.borrow().clone();
        let changed = Cell::new(false);
        let result = remove_with_compensation(&store, &identities, || {
            changed.set(true);
            Ok(())
        });
        assert!(result.is_err());
        assert!(!changed.get());
        assert!(*store.entries.borrow() == before);
        store.denied_delete = None;
        store.denied_read = Some(identities[1].1.clone());
        let result = remove_with_compensation(&store, &identities, || {
            changed.set(true);
            Ok(())
        });
        assert!(result.is_err());
        assert!(!changed.get());
        assert!(*store.entries.borrow() == before);
    }

    #[test]
    fn restoration_failure_reports_both_errors_without_exposing_entries() {
        let (mut store, identities) = cleanup_fixture();
        store.denied_write = true;
        let result: Result<(), String> = remove_with_compensation(&store, &identities, || {
            Err("Synthetic project save failed.".into())
        });
        let error = result.err().unwrap();
        assert!(error.contains("Synthetic project save failed."));
        assert!(error.contains("restoration also failed for 2 Keychain entries"));
        assert!(error.contains("Synthetic Keychain write denied."));
        assert!(!error.contains("unparseable original") && !error.contains("old endpoint"));
    }

    fn config() -> ConnectionConfig {
        parse_datagrip_xml("<data-sources><data-source name=\"Test\" uuid=\"keychain\"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://db.example.test/postgres</jdbc-url><user-name>reader</user-name></data-source></data-sources>", None).unwrap().sources.remove(0).config
    }

    #[test]
    fn database_credentials_match_endpoint_and_user_without_names_or_search_path() {
        let config = config();
        let bytes = encode(
            &config,
            CredentialSecrets {
                password: "synthetic password ".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let mut renamed = config.clone();
        renamed.name = "Renamed".into();
        renamed.search_path = Some("public".into());
        assert!(decode(&bytes, &renamed).unwrap().password == "synthetic password ");
        for field in ["host", "database", "user"] {
            let mut changed = config.clone();
            match field {
                "host" => changed.host = "other.example.test".into(),
                "database" => changed.database = "other".into(),
                _ => changed.user = "other".into(),
            }
            assert!(decode(&bytes, &changed).unwrap().password.is_empty());
        }
        renamed.port += 1;
        assert!(decode(&bytes, &renamed).unwrap().password.is_empty());
    }

    #[test]
    fn ssh_credentials_and_database_password_are_bound_to_tunnel_target() {
        let mut config = config();
        config.ssh = Some(crate::ssh::SshConfig {
            enabled: true,
            host: "ssh.example.test".into(),
            port: 22,
            user: "tunnel".into(),
            auth: SshAuth::Password,
            private_key: None,
            password: String::new(),
            passphrase: String::new(),
            known_hosts_path: None,
            host_key_fingerprint: None,
            agent_socket_path: None,
        });
        let bytes = encode(
            &config,
            CredentialSecrets {
                password: "db synthetic".into(),
                ssh_password: "ssh synthetic".into(),
                ssh_passphrase: "discarded".into(),
            },
        )
        .unwrap();
        let restored = decode(&bytes, &config).unwrap();
        assert!(
            restored.password == "db synthetic"
                && restored.ssh_password == "ssh synthetic"
                && restored.ssh_passphrase.is_empty()
        );
        let mut changed_db = config.clone();
        changed_db.user = "other".into();
        let restored = decode(&bytes, &changed_db).unwrap();
        assert!(restored.password.is_empty() && restored.ssh_password == "ssh synthetic");
        config.ssh.as_mut().unwrap().host = "other.example.test".into();
        assert!(decode(&bytes, &config).unwrap() == CredentialSecrets::default());
    }

    #[test]
    fn linked_sources_hide_and_preserve_previous_manual_credentials() {
        use crate::secret_sources::{CredentialSources, SecretSource};
        let mut config = config();
        config.credential_sources = Some(CredentialSources {
            database_password: Some(SecretSource::Environment {
                variable: "OWNED_TEST_PASSWORD".into(),
            }),
            ..Default::default()
        });
        let previous = CredentialSecrets {
            password: "previous manual secret".into(),
            ssh_password: "manual ssh secret".into(),
            ssh_passphrase: String::new(),
        };
        let hidden = hide_linked(&config, previous.clone());
        assert!(hidden.password.is_empty());
        assert_eq!(hidden.ssh_password, previous.ssh_password);
        let submitted = CredentialSecrets {
            password: "must not persist a linked value".into(),
            ..Default::default()
        };
        let preserved = preserve_linked(&config, submitted, previous);
        let bytes = encode(&config, preserved).unwrap();
        assert_eq!(
            decode(&bytes, &config).unwrap().password,
            "previous manual secret"
        );
        assert!(
            !String::from_utf8(bytes)
                .unwrap()
                .contains("must not persist")
        );
    }

    #[test]
    fn identity_uses_unambiguous_project_profile_and_application_scopes() {
        assert!(
            keychain_identity("app", "a:b", "c").unwrap()
                != keychain_identity("app", "a", "b:c").unwrap()
        );
        assert!(
            keychain_identity("app", "project", "profile").unwrap()
                != keychain_identity("review.app", "project", "profile").unwrap()
        );
        assert!(keychain_identity("app", "", "profile").is_err());
        assert!(keychain_identity("app", "project", "bad\nprofile").is_err());
    }

    #[test]
    fn key_passphrases_do_not_cross_key_paths_authentication_or_disabled_tunnels() {
        let mut config = config();
        config.ssh = Some(crate::ssh::SshConfig {
            enabled: true,
            host: "ssh.example.test".into(),
            port: 22,
            user: "tunnel".into(),
            auth: SshAuth::Key,
            private_key: Some("/synthetic/key-one".into()),
            password: String::new(),
            passphrase: String::new(),
            known_hosts_path: None,
            host_key_fingerprint: None,
            agent_socket_path: None,
        });
        let bytes = encode(
            &config,
            CredentialSecrets {
                password: "database synthetic".into(),
                ssh_password: "discarded".into(),
                ssh_passphrase: "  synthetic ключ 🦜  ".into(),
            },
        )
        .unwrap();
        let restored = decode(&bytes, &config).unwrap();
        assert!(restored.ssh_password.is_empty());
        assert!(restored.ssh_passphrase == "  synthetic ключ 🦜  ");
        let mut changed = config.clone();
        changed.ssh.as_mut().unwrap().private_key = Some("/synthetic/key-two".into());
        let restored = decode(&bytes, &changed).unwrap();
        assert!(restored.password == "database synthetic" && restored.ssh_passphrase.is_empty());
        changed = config.clone();
        changed.ssh.as_mut().unwrap().auth = SshAuth::Password;
        assert!(decode(&bytes, &changed).unwrap().ssh_passphrase.is_empty());
        changed = config;
        changed.ssh.as_mut().unwrap().enabled = false;
        assert!(decode(&bytes, &changed).unwrap() == CredentialSecrets::default());
    }

    #[test]
    fn invalid_envelopes_never_return_secrets_or_echo_their_contents() {
        let error = decode(b"synthetic secret", &config()).err().unwrap();
        assert!(!error.contains("synthetic secret"));
        let oversized = CredentialSecrets {
            password: "x".repeat(64 * 1024 + 1),
            ..Default::default()
        };
        assert!(encode(&config(), oversized).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "Creates and deletes synthetic entries in the unlocked login Keychain"]
    fn native_keychain_round_trip_upsert_isolation_and_delete() {
        let app = format!("local.birdsql.keychain.test.{}", std::process::id());
        let config = config();
        let result = (|| -> Result<(), String> {
            delete(&app, "project", "profile")?;
            assert!(load(&app, "project", "profile", &config)? == CredentialSecrets::default());
            save(
                &app,
                "project",
                "profile",
                &config,
                CredentialSecrets {
                    password: "BirdSQL synthetic Keychain test password ".into(),
                    ..Default::default()
                },
            )?;
            assert!(
                load(&app, "project", "profile", &config)?.password
                    == "BirdSQL synthetic Keychain test password "
            );
            let failed: Result<(), String> =
                remove_project(&app, "project", &["profile".into()], || {
                    Err("Synthetic disk failure.".into())
                });
            assert!(failed.err().unwrap() == "Synthetic disk failure.");
            assert!(
                load(&app, "project", "profile", &config)?.password
                    == "BirdSQL synthetic Keychain test password "
            );
            assert!(
                load(&app, "other-project", "profile", &config)? == CredentialSecrets::default()
            );
            assert!(
                load(&app, "project", "other-profile", &config)? == CredentialSecrets::default()
            );
            let mut changed = config.clone();
            changed.host = "other.example.test".into();
            assert!(load(&app, "project", "profile", &changed)? == CredentialSecrets::default());
            save(
                &app,
                "project",
                "profile",
                &config,
                CredentialSecrets {
                    password: "updated synthetic password".into(),
                    ..Default::default()
                },
            )?;
            assert!(
                load(&app, "project", "profile", &config)?.password == "updated synthetic password"
            );
            save(
                &app,
                "project",
                "profile",
                &config,
                CredentialSecrets::default(),
            )?;
            assert!(load(&app, "project", "profile", &config)? == CredentialSecrets::default());
            delete(&app, "project", "profile")?;
            Ok(())
        })();
        let cleanup = delete(&app, "project", "profile");
        assert!(result.is_ok(), "{}", result.err().unwrap_or_default());
        assert!(cleanup.is_ok());
    }
}
