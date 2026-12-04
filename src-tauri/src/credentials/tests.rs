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

#[test]
fn save_recovers_and_overwrites_corrupt_keychain_payload_even_with_linked_sources() {
    let mut cfg = config();
    cfg.ssh = Some(crate::ssh::SshConfig {
        enabled: true,
        host: "bastion.test".into(),
        port: 22,
        user: "bird".into(),
        auth: crate::ssh::SshAuth::Password,
        private_key: None,
        password: String::new(),
        passphrase: String::new(),
        known_hosts_path: None,
        host_key_fingerprint: None,
        agent_socket_path: None,
    });
    cfg.credential_sources = Some(crate::secret_sources::CredentialSources {
        database_password: Some(crate::secret_sources::SecretSource::Onepassword {
            reference: "op://vault/item/password".into(),
            account: String::new(),
        }),
        ssh_password: None,
        ssh_passphrase: None,
    });
    let store = FailingStore::default();
    let (service, account) = keychain_identity("local.birdsql.test", "proj", "prof").unwrap();
    store
        .entries
        .borrow_mut()
        .insert((service.clone(), account.clone()), b"not-json".to_vec());
    save_into(
        &store,
        "local.birdsql.test",
        "proj",
        "prof",
        &cfg,
        CredentialSecrets {
            ssh_password: "ssh-secret".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let stored = store
        .entries
        .borrow()
        .get(&(service, account))
        .unwrap()
        .clone();
    assert_eq!(decode(&stored, &cfg).unwrap().ssh_password, "ssh-secret");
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
        assert!(load(&app, "other-project", "profile", &config)? == CredentialSecrets::default());
        assert!(load(&app, "project", "other-profile", &config)? == CredentialSecrets::default());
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
