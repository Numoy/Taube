use super::*;

const SSH_CONFIGS: &str = include_str!("../fixtures/datagrip-ssh.xml");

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
