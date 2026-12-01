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
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::BTreeMap;

    #[derive(Default)]
    struct Store {
        entries: BTreeMap<String, Vec<u8>>,
        reads: RefCell<Vec<String>>,
        denied: bool,
    }

    impl DataGripStore for Store {
        fn read(&self, service: &str) -> Result<Option<Vec<u8>>, String> {
            self.reads.borrow_mut().push(service.into());
            if self.denied {
                return Err("Synthetic Keychain authorization denied.".into());
            }
            Ok(self.entries.get(service).cloned())
        }
    }

    fn profile() -> ImportedSource {
        datagrip::parse_datagrip_xml("<data-sources><data-source name=\"Transfer\" uuid=\"original-source\"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://fixture.example.test/test</jdbc-url><user-name>reader</user-name></data-source></data-sources>",None).unwrap().sources.remove(0)
    }

    #[test]
    fn exact_source_service_copies_raw_unicode_and_keeps_other_credentials() {
        let profile = profile();
        let password = "  synthetic p@ss\\word ключ 🦜  ";
        let mut store = Store::default();
        store.entries.insert(
            service("DB", "original-source"),
            password.as_bytes().to_vec(),
        );
        store.entries.insert(
            service("DB", "unrelated-source"),
            b"unrelated secret".to_vec(),
        );
        let mut existing = CredentialSecrets {
            password: "old".into(),
            ssh_password: "existing SSH".into(),
            ssh_passphrase: "existing passphrase".into(),
        };
        let mut report = CredentialImportResult::new(&profile);
        merge_source(&store, &profile, &mut existing, &mut report).unwrap();
        assert!(existing.password == password);
        assert!(
            existing.ssh_password == "existing SSH"
                && existing.ssh_passphrase == "existing passphrase"
        );
        assert!(report.database_password && !report.ssh_password && !report.ssh_passphrase);
        assert!(*store.reads.borrow() == vec!["IntelliJ Platform DB — original-source"]);
        let serialized = serde_json::to_string(&report).unwrap();
        assert!(!serialized.contains(password) && !serialized.contains("existing SSH"));
    }

    #[test]
    fn missing_empty_denied_and_invalid_entries_never_erase_existing_password() {
        for bytes in [
            None,
            Some(Vec::new()),
            Some(vec![255]),
            Some(vec![b'x'; 64 * 1024 + 1]),
        ] {
            let profile = profile();
            let mut store = Store::default();
            if let Some(bytes) = bytes {
                store
                    .entries
                    .insert(service("DB", "original-source"), bytes);
            }
            let mut existing = CredentialSecrets {
                password: "synthetic existing".into(),
                ..Default::default()
            };
            let mut report = CredentialImportResult::new(&profile);
            merge_source(&store, &profile, &mut existing, &mut report).unwrap();
            assert!(existing.password == "synthetic existing" && !report.database_password);
            assert!(report.warnings.len() == 1);
        }
        let profile = profile();
        let store = Store {
            denied: true,
            ..Default::default()
        };
        let mut existing = CredentialSecrets {
            password: "synthetic existing".into(),
            ..Default::default()
        };
        let mut report = CredentialImportResult::new(&profile);
        merge_source(&store, &profile, &mut existing, &mut report).unwrap();
        assert!(existing.password == "synthetic existing" && !report.database_password);
        assert!(report.warnings[0].contains("authorization denied"));
    }

    #[test]
    fn ssh_services_keep_original_literal_port_and_copy_only_active_authentication() {
        for (auth, subsystem, password_auth) in [
            ("PASSWORD", "SshConfigPassword", true),
            ("KEY_PAIR", "SshConfigPassphrase", false),
            ("OPEN_SSH", "", false),
        ] {
            let xml = format!(
                "<export><data-source name=\"Transfer\" uuid=\"source\"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://fixture.example.test/test</jdbc-url><user-name>reader</user-name><ssh-properties><enabled>true</enabled><ssh-config-id>ssh-id</ssh-config-id></ssh-properties></data-source><sshConfig id=\"ssh-id\" host=\"ssh.example.test\" port=\"00022\" username=\"tunnel\" authType=\"{auth}\" keyPath=\"/synthetic/key\"/></export>"
            );
            let profile = datagrip::parse_datagrip_xml(&xml, None)
                .unwrap()
                .sources
                .remove(0);
            let mut store = Store::default();
            store
                .entries
                .insert(service("DB", "source"), b"synthetic database".to_vec());
            store.entries.insert(
                service(subsystem, "ssh.example.test:00022 ssh-id"),
                b"synthetic SSH secret".to_vec(),
            );
            let mut existing = CredentialSecrets::default();
            let mut report = CredentialImportResult::new(&profile);
            merge_source(&store, &profile, &mut existing, &mut report).unwrap();
            assert!(report.database_password);
            if auth == "OPEN_SSH" {
                assert!(
                    store.reads.borrow().len() == 1
                        && !report.ssh_password
                        && !report.ssh_passphrase
                );
            } else {
                assert!(store.reads.borrow().len() == 2);
                assert!(
                    report.ssh_password == password_auth && report.ssh_passphrase != password_auth
                );
                assert!(if password_auth {
                    existing.ssh_password == "synthetic SSH secret"
                        && existing.ssh_passphrase.is_empty()
                } else {
                    existing.ssh_passphrase == "synthetic SSH secret"
                        && existing.ssh_password.is_empty()
                });
            }
        }
    }

    #[test]
    fn ssh_service_uses_datagrip_placeholder_for_an_omitted_literal_port() {
        let xml = "<export><data-source name=\"Transfer\" uuid=\"source\"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://fixture.example.test/test</jdbc-url><user-name>reader</user-name><ssh-properties><enabled>true</enabled><ssh-config-id>ssh-id</ssh-config-id></ssh-properties></data-source><sshConfig id=\"ssh-id\" host=\"ssh.example.test\" username=\"tunnel\" authType=\"PASSWORD\"/></export>";
        let profile = datagrip::parse_datagrip_xml(xml, None)
            .unwrap()
            .sources
            .remove(0);
        let mut store = Store::default();
        store.entries.insert(
            service("SshConfigPassword", "ssh.example.test:<port> ssh-id"),
            b"synthetic omitted-port password".to_vec(),
        );
        let mut existing = CredentialSecrets::default();
        let mut report = CredentialImportResult::new(&profile);
        merge_source(&store, &profile, &mut existing, &mut report).unwrap();
        assert!(report.ssh_password && existing.ssh_password == "synthetic omitted-port password");
        assert!(
            store.reads.borrow()[1]
                == "IntelliJ Platform SshConfigPassword — ssh.example.test:<port> ssh-id"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "Creates and deletes synthetic DataGrip-format credentials in macOS Keychain"]
    fn native_datagrip_migration_copies_credentials_without_removing_source_entries() {
        use security_framework::passwords::{delete_generic_password, set_generic_password};
        let directory = tempfile::tempdir().unwrap();
        let source_id = format!("birdsql-migration-test-{}", std::process::id());
        let ssh_id = format!("birdsql-ssh-test-{}", std::process::id());
        let app = format!("local.birdsql.migration.test.{}", std::process::id());
        let database_service = service("DB", &source_id);
        let ssh_service = service(
            "SshConfigPassword",
            &format!("synthetic.example.test:00022 {ssh_id}"),
        );
        let passphrase_service = service(
            "SshConfigPassphrase",
            &format!("synthetic.example.test:00022 {ssh_id}"),
        );
        let path = directory.path().join("dataSources.xml");
        let xml = format!(
            "<export><data-source name=\"Native transfer fixture\" uuid=\"{source_id}\"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://fixture.example.test/test</jdbc-url><user-name>reader</user-name><ssh-properties><enabled>true</enabled><ssh-config-id>{ssh_id}</ssh-config-id></ssh-properties></data-source><sshConfig id=\"{ssh_id}\" host=\"synthetic.example.test\" port=\"00022\" username=\"tunnel\" authType=\"PASSWORD\"/></export>"
        );
        std::fs::write(&path, &xml).unwrap();
        let profile = datagrip::import_file(&path).unwrap().sources.remove(0);
        let result = (|| -> Result<(), String> {
            set_generic_password(&database_service, "", b"synthetic database pass @\\")
                .map_err(|_| "Synthetic source fixture could not be written.".to_string())?;
            set_generic_password(
                &ssh_service,
                "synthetic nonempty account",
                b"synthetic SSH pass ",
            )
            .map_err(|_| "Synthetic SSH fixture could not be written.".to_string())?;
            let reports = import_saved_credentials(&app, "project", std::slice::from_ref(&profile));
            assert!(
                reports.len() == 1
                    && reports[0].database_password
                    && reports[0].ssh_password
                    && reports[0].warnings.is_empty()
            );
            let copied = credentials::load(&app, "project", &profile.id, &profile.config)?;
            assert!(
                copied.password == "synthetic database pass @\\"
                    && copied.ssh_password == "synthetic SSH pass "
            );
            assert!(NativeDataGripStore.read(&database_service)?.is_some());
            assert!(NativeDataGripStore.read(&ssh_service)?.is_some());
            set_generic_password(&passphrase_service, "", b"synthetic key passphrase ")
                .map_err(|_| "Synthetic passphrase fixture could not be written.".to_string())?;
            std::fs::write(
                &path,
                xml.replace(
                    "authType=\"PASSWORD\"",
                    "authType=\"KEY_PAIR\" keyPath=\"/synthetic/key\"",
                ),
            )
            .map_err(|_| "Synthetic key source fixture could not be written.".to_string())?;
            let key_profile = datagrip::import_file(&path)?.sources.remove(0);
            let key_reports =
                import_saved_credentials(&app, "project", std::slice::from_ref(&key_profile));
            assert!(
                key_reports[0].database_password
                    && key_reports[0].ssh_passphrase
                    && !key_reports[0].ssh_password
                    && key_reports[0].warnings.is_empty()
            );
            let key_copied =
                credentials::load(&app, "project", &key_profile.id, &key_profile.config)?;
            assert!(
                key_copied.ssh_password.is_empty()
                    && key_copied.ssh_passphrase == "synthetic key passphrase "
            );
            assert!(NativeDataGripStore.read(&passphrase_service)?.is_some());
            let mut changed = profile.clone();
            changed.config.host = "other.example.test".into();
            let rejected = import_saved_credentials(&app, "project", &[changed]);
            assert!(!rejected[0].database_password && !rejected[0].warnings.is_empty());
            Ok(())
        })();
        let own_cleanup = credentials::delete(&app, "project", &profile.id);
        let database_cleanup = delete_generic_password(&database_service, "");
        let ssh_cleanup = delete_generic_password(&ssh_service, "synthetic nonempty account");
        let passphrase_cleanup = delete_generic_password(&passphrase_service, "");
        assert!(result.is_ok(), "{}", result.err().unwrap_or_default());
        assert!(
            own_cleanup.is_ok()
                && database_cleanup.is_ok()
                && ssh_cleanup.is_ok()
                && passphrase_cleanup.is_ok()
        );
    }

    #[test]
    fn malformed_identity_is_rejected_before_any_vault_read() {
        let mut profile = profile();
        let store = Store::default();
        for id in [
            None,
            Some(String::new()),
            Some("wrong\nsource".into()),
            Some("x".repeat(513)),
        ] {
            profile.source_id = id;
            let mut existing = CredentialSecrets::default();
            let mut report = CredentialImportResult::new(&profile);
            assert!(merge_source(&store, &profile, &mut existing, &mut report).is_err());
            assert!(store.reads.borrow().is_empty());
        }
    }
}
