use super::*;

#[test]
fn parses_tableplus_dbeaver_pgadmin_pgpass_and_pgservice_without_leaking_passwords() {
    let tp = r#"<?xml version="1.0" encoding="UTF-8"?>
    <plist version="1.0"><array><dict>
        <key>ID</key><string>tp-1</string>
        <key>ConnectionName</key><string>Prod Analytics</string>
        <key>Driver</key><string>PostgreSQL</string>
        <key>ServerAddress</key><string>db.prod.example</string>
        <key>ServerPort</key><string>5433</string>
        <key>DatabaseName</key><string>analytics</string>
        <key>DatabaseUser</key><string>reader</string>
        <key>Enviroment</key><string>production</string>
        <key>isOverSSH</key><true/>
        <key>sshAddress</key><string>bastion.example</string>
        <key>sshPort</key><string>2222</string>
        <key>sshUser</key><string>ops</string>
    </dict></array></plist>"#;
    let tp_res = parse_client_import(ExternalClientFormat::Tableplus, tp, None).unwrap();
    assert_eq!(tp_res.sources.len(), 1);
    assert_eq!(tp_res.sources[0].config.name, "Prod Analytics");
    assert_eq!(tp_res.sources[0].config.port, 5433);
    assert!(tp_res.sources[0].config.read_only);
    assert_eq!(
        tp_res.sources[0].config.ssh.as_ref().unwrap().host,
        "bastion.example"
    );

    let dbeaver = r#"{"connections":{"pg-1":{"provider":"postgresql","driver":"postgres-jdbc","name":"Staging DB","type":"staging","configuration":{"host":"stg.example","port":"5432","database":"app","user":"svc","properties":{"sslmode":"verify-full"}}},"mysql-1":{"provider":"mysql","name":"Skip Me"}}}"#;
    let db_res = parse_client_import(ExternalClientFormat::Dbeaver, dbeaver, None).unwrap();
    assert_eq!(db_res.sources.len(), 1);
    assert_eq!(db_res.sources[0].config.name, "Staging DB");
    assert!(matches!(db_res.sources[0].config.tls, TlsMode::Verify));

    let pgadmin = r#"{"Servers":{"1":{"Name":"Warehouse","Host":"wh.example","Port":5432,"MaintenanceDB":"wh","Username":"bi","SSLMode":"require","UseSSHTunnel":1,"TunnelHost":"jump.example","TunnelPort":22,"TunnelUsername":"bi"}}}"#;
    let pga_res = parse_client_import(ExternalClientFormat::Pgadmin, pgadmin, None).unwrap();
    assert_eq!(pga_res.sources.len(), 1);
    assert_eq!(pga_res.sources[0].config.database, "wh");
    assert!(pga_res.sources[0].config.ssh.as_ref().unwrap().enabled);

    let pgpass =
        "# comment\ndb.example:5432:billing:acct:super-secret-pass\n*:*:*:postgres:secret2\n";
    let pgp_res = parse_client_import(ExternalClientFormat::Pgpass, pgpass, None).unwrap();
    assert_eq!(pgp_res.sources.len(), 2);
    assert!(pgp_res.sources.iter().all(|s| s.config.password.is_empty()));
    assert_eq!(pgp_res.sources[0].config.host, "db.example");

    let pgsvc = "[reporting]\nhost=rep.example\nport=5434\ndbname=rep\nuser=bi\nsslmode=verify-ca\nsslcert=/certs/client.crt\nsslkey=/certs/client.key\n";
    let svc_res = parse_client_import(ExternalClientFormat::Pgservice, pgsvc, None).unwrap();
    assert_eq!(svc_res.sources.len(), 1);
    assert_eq!(svc_res.sources[0].config.name, "reporting");
    assert_eq!(
        svc_res.sources[0].config.ssl_client_cert.as_deref(),
        Some("/certs/client.crt")
    );
}

#[test]
fn discovers_local_sockets_postgres_app_homebrew_pgpass_and_pgservice() {
    let dir = tempfile::tempdir().unwrap();
    let sock_dir = dir.path().join("socks");
    let home_dir = dir.path().join("home");
    let brew_dir = dir.path().join("brew");
    std::fs::create_dir_all(&sock_dir).unwrap();
    std::fs::create_dir_all(home_dir.join("Library/Application Support/Postgres/var-17")).unwrap();
    std::fs::create_dir_all(brew_dir.join("postgresql@17")).unwrap();

    std::fs::write(sock_dir.join(".s.PGSQL.5432"), "").unwrap();
    std::fs::write(sock_dir.join(".s.PGSQL.5432.lock"), "").unwrap();
    std::fs::write(sock_dir.join(".s.PGSQL.0"), "").unwrap();
    std::fs::write(sock_dir.join(".s.PGSQL.bad"), "").unwrap();
    std::fs::write(sock_dir.join("other"), "").unwrap();
    std::fs::write(
        home_dir.join("Library/Application Support/Postgres/var-17/postmaster.pid"),
        "123\n/data\n1000\n5433\n",
    )
    .unwrap();
    std::fs::write(
        brew_dir.join("postgresql@17/postmaster.pid"),
        "456\n/data\n1000\n5434\n",
    )
    .unwrap();
    std::fs::write(
        home_dir.join(".pgpass"),
        "pgpass.example:5435:sales:alice:p\\:ass\nshort:line\n",
    )
    .unwrap();
    std::fs::write(
        home_dir.join(".pg_service.conf"),
        "; comment\n[local_svc]\nhost=svc.example\nport=5436\ndbname=svc_db\nuser=svc_u\n",
    )
    .unwrap();

    let items = discover_local_postgres_in(
        Some(&home_dir),
        &[&sock_dir, &dir.path().join("missing")],
        &[&brew_dir, &dir.path().join("missing-brew")],
        None,
    );
    assert!(items.iter().any(|i| i.source == "socket" && i.port == 5432));
    assert!(
        items
            .iter()
            .any(|i| i.source == "postgres-app" && i.port == 5433)
    );
    assert!(
        items
            .iter()
            .any(|i| i.source == "homebrew" && i.port == 5434)
    );
    assert!(
        items
            .iter()
            .any(|i| i.source == "pgpass" && i.host == "pgpass.example")
    );
    assert!(
        items
            .iter()
            .any(|i| i.source == "pg-service" && i.host == "svc.example")
    );
    let _ = discover_local_postgres();
}

#[test]
fn handles_client_import_files_warnings_and_error_cases() {
    let dir = tempfile::tempdir().unwrap();
    assert!(import_client_file(ExternalClientFormat::Pgpass, dir.path()).is_err());

    let svc_file = dir.path().join("svc.conf");
    std::fs::write(&svc_file, "[s1]\nhost=h\nsslmode=disable\n").unwrap();
    assert_eq!(
        import_client_file(ExternalClientFormat::Pgservice, &svc_file)
            .unwrap()
            .sources
            .len(),
        1
    );

    let dbeaver_ssh = r#"{"connections":{"1":{"provider":"postgresql","name":"SSH","type":"dev","configuration":{"host":"db.example","port":5432,"database":"app","user":"u","properties":{"sslmode":"prefer"},"handlers":{"ssh_tunnel":{"enabled":true,"properties":{"host":"jump","port":22,"user":"ops"}}}}}}}"#;
    let res = parse_client_import(ExternalClientFormat::Dbeaver, dbeaver_ssh, None).unwrap();
    assert_eq!(res.sources.len(), 1);
    assert!(res.sources[0].config.ssh.as_ref().unwrap().enabled);

    assert!(parse_client_import(ExternalClientFormat::Tableplus, "<bad", None).is_err());
    assert!(parse_client_import(ExternalClientFormat::Dbeaver, "{}", None).is_err());
    assert!(parse_client_import(ExternalClientFormat::Pgadmin, "{}", None).is_err());
    assert!(
        !parse_client_import(
            ExternalClientFormat::Tableplus,
            "<plist><dict><key>Driver</key><string>MySQL</string><false/></dict></plist>",
            None,
        )
        .unwrap()
        .warnings
        .is_empty()
    );
    assert!(
        !parse_client_import(ExternalClientFormat::Dbeaver, r#"{"connections":{}}"#, None)
            .unwrap()
            .warnings
            .is_empty()
    );
    assert!(
        !parse_client_import(ExternalClientFormat::Pgadmin, r#"{"Servers":{}}"#, None)
            .unwrap()
            .warnings
            .is_empty()
    );
    assert!(
        !parse_client_import(ExternalClientFormat::Pgpass, "# only comment", None)
            .unwrap()
            .warnings
            .is_empty()
    );
    assert!(
        !parse_client_import(ExternalClientFormat::Pgservice, "# empty", None)
            .unwrap()
            .warnings
            .is_empty()
    );
    assert!(matches!(
        map_ssl_mode(Some("disable"), "remote"),
        TlsMode::Disable
    ));
    assert!(matches!(
        map_ssl_mode(Some("prefer"), "remote"),
        TlsMode::Prefer
    ));
    assert!(matches!(
        map_ssl_mode(Some("require"), "remote"),
        TlsMode::Require
    ));
    assert!(matches!(
        map_ssl_mode(Some("verify-ca"), "remote"),
        TlsMode::VerifyCa
    ));
    assert!(matches!(
        map_ssl_mode(Some("verify-full"), "remote"),
        TlsMode::Verify
    ));
    assert!(matches!(map_ssl_mode(None, "remote"), TlsMode::Prefer));
    assert!(matches!(map_ssl_mode(None, "/tmp"), TlsMode::Disable));
    assert!(matches!(
        map_environment(Some("development")),
        Some(ConnectionEnvironment::Development)
    ));
}
