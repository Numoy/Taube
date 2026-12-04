#[path = "datagrip/ssh.rs"]
mod ssh;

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

#[test]
fn datagrip_import_rejects_non_regular_files_and_zip_bombs() {
    use std::io::Write;
    let directory = tempdir().unwrap();
    assert!(import_file(directory.path()).is_err());

    let zip_path = directory.path().join("bomb.zip");
    let file = fs::File::create(&zip_path).unwrap();
    let mut writer = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    writer.start_file(".idea/dataSources.xml", options).unwrap();
    let big = vec![b' '; 9 * 1024 * 1024];
    writer.write_all(&big).unwrap();
    writer.finish().unwrap();

    let err = import_file(&zip_path)
        .err()
        .expect("zip bomb import should fail");
    assert!(
        err.contains("limit") || err.contains("large") || err.contains("size"),
        "{err}"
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
