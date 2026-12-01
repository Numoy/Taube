use fieldwork_lib::database::TlsMode;
use fieldwork_lib::datagrip::{
    SshCredentialReference, SshImportState, credential_source, credential_source_with_home,
    discover_datagrip_in, import_file, import_file_with_home, load_profiles, parse_datagrip_xml,
    save_profiles,
};
use std::fs;
use std::io::Write;
use tempfile::tempdir;
use zip::write::SimpleFileOptions;

const PROJECT: &str = include_str!("fixtures/datagrip-project.xml");
const LOCAL: &str = include_str!("fixtures/datagrip-local.xml");

fn source(jdbc: &str, extra: &str) -> String {
    format!(
        "<data-sources><data-source name=\"Test\" uuid=\"test-source\"><driver-ref>postgresql</driver-ref><jdbc-url>{jdbc}</jdbc-url>{extra}</data-source></data-sources>"
    )
}

#[test]
fn project_xml_preserves_identity_and_skips_other_dbms() {
    let result = parse_datagrip_xml(PROJECT, Some("/project/.idea/dataSources.xml")).unwrap();
    assert_eq!(result.sources.len(), 1);
    let imported = &result.sources[0];
    assert_eq!(imported.config.name, "Warehouse");
    assert_eq!(imported.config.host, "db.example.test");
    assert_eq!(imported.config.port, 6432);
    assert_eq!(imported.config.database, "sales report");
    assert_eq!(
        imported.config.search_path.as_deref(),
        Some("reporting,public")
    );
    assert!(matches!(imported.config.tls, TlsMode::Verify));
    assert_eq!(imported.id, "datagrip:postgres-warehouse");
    assert_eq!(imported.source_id.as_deref(), Some("postgres-warehouse"));
    assert!(imported.requires_password);
    assert_eq!(
        result.warnings,
        vec!["Non-PostgreSQL data sources were skipped."]
    );
}

#[test]
fn copy_data_source_xml_ipv6_and_credentials_decode() {
    let xml = source(
        "jdbc:postgresql://[::1]/encoded%2Fdatabase?user=read%20only&amp;password=p%26ss&amp;sslmode=disable",
        "",
    );
    let result = parse_datagrip_xml(&xml, None).unwrap();
    let imported = &result.sources[0];
    assert_eq!(imported.config.host, "::1");
    assert_eq!(imported.config.port, 5432);
    assert_eq!(imported.config.database, "encoded/database");
    assert_eq!(imported.config.user, "read only");
    assert_eq!(imported.config.password, "p&ss");
    assert!(!imported.requires_password);
    assert!(matches!(imported.config.tls, TlsMode::Disable));
}

#[test]
fn defaults_follow_postgres_jdbc_driver() {
    let xml = source("jdbc:postgresql:postgres", "<user-name>reader</user-name>");
    let imported = parse_datagrip_xml(&xml, None).unwrap().sources.remove(0);
    assert_eq!(imported.config.host, "localhost");
    assert_eq!(imported.config.port, 5432);
    assert!(matches!(imported.config.tls, TlsMode::Prefer));
    assert!(
        !imported
            .warnings
            .iter()
            .any(|warning| warning.starts_with("Blocking:"))
    );
    let empty_database = source("jdbc:postgresql://localhost/?user=reader", "");
    assert_eq!(
        parse_datagrip_xml(&empty_database, None).unwrap().sources[0]
            .config
            .database,
        "reader"
    );
}

#[test]
fn explicit_username_wins_over_url_user() {
    let xml = source(
        "jdbc:postgresql://localhost/postgres?user=url-user",
        "<user-name>configured-user</user-name>",
    );
    assert_eq!(
        parse_datagrip_xml(&xml, None).unwrap().sources[0]
            .config
            .user,
        "configured-user"
    );
}

#[test]
fn data_source_file_merges_local_username_and_ssh_warning() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("dataSources.xml");
    fs::write(&path, PROJECT).unwrap();
    fs::write(directory.path().join("dataSources.local.xml"), LOCAL).unwrap();
    let result = import_file(&path).unwrap();
    let imported = &result.sources[0];
    assert_eq!(imported.config.user, "reader");
    assert!(
        imported
            .warnings
            .iter()
            .any(|warning| warning.starts_with("Blocking:") && warning.contains("SSH"))
    );
    assert!(
        !imported
            .warnings
            .iter()
            .any(|warning| warning.starts_with("The username"))
    );
    assert!(imported.requires_password);
}

#[test]
fn supports_driver_properties_and_tls_modes() {
    for (mode, expected) in [
        ("disable", "disable"),
        ("prefer", "prefer"),
        ("require", "require"),
        ("verify-ca", "verifyca"),
        ("verify-full", "verify"),
    ] {
        let extra = format!(
            "<user-name>reader</user-name><driver-properties><property name=\"sslmode\" value=\"{mode}\"/><property name=\"sslrootcert\" value=\"/cert/root.pem\"/><property name=\"currentSchema\" value=\"sales,public\"/></driver-properties>"
        );
        let imported = parse_datagrip_xml(
            &source("jdbc:postgresql://localhost/postgres", &extra),
            None,
        )
        .unwrap()
        .sources
        .remove(0);
        assert_eq!(serde_json::to_value(imported.config.tls).unwrap(), expected);
        assert_eq!(
            imported.config.ssl_root_cert.as_deref(),
            Some("/cert/root.pem")
        );
        assert_eq!(imported.config.search_path.as_deref(), Some("sales,public"));
        assert!(
            !imported
                .warnings
                .iter()
                .any(|warning| warning.starts_with("Blocking:"))
        );
    }
}

#[test]
fn query_parameters_override_driver_properties() {
    let extra = "<user-name>reader</user-name><driver-properties><property name=\"sslmode\" value=\"disable\"/></driver-properties>";
    let imported = parse_datagrip_xml(
        &source(
            "jdbc:postgresql://localhost/postgres?sslmode=require",
            extra,
        ),
        None,
    )
    .unwrap()
    .sources
    .remove(0);
    assert!(matches!(imported.config.tls, TlsMode::Require));
}

#[test]
fn ssl_boolean_uses_jdbc_verification_semantics() {
    let verified = parse_datagrip_xml(
        &source("jdbc:postgresql://localhost/postgres?ssl=true", ""),
        None,
    )
    .unwrap();
    assert!(matches!(verified.sources[0].config.tls, TlsMode::Verify));
    let disabled = parse_datagrip_xml(
        &source("jdbc:postgresql://localhost/postgres?ssl=false", ""),
        None,
    )
    .unwrap();
    assert!(matches!(disabled.sources[0].config.tls, TlsMode::Disable));
}

#[test]
fn unsupported_settings_are_explicit_and_never_echo_secrets() {
    let xml = source(
        "jdbc:postgresql://one.test:5432,two.test:5433/postgres?sslmode=allow&amp;sslkey=secret-key&amp;password=never-print-me&amp;readOnly=true&amp;socketFactory=special",
        "<proxy-properties><enabled>true</enabled></proxy-properties>",
    );
    let result = parse_datagrip_xml(&xml, None).unwrap();
    let imported = &result.sources[0];
    assert_eq!(imported.config.host, "one.test");
    assert!(imported.config.read_only);
    for phrase in [
        "multiple PostgreSQL hosts",
        "plaintext first",
        "client key",
        "Additional JDBC",
        "unsupported proxy",
    ] {
        assert!(
            imported
                .warnings
                .iter()
                .any(|warning| warning.starts_with("Blocking:") && warning.contains(phrase)),
            "missing warning for {phrase}"
        );
    }
    let warnings = imported.warnings.join(" ");
    assert!(!warnings.contains("never-print-me"));
    assert!(!warnings.contains("secret-key"));
    assert!(!warnings.contains("special"));
}

#[test]
fn invalid_sources_and_encoding_have_sanitized_errors() {
    let invalid = source(
        "jdbc:postgresql://host:invalid/postgres?password=secret",
        "",
    );
    let result = parse_datagrip_xml(&invalid, None).unwrap();
    assert!(result.sources.is_empty());
    assert!(!result.warnings.join(" ").contains("secret"));
    for path in ["%", "%GG", "%é", "%FF"] {
        let result = parse_datagrip_xml(
            &source(&format!("jdbc:postgresql://localhost/{path}"), ""),
            None,
        )
        .unwrap();
        assert!(result.sources.is_empty());
    }
}

#[test]
fn rejects_dtd_and_oversized_xml() {
    assert!(
        parse_datagrip_xml(
            "<!DOCTYPE x [<!ENTITY e 'secret'>]><data-sources>&e;</data-sources>",
            None
        )
        .is_err()
    );
    assert!(parse_datagrip_xml(&" ".repeat(8 * 1024 * 1024 + 1), None).is_err());
    assert!(parse_datagrip_xml("<broken>", None).is_err());
}

fn archive_file(path: &std::path::Path, entries: &[(&str, &str)]) {
    let file = fs::File::create(path).unwrap();
    let mut archive = zip::ZipWriter::new(file);
    for (name, text) in entries {
        archive
            .start_file(
                *name,
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
        archive.write_all(text.as_bytes()).unwrap();
    }
    archive.finish().unwrap();
}

#[test]
fn imports_settings_zip_without_extraction() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("settings.zip");
    archive_file(
        &path,
        &[
            ("options/dataSources.xml", PROJECT),
            ("options/dataSources.local.xml", LOCAL),
            ("options/ignored.xml", "<application/>"),
        ],
    );
    let result = import_file(&path).unwrap();
    assert_eq!(result.sources.len(), 1);
    assert_eq!(result.sources[0].config.user, "reader");
    assert_eq!(result.sources[0].source_path.as_deref(), path.to_str());
    assert!(!directory.path().join("options").exists());
}

#[test]
fn zip_rejects_traversal_and_compressed_xml_bombs() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("settings.zip");
    archive_file(&path, &[("../dataSources.xml", PROJECT)]);
    assert!(import_file(&path).is_err());
    archive_file(
        &path,
        &[("options/dataSources.xml", &" ".repeat(8 * 1024 * 1024 + 1))],
    );
    assert!(import_file(&path).is_err());
}

#[test]
fn discovery_reads_known_datagrip_versions_and_recent_project_paths() {
    let directory = tempdir().unwrap();
    let options = directory
        .path()
        .join("Library/Application Support/JetBrains/DataGrip2025.3/options");
    let project = directory.path().join("warehouse/.idea");
    fs::create_dir_all(&options).unwrap();
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join("dataSources.xml"), PROJECT).unwrap();
    fs::write(
        options.join("dataSources.xml"),
        source("jdbc:postgresql://localhost/postgres", ""),
    )
    .unwrap();
    fs::write(options.join("recentProjects.xml"), "<application><component><option name=\"additionalInfo\"><map><entry key=\"$USER_HOME$/warehouse\"/></map></option></component></application>").unwrap();
    let found = discover_datagrip_in(directory.path()).unwrap();
    assert_eq!(found.len(), 2);
    assert!(found.iter().any(
        |candidate| candidate.label == "warehouse · project data sources" && candidate.count == 1
    ));
    assert!(
        found
            .iter()
            .any(|candidate| candidate.label == "DataGrip2025.3 · global data sources")
    );
}

#[test]
fn profile_round_trip_strips_passwords_and_deduplicates_uuid() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("profiles.json");
    let xml = source(
        "jdbc:postgresql://localhost/postgres?user=reader&amp;password=secret-password",
        "",
    );
    let mut sources = parse_datagrip_xml(&xml, None).unwrap().sources;
    let mut updated = sources[0].clone();
    updated.config.name = "Updated name".into();
    sources.push(updated);
    let saved = save_profiles(&path, sources).unwrap();
    assert_eq!(saved.len(), 1);
    assert!(saved[0].config.password.is_empty());
    assert!(saved[0].requires_password);
    let text = fs::read_to_string(&path).unwrap();
    assert!(!text.contains("secret-password"));
    assert!(!text.contains("jdbc:"));
    let loaded = load_profiles(&path).unwrap();
    assert_eq!(loaded[0].config.name, "Updated name");
    assert!(loaded[0].config.password.is_empty());
    assert!(!fs::read_dir(directory.path()).unwrap().any(|file| {
        file.unwrap()
            .file_name()
            .to_string_lossy()
            .ends_with(".tmp")
    }));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[test]
fn loading_old_profiles_never_restores_stored_passwords() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("profiles.json");
    assert!(load_profiles(&path).unwrap().is_empty());
    let sources = parse_datagrip_xml(
        &source(
            "jdbc:postgresql://localhost/postgres?password=old-secret",
            "",
        ),
        None,
    )
    .unwrap()
    .sources;
    fs::write(&path, serde_json::to_vec(&sources).unwrap()).unwrap();
    let loaded = load_profiles(&path).unwrap();
    assert!(loaded[0].config.password.is_empty());
    assert!(loaded[0].requires_password);
}

#[test]
fn imported_ssl_config_matches_shipped_datagrip_serialization() {
    let extra = "<user-name>reader</user-name><ssl-config use-system-store=\"true\"><ca-cert>/cert/root.pem</ca-cert><enabled>true</enabled><mode>VERIFY_FULL</mode></ssl-config>";
    let imported = parse_datagrip_xml(&source("jdbc:postgresql://localhost/postgres", extra), None)
        .unwrap()
        .sources
        .remove(0);
    assert!(matches!(imported.config.tls, TlsMode::Verify));
    assert_eq!(
        imported.config.ssl_root_cert.as_deref(),
        Some("/cert/root.pem")
    );
    assert!(imported.warnings.is_empty());
    let default_mode =
        "<user-name>reader</user-name><ssl-config><enabled>true</enabled></ssl-config>";
    let imported = parse_datagrip_xml(
        &source("jdbc:postgresql://localhost/postgres", default_mode),
        None,
    )
    .unwrap()
    .sources
    .remove(0);
    assert!(matches!(imported.config.tls, TlsMode::VerifyCa));
}

#[test]
fn read_only_attribute_additional_properties_and_auth_are_not_dropped() {
    let xml = "<data-source name=\"Secure\" uuid=\"secure\" read-only=\"true\"><jdbc-url>jdbc:postgresql://localhost/postgres</jdbc-url><user-name>reader</user-name><jdbc-additional-properties><property name=\"currentSchema\" value=\"analytics\"/><property name=\"sslmode\" value=\"verify-ca\"/></jdbc-additional-properties><auth-provider>aws-iam</auth-provider><init-script>SET ROLE limited;</init-script><ssl-config use-ide-store=\"true\"><enabled>true</enabled><client-cert>/client.pem</client-cert></ssl-config></data-source>";
    let imported = parse_datagrip_xml(xml, None).unwrap().sources.remove(0);
    assert_eq!(imported.config.search_path.as_deref(), Some("analytics"));
    assert!(imported.config.read_only);
    assert!(matches!(imported.config.tls, TlsMode::VerifyCa));
    for phrase in [
        "initialization scripts",
        "authentication provider",
        "client key",
    ] {
        assert!(
            imported
                .warnings
                .iter()
                .any(|warning| warning.starts_with("Blocking:") && warning.contains(phrase))
        );
    }
}

#[test]
fn local_ssl_config_overrides_project_url_without_reading_private_keys() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("dataSources.xml");
    fs::write(
        &path,
        source("jdbc:postgresql://localhost/postgres?sslmode=disable", ""),
    )
    .unwrap();
    fs::write(directory.path().join("dataSources.local.xml"), "<project><component><data-source uuid=\"test-source\"><user-name>reader</user-name><ssl-config><ca-cert>/nonexistent/root.pem</ca-cert><enabled>true</enabled><mode>VERIFY_CA</mode></ssl-config></data-source></component></project>").unwrap();
    let imported = import_file(&path).unwrap().sources.remove(0);
    assert!(matches!(imported.config.tls, TlsMode::VerifyCa));
    assert_eq!(
        imported.config.ssl_root_cert.as_deref(),
        Some("/nonexistent/root.pem")
    );
    assert_eq!(imported.config.user, "reader");
    assert!(imported.warnings.is_empty());
}

#[test]
fn literal_password_whitespace_and_query_commas_are_preserved() {
    let imported = parse_datagrip_xml(
        &source(
            "jdbc:postgresql://localhost?user=reader&amp;password=a,b",
            "<password> p ss </password>",
        ),
        None,
    )
    .unwrap()
    .sources
    .remove(0);
    assert_eq!(imported.config.password, " p ss ");
    assert_eq!(imported.config.host, "localhost");
    assert!(
        !imported
            .warnings
            .iter()
            .any(|warning| warning.contains("multiple PostgreSQL hosts"))
    );
    let imported = parse_datagrip_xml(
        &source("jdbc:postgresql://localhost,backup?user=reader", ""),
        None,
    )
    .unwrap()
    .sources
    .remove(0);
    assert_eq!(imported.config.user, "reader");
    assert_eq!(imported.config.host, "localhost");
    assert!(
        imported
            .warnings
            .iter()
            .any(|warning| warning.contains("multiple PostgreSQL hosts"))
    );
}

#[test]
fn settings_zip_profile_source_path_can_reload_original_configuration() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("settings.zip");
    archive_file(&path, &[("options/dataSources.xml", PROJECT)]);
    let initial = import_file(&path).unwrap().sources.remove(0);
    let saved = save_profiles(&directory.path().join("profiles.json"), vec![initial]).unwrap();
    let source_path = saved[0].source_path.as_deref().unwrap();
    archive_file(
        &path,
        &[(
            "options/dataSources.xml",
            &PROJECT.replace("Warehouse", "Warehouse updated"),
        )],
    );
    let reloaded = import_file(std::path::Path::new(source_path)).unwrap();
    assert_eq!(reloaded.sources[0].id, saved[0].id);
    assert_eq!(reloaded.sources[0].config.name, "Warehouse updated");
}

#[test]
fn malformed_companion_settings_block_every_source_after_profile_save() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("dataSources.xml");
    let xml = format!(
        "<data-sources>{}{}</data-sources>",
        source("jdbc:postgresql://localhost/one?sslmode=disable", ""),
        source("jdbc:postgresql://localhost/two?sslmode=disable", "")
            .replace("test-source", "second-source")
    );
    fs::write(&path, xml).unwrap();
    fs::write(
        directory.path().join("dataSources.local.xml"),
        "<project><component>",
    )
    .unwrap();
    let imported = import_file(&path).unwrap();
    assert_eq!(imported.sources.len(), 2);
    assert!(!imported.warnings.is_empty());
    let saved = save_profiles(&directory.path().join("profiles.json"), imported.sources).unwrap();
    assert!(saved.iter().all(|source| {
        source
            .warnings
            .iter()
            .any(|warning| warning.starts_with("Blocking:") && warning.contains("local settings"))
    }));
}

#[test]
fn oversized_companion_settings_block_imported_connection() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("dataSources.xml");
    fs::write(&path, PROJECT).unwrap();
    fs::write(
        directory.path().join("dataSources.local.xml"),
        " ".repeat(8 * 1024 * 1024 + 1),
    )
    .unwrap();
    let imported = import_file(&path).unwrap();
    assert!(
        imported.sources[0]
            .warnings
            .iter()
            .any(|warning| warning.starts_with("Blocking:") && warning.contains("local settings"))
    );
}

const SSH_CONFIGS: &str = include_str!("fixtures/datagrip-ssh.xml");

fn ssh_reference(id: &str) -> String {
    source(
        "jdbc:postgresql://database.internal:5433/warehouse?sslmode=disable",
        &format!(
            "<user-name>reader</user-name><ssh-properties><enabled>true</enabled><ssh-config-id>{id}</ssh-config-id></ssh-properties>"
        ),
    )
}

#[test]
fn project_ssh_reference_is_imported_and_keeps_remote_database_target() {
    let directory = tempdir().unwrap();
    let project = directory.path().join("project/.idea");
    fs::create_dir_all(&project).unwrap();
    let path = project.join("dataSources.xml");
    fs::write(&path, PROJECT).unwrap();
    fs::write(project.join("dataSources.local.xml"), LOCAL).unwrap();
    fs::write(project.join("sshConfigs.xml"), SSH_CONFIGS).unwrap();
    let imported = import_file_with_home(&path, Some(directory.path()))
        .unwrap()
        .sources
        .remove(0);
    assert_eq!(imported.config.host, "db.example.test");
    assert_eq!(imported.config.port, 6432);
    let ssh = imported.config.ssh.unwrap();
    assert!(ssh.enabled);
    assert_eq!(ssh.host, "bastion.example.test");
    assert_eq!(ssh.port, 2222);
    assert_eq!(ssh.user, "tunnel-user");
    assert!(matches!(ssh.auth, fieldwork_lib::ssh::SshAuth::Key));
    assert_eq!(ssh.private_key.as_deref(), Some("/nonexistent/identity"));
    assert!(
        !imported
            .warnings
            .iter()
            .any(|warning| warning.starts_with("Blocking:"))
    );
}

#[test]
fn global_ssh_registry_supports_password_and_project_record_precedence() {
    let directory = tempdir().unwrap();
    let global = directory
        .path()
        .join("Library/Application Support/JetBrains/DataGrip2025.3/options");
    let project = directory.path().join("project/.idea");
    fs::create_dir_all(&global).unwrap();
    fs::create_dir_all(&project).unwrap();
    fs::write(global.join("sshConfigs.xml"), SSH_CONFIGS).unwrap();
    let path = project.join("dataSources.xml");
    fs::write(&path, ssh_reference("password-profile")).unwrap();
    let imported = import_file_with_home(&path, Some(directory.path()))
        .unwrap()
        .sources
        .remove(0);
    assert!(matches!(
        imported.config.ssh.unwrap().auth,
        fieldwork_lib::ssh::SshAuth::Password
    ));
    assert!(imported.warnings.is_empty());
    fs::write(
        project.join("sshConfigs.xml"),
        SSH_CONFIGS.replace("password.example.test", "project.example.test"),
    )
    .unwrap();
    let imported = import_file_with_home(&path, Some(directory.path()))
        .unwrap()
        .sources
        .remove(0);
    assert_eq!(imported.config.ssh.unwrap().host, "project.example.test");
}

#[test]
fn copied_xml_can_include_reference_record_or_legacy_inline_tunnel() {
    let xml = format!(
        "<export>{}{}</export>",
        ssh_reference("password-profile"),
        SSH_CONFIGS
    );
    let imported = parse_datagrip_xml(&xml, None).unwrap().sources.remove(0);
    assert_eq!(imported.config.ssh.unwrap().host, "password.example.test");
    let extra = "<user-name>reader</user-name><ssh-properties><enabled>true</enabled><proxy-host>bastion.test</proxy-host><proxy-port>2222</proxy-port><user>tunnel-user</user><use-password>false</use-password><key-file>/nonexistent/key</key-file><remote-host>remote.test</remote-host><remote-port>5433</remote-port><local-port>6543</local-port></ssh-properties>";
    let imported = parse_datagrip_xml(
        &source(
            "jdbc:postgresql://localhost:6543/postgres?sslmode=disable",
            extra,
        ),
        None,
    )
    .unwrap()
    .sources
    .remove(0);
    assert_eq!(imported.config.host, "remote.test");
    assert_eq!(imported.config.port, 5433);
    assert_eq!(imported.config.ssh.unwrap().host, "bastion.test");
}

#[test]
fn reimport_distinguishes_omitted_ssh_from_explicit_disabled_tunnel() {
    let missing = parse_datagrip_xml(PROJECT, None).unwrap().sources.remove(0);
    assert_eq!(missing.ssh_import_state, Some(SshImportState::Missing));
    assert!(missing.config.ssh.is_none());
    let directory = tempdir().unwrap();
    let path = directory.path().join("dataSources.xml");
    fs::write(&path, PROJECT).unwrap();
    fs::write(
        directory.path().join("dataSources.local.xml"),
        "<project><data-source uuid=\"postgres-warehouse\"><user-name>reader</user-name></data-source></project>",
    )
    .unwrap();
    for _ in 0..2 {
        let imported = import_file_with_home(&path, Some(directory.path()))
            .unwrap()
            .sources
            .remove(0);
        assert_eq!(imported.id, missing.id);
        assert_eq!(imported.config.user, "reader");
        assert_eq!(imported.ssh_import_state, Some(SshImportState::Missing));
        assert!(imported.config.ssh.is_none());
    }
    for setting in [
        "<ssh-properties><enabled>false</enabled></ssh-properties>",
        "<ssh-tunnel enabled=\"0\"/>",
    ] {
        let disabled = parse_datagrip_xml(
            &source("jdbc:postgresql://localhost/postgres", setting),
            None,
        )
        .unwrap()
        .sources
        .remove(0);
        assert_eq!(disabled.ssh_import_state, Some(SshImportState::Disabled));
        assert!(disabled.config.ssh.is_none());
    }
}

#[test]
fn companion_ssh_state_overrides_project_state_and_retains_missing_companion() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("dataSources.xml");
    fs::write(&path, ssh_reference("password-profile")).unwrap();
    fs::write(directory.path().join("sshConfigs.xml"), SSH_CONFIGS).unwrap();
    let local_path = directory.path().join("dataSources.local.xml");
    let local = |settings: &str| {
        format!(
            "<project><data-source uuid=\"test-source\"><user-name>reader</user-name>{settings}</data-source></project>"
        )
    };
    for (settings, expected, has_tunnel) in [
        ("", SshImportState::Configured, true),
        (
            "<ssh-properties><enabled>false</enabled></ssh-properties>",
            SshImportState::Disabled,
            false,
        ),
        (
            "<ssh-properties><enabled>true</enabled><ssh-config-id>missing</ssh-config-id></ssh-properties>",
            SshImportState::Unresolved,
            false,
        ),
    ] {
        fs::write(&local_path, local(settings)).unwrap();
        let imported = import_file_with_home(&path, Some(directory.path()))
            .unwrap()
            .sources
            .remove(0);
        assert_eq!(imported.ssh_import_state, Some(expected));
        assert_eq!(imported.config.ssh.is_some(), has_tunnel);
        assert_eq!(imported.ssh_credential_reference.is_some(), has_tunnel);
        assert_eq!(
            imported
                .warnings
                .iter()
                .any(|warning| warning.contains("SSH configuration could not be resolved")),
            expected == SshImportState::Unresolved
        );
    }
}

#[test]
fn ssh_import_state_is_optional_for_legacy_profiles_and_survives_sanitizing() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("profiles.json");
    let profile = parse_datagrip_xml(PROJECT, None).unwrap().sources.remove(0);
    save_profiles(&path, vec![profile]).unwrap();
    let mut json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(json[0]["sshImportState"], "missing");
    json[0].as_object_mut().unwrap().remove("sshImportState");
    fs::write(&path, serde_json::to_string(&json).unwrap()).unwrap();
    assert_eq!(load_profiles(&path).unwrap()[0].ssh_import_state, None);
}

#[test]
fn settings_zip_resolves_local_tunnel_to_included_ssh_registry() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("settings.zip");
    archive_file(
        &path,
        &[
            ("options/dataSources.xml", PROJECT),
            ("options/dataSources.local.xml", LOCAL),
            ("options/sshConfigs.xml", SSH_CONFIGS),
        ],
    );
    let imported = import_file_with_home(&path, Some(directory.path()))
        .unwrap()
        .sources
        .remove(0);
    assert_eq!(imported.config.ssh.unwrap().host, "bastion.example.test");
    assert!(
        !imported
            .warnings
            .iter()
            .any(|warning| warning.starts_with("Blocking:"))
    );
}

#[test]
fn missing_ssh_record_is_blocked_and_explicit_reload_resolves_it() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("dataSources.xml");
    fs::write(&path, ssh_reference("password-profile")).unwrap();
    let imported = import_file_with_home(&path, Some(directory.path()))
        .unwrap()
        .sources
        .remove(0);
    assert!(imported.config.ssh.is_none());
    assert!(
        imported
            .warnings
            .iter()
            .any(|warning| warning.starts_with("Blocking:")
                && warning.contains("SSH configuration could not be resolved"))
    );
    let saved = save_profiles(&directory.path().join("profiles.json"), vec![imported]).unwrap();
    fs::write(directory.path().join("sshConfigs.xml"), SSH_CONFIGS).unwrap();
    let imported = import_file_with_home(
        std::path::Path::new(saved[0].source_path.as_deref().unwrap()),
        Some(directory.path()),
    )
    .unwrap()
    .sources
    .remove(0);
    assert!(imported.config.ssh.is_some());
    assert!(
        !imported
            .warnings
            .iter()
            .any(|warning| warning.starts_with("Blocking:"))
    );
}

#[test]
fn ssh_passwords_and_passphrases_are_not_stored_in_connection_files() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("profiles.json");
    let xml = format!(
        "<export>{}<sshConfig id=\"password-profile\" host=\"ssh.test\" username=\"tunnel\" authType=\"PASSWORD\" password=\"ssh-secret\" passphrase=\"key-secret\"/></export>",
        ssh_reference("password-profile")
    );
    let sources = parse_datagrip_xml(&xml, None).unwrap().sources;
    assert_eq!(
        sources[0].config.ssh.as_ref().unwrap().password,
        "ssh-secret"
    );
    fs::write(&path, serde_json::to_vec(&sources).unwrap()).unwrap();
    let loaded = load_profiles(&path).unwrap();
    assert!(loaded[0].config.ssh.as_ref().unwrap().password.is_empty());
    assert!(loaded[0].config.ssh.as_ref().unwrap().passphrase.is_empty());
    let saved = save_profiles(&path, sources).unwrap();
    assert!(saved[0].config.ssh.as_ref().unwrap().password.is_empty());
    let text = fs::read_to_string(path).unwrap();
    assert!(!text.contains("ssh-secret"));
    assert!(!text.contains("key-secret"));
    assert!(
        !saved[0]
            .warnings
            .iter()
            .any(|warning| warning.contains("Supplied SSH passwords"))
    );
}

fn openssh_import(
    home: &std::path::Path,
    record: &str,
    config: &str,
) -> fieldwork_lib::datagrip::ImportedSource {
    let project = home.join("project/.idea");
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(home.join(".ssh")).unwrap();
    fs::write(home.join(".ssh/config"), config).unwrap();
    let path = project.join("dataSources.xml");
    fs::write(&path, ssh_reference("openssh")).unwrap();
    fs::write(project.join("sshConfigs.xml"), format!("<project><component name=\"SshConfigs\"><configs>{record}</configs></component></project>")).unwrap();
    import_file_with_home(&path, Some(home))
        .unwrap()
        .sources
        .remove(0)
}

#[test]
fn openssh_matching_first_values_and_alias_are_resolved_without_reading_keys() {
    let directory = tempdir().unwrap();
    let record = "<sshConfig id=\"openssh\" host=\"warehouse-alias\" authType=\"KEY_PAIR\" useOpenSSHConfig=\"true\"/>";
    let config = "Host = warehouse-* !excluded-*\n  HostName = actual.example.test\n  User tunnel-user\n  Port 2222\n  IdentityFile \"~/.ssh/key with spaces\"\n  UserKnownHostsFile ~/.ssh/custom_hosts\nHost *\n  User fallback\n  Port 22\n";
    let imported = openssh_import(directory.path(), record, config);
    let reference = imported.ssh_credential_reference.as_ref().unwrap();
    assert_eq!(reference.id, "openssh");
    assert_eq!(reference.host, "warehouse-alias");
    assert_eq!(reference.port, "");
    let ssh = imported.config.ssh.unwrap();
    assert_eq!(ssh.host, "actual.example.test");
    assert_eq!(ssh.user, "tunnel-user");
    assert_eq!(ssh.port, 2222);
    assert_eq!(
        ssh.private_key.as_deref(),
        directory.path().join(".ssh/key with spaces").to_str()
    );
    assert_eq!(
        ssh.known_hosts_path.as_deref(),
        directory.path().join(".ssh/custom_hosts").to_str()
    );
    assert!(imported.warnings.is_empty());
}

#[test]
fn ssh_credential_reference_preserves_literal_port_and_resolved_record_identity() {
    let xml = format!(
        "<export>{}<sshConfig id=\"password-profile\" host=\"password.example.test\" port=\"00022\" username=\"tunnel-user\" authType=\"PASSWORD\"/></export>",
        ssh_reference("password-profile")
    );
    let imported = parse_datagrip_xml(&xml, None).unwrap().sources.remove(0);
    assert_eq!(imported.config.ssh.as_ref().unwrap().port, 22);
    let reference = imported.ssh_credential_reference.unwrap();
    assert_eq!(reference.id, "password-profile");
    assert_eq!(reference.host, "password.example.test");
    assert_eq!(reference.port, "00022");

    let legacy = parse_datagrip_xml(
        &source(
            "jdbc:postgresql://localhost/postgres",
            "<ssh-properties enabled=\"true\" host=\"bastion.example.test\"><user>reader</user></ssh-properties>",
        ),
        None,
    )
    .unwrap()
    .sources
    .remove(0);
    assert!(legacy.config.ssh.is_some());
    assert!(legacy.ssh_credential_reference.is_none());
}

#[test]
fn local_settings_use_exact_source_uuid_without_borrowing_neighbor_ssh_credentials() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("dataSources.xml");
    fs::write(
        &path,
        "<data-sources><data-source uuid=\"direct-new\" name=\"Develop new\"><jdbc-url>jdbc:postgresql://direct.example.test:5432/api</jdbc-url></data-source><data-source uuid=\"tunnel-old\" name=\"Develop\"><jdbc-url>jdbc:postgresql://localhost:5432/api</jdbc-url></data-source></data-sources>",
    )
    .unwrap();
    fs::write(
        path.with_file_name("dataSources.local.xml"),
        "<project><data-source uuid=\"direct-new\"><user-name>api</user-name><secret-storage>master_key</secret-storage></data-source><data-source uuid=\"tunnel-old\"><user-name>root</user-name><ssh-properties><enabled>true</enabled><ssh-config-id>password-profile</ssh-config-id></ssh-properties></data-source></project>",
    )
    .unwrap();
    fs::write(path.with_file_name("sshConfigs.xml"), SSH_CONFIGS).unwrap();
    let sources = import_file_with_home(&path, Some(directory.path()))
        .unwrap()
        .sources;
    let direct = &sources[0];
    assert_eq!(direct.source_id.as_deref(), Some("direct-new"));
    assert_eq!(direct.config.host, "direct.example.test");
    assert_eq!(direct.config.user, "api");
    assert!(direct.config.password.is_empty());
    assert!(direct.config.ssh.is_none());
    assert!(direct.ssh_credential_reference.is_none());
    let tunnel = &sources[1];
    assert_eq!(tunnel.config.host, "localhost");
    assert_eq!(tunnel.config.user, "root");
    assert_eq!(
        tunnel.ssh_credential_reference.as_ref().unwrap().id,
        "password-profile"
    );
}

#[test]
fn credential_source_reloads_exact_original_identity_and_rejects_changed_targets() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("dataSources.xml");
    fs::write(
        &path,
        source(
            "jdbc:postgresql://database.example.test:5433/warehouse",
            "<user-name>reader</user-name>",
        ),
    )
    .unwrap();
    let profile = import_file(&path).unwrap().sources.remove(0);
    assert_eq!(
        credential_source(&profile).unwrap().source_id.as_deref(),
        Some("test-source")
    );
    for field in ["host", "port", "database", "user", "ssh"] {
        let mut changed = profile.clone();
        match field {
            "host" => changed.config.host = "different.example.test".into(),
            "port" => changed.config.port = 6432,
            "database" => changed.config.database = "different".into(),
            "user" => changed.config.user = "different".into(),
            "ssh" => {
                changed.config.ssh = parse_datagrip_xml(
                    &format!(
                        "<export>{}{SSH_CONFIGS}</export>",
                        ssh_reference("password-profile")
                    ),
                    None,
                )
                .unwrap()
                .sources
                .remove(0)
                .config
                .ssh;
            }
            _ => unreachable!(),
        }
        assert!(credential_source(&changed).is_err());
    }
    let mut unknown = profile.clone();
    unknown.source_id = Some("another-source".into());
    assert!(credential_source(&unknown).is_err());
    let mut clipboard = profile.clone();
    clipboard.source_path = None;
    assert!(credential_source_with_home(&clipboard, Some(directory.path())).is_err());
    fs::write(
        &path,
        source(
            "jdbc:postgresql://database.example.test:5433/warehouse",
            "<user-name>changed-reader</user-name>",
        ),
    )
    .unwrap();
    assert!(credential_source(&profile).is_err());
}

#[test]
fn credential_source_ignores_saved_ssh_reference_and_rejects_ambiguous_original_identity() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("dataSources.xml");
    let xml = ssh_reference("password-profile");
    fs::write(&path, &xml).unwrap();
    fs::write(path.with_file_name("sshConfigs.xml"), SSH_CONFIGS).unwrap();
    let mut profile = import_file(&path).unwrap().sources.remove(0);
    profile.ssh_credential_reference = Some(SshCredentialReference {
        id: "unrelated-identity".into(),
        host: "unrelated.example.test".into(),
        port: "9999".into(),
    });
    let actual = credential_source(&profile).unwrap();
    let reference = actual.ssh_credential_reference.unwrap();
    assert_eq!(reference.id, "password-profile");
    assert_eq!(reference.host, "password.example.test");
    assert_eq!(reference.port, "22");
    fs::write(&path, format!("<export>{xml}{xml}</export>")).unwrap();
    assert!(credential_source(&profile).is_err());
}

#[test]
fn credential_source_rejects_unresolved_original_ssh_settings() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("dataSources.xml");
    fs::write(&path, ssh_reference("missing-profile")).unwrap();
    let profile = import_file(&path).unwrap().sources.remove(0);
    assert!(profile.config.ssh.is_none());
    assert!(credential_source(&profile).is_err());
}

#[test]
fn copied_xml_credential_origin_requires_unique_known_uuid_and_matching_target() {
    let directory = tempdir().unwrap();
    let xml = source(
        "jdbc:postgresql://database.example.test:5433/warehouse",
        "<user-name>reader</user-name>",
    );
    let profile = parse_datagrip_xml(&xml, None).unwrap().sources.remove(0);
    let options = directory
        .path()
        .join("Library/Application Support/JetBrains/DataGrip2025.3/options");
    fs::create_dir_all(&options).unwrap();
    let path = options.join("dataSources.xml");
    fs::write(&path, &xml).unwrap();
    let resolved = credential_source_with_home(&profile, Some(directory.path())).unwrap();
    assert_eq!(resolved.source_path.as_deref(), path.to_str());
    let mut changed = profile.clone();
    changed.config.user = "another-user".into();
    assert!(credential_source_with_home(&changed, Some(directory.path())).is_err());
    fs::write(&path, xml.replace("test-source", "same-name-other-id")).unwrap();
    assert!(credential_source_with_home(&profile, Some(directory.path())).is_err());
    fs::write(&path, &xml).unwrap();
    fs::write(options.join("database.xml"), &xml).unwrap();
    assert!(credential_source_with_home(&profile, Some(directory.path())).is_err());
    let mut explicit = profile.clone();
    explicit.source_path = Some(path.to_string_lossy().into_owned());
    assert!(credential_source_with_home(&explicit, Some(directory.path())).is_ok());
}

#[test]
fn explicit_datagrip_ssh_fields_win_and_unmatched_proxy_is_ignored() {
    let directory = tempdir().unwrap();
    let record = "<sshConfig id=\"openssh\" host=\"warehouse\" port=\"2223\" username=\"explicit-user\" keyPath=\"/explicit/key\" authType=\"KEY_PAIR\" useOpenSSHConfig=\"true\"/>";
    let config = "Host excluded-*\n ProxyCommand shell command\nHost warehouse\n User = other-user\n Port = 22\n IdentityFile /other/key\n";
    let imported = openssh_import(directory.path(), record, config);
    let ssh = imported.config.ssh.unwrap();
    assert_eq!(ssh.user, "explicit-user");
    assert_eq!(ssh.port, 2223);
    assert_eq!(ssh.private_key.as_deref(), Some("/explicit/key"));
    assert!(imported.warnings.is_empty());
}

#[test]
fn openssh_proxy_include_match_and_commands_are_blocked_without_execution() {
    for directive in [
        "ProxyCommand touch /tmp/never-execute-fieldwork",
        "ProxyJump gateway",
        "Include other.conf",
        "Match exec dangerous-command",
        "CertificateFile /client-cert.pub",
    ] {
        let directory = tempdir().unwrap();
        let record = "<sshConfig id=\"openssh\" host=\"warehouse\" port=\"22\" username=\"tunnel\" authType=\"OPEN_SSH\" useOpenSSHConfig=\"true\"/>";
        let imported = openssh_import(
            directory.path(),
            record,
            &format!("Host warehouse\n {directive}\n"),
        );
        assert!(
            imported
                .warnings
                .iter()
                .any(|warning| warning.starts_with("Blocking:")),
            "{directive}"
        );
        assert!(!imported.warnings.join(" ").contains("dangerous-command"));
        assert!(!directory.path().join("never-execute-fieldwork").exists());
    }
}

#[test]
fn multiple_openssh_identity_files_require_explicit_key_selection() {
    let directory = tempdir().unwrap();
    let record = "<sshConfig id=\"openssh\" host=\"warehouse\" username=\"tunnel\" authType=\"KEY_PAIR\" useOpenSSHConfig=\"true\"/>";
    let imported = openssh_import(
        directory.path(),
        record,
        "Host warehouse\n IdentityFile /first/key\n IdentityFile /second/key\n",
    );
    assert!(
        imported
            .warnings
            .iter()
            .any(|warning| warning.starts_with("Blocking:")
                && warning.contains("multiple identity files"))
    );
}

#[test]
#[ignore]
fn verify_installed_datagrip_import_read_only() {
    let candidates = fieldwork_lib::datagrip::discover_datagrip().unwrap();
    let mut resolved_ssh = 0;
    let mut unresolved_ssh = 0;
    let mut unsupported_openssh = 0;
    let mut unsupported_proxy = 0;
    let mut incomplete_ssh = 0;
    for candidate in candidates {
        let imported = import_file(std::path::Path::new(&candidate.path)).unwrap();
        for source in imported.sources {
            if source.config.ssh.is_some() {
                resolved_ssh += 1;
            }
            if source
                .warnings
                .iter()
                .any(|warning| warning.contains("referenced DataGrip SSH configuration"))
            {
                unresolved_ssh += 1;
            }
            if source
                .warnings
                .iter()
                .any(|warning| warning.starts_with("Blocking: Imported SSH OpenSSH"))
            {
                unsupported_openssh += 1;
            }
            if source
                .warnings
                .iter()
                .any(|warning| warning.starts_with("Blocking: Additional SSH"))
            {
                unsupported_proxy += 1;
            }
            if source.warnings.iter().any(|warning| {
                warning.starts_with("Blocking: The imported SSH")
                    || warning.starts_with("Blocking: An SSH key")
            }) {
                incomplete_ssh += 1;
            }
        }
    }
    println!(
        "Resolved SSH sources: {resolved_ssh}; unresolved references: {unresolved_ssh}; unsupported OpenSSH rules: {unsupported_openssh}; unsupported SSH proxy overrides: {unsupported_proxy}; incomplete SSH settings: {incomplete_ssh}."
    );
    assert!(resolved_ssh > 0);
}

#[test]
fn openssh_custom_agent_socket_is_imported_without_reading_or_connecting_it() {
    let directory = tempdir().unwrap();
    let record = "<sshConfig id=\"openssh\" host=\"warehouse\" port=\"22\" username=\"tunnel\" authType=\"OPEN_SSH\" useOpenSSHConfig=\"true\"/>";
    for socket in ["~/.ssh/agent.sock", "%d/.ssh/agent.sock"] {
        let imported = openssh_import(
            directory.path(),
            record,
            &format!("Host warehouse\n IdentityAgent {socket}\n"),
        );
        let ssh = imported.config.ssh.unwrap();
        assert!(matches!(ssh.auth, fieldwork_lib::ssh::SshAuth::Agent));
        assert_eq!(
            ssh.agent_socket_path.as_deref(),
            directory.path().join(".ssh/agent.sock").to_str()
        );
        assert!(imported.warnings.is_empty());
    }
    for socket in ["SSH_AUTH_SOCK", "${SSH_AUTH_SOCK}"] {
        let imported = openssh_import(
            directory.path(),
            record,
            &format!("Host warehouse\n IdentityAgent {socket}\n"),
        );
        assert!(imported.config.ssh.unwrap().agent_socket_path.is_none());
        assert!(imported.warnings.is_empty());
    }
}

#[test]
fn disabled_or_unresolved_agent_socket_blocks_agent_authentication() {
    let directory = tempdir().unwrap();
    let agent = "<sshConfig id=\"openssh\" host=\"warehouse\" port=\"22\" username=\"tunnel\" authType=\"OPEN_SSH\" useOpenSSHConfig=\"true\"/>";
    for socket in [
        "none",
        "$UNKNOWN/agent.sock",
        "%r/agent.sock",
        "relative/agent.sock",
    ] {
        let imported = openssh_import(
            directory.path(),
            agent,
            &format!("Host warehouse\n IdentityAgent {socket}\n"),
        );
        assert!(
            imported
                .warnings
                .iter()
                .any(|warning| warning.starts_with("Blocking:"))
        );
    }
    let key = "<sshConfig id=\"openssh\" host=\"warehouse\" port=\"22\" username=\"tunnel\" authType=\"KEY_PAIR\" keyPath=\"/key/file\" useOpenSSHConfig=\"true\"/>";
    let imported = openssh_import(
        directory.path(),
        key,
        "Host warehouse\n IdentityAgent $UNKNOWN/agent.sock\n",
    );
    assert!(imported.warnings.is_empty());
}
