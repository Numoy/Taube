use super::support::PostgresFixture;
use serde_json::json;
use std::time::Duration;
use taube_lib::database::{ConnectionConfig, DatabaseService, TlsMode};
use taube_lib::datagrip::{import_file, load_profiles, save_profiles};

#[tokio::test]
async fn failed_project_mutations_preserve_the_connected_session_and_transaction() {
    use taube_lib::windows::ProjectWindows;
    let (fixture, _) = PostgresFixture::start().await;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let windows = ProjectWindows::default();
    let workspace = windows.load(&path, &legacy, "main").unwrap();
    let mut other = workspace.projects[0].clone();
    other.id = "other".into();
    other.name = "Other".into();
    windows.add(&path, &legacy, "main", other, false).unwrap();
    let service = windows.database("main").unwrap();
    service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute("BEGIN; CREATE TEMP TABLE mutation_isolation (id integer); INSERT INTO mutation_isolation VALUES (42)".into())
        .await
        .unwrap();
    let duplicate = workspace.projects[0].clone();
    assert!(
        service
            .disconnect_after(|| windows.add(&path, &legacy, "main", duplicate, true))
            .await
            .is_err()
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        let selected = service
            .disconnect_after(|| windows.select(&path, &legacy, "main", "other"))
            .await;
        let removed = service
            .disconnect_after(|| windows.remove_project(&path, &legacy, "main"))
            .await;
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(selected.is_err());
        assert!(removed.is_err());
    }
    let result = service
        .execute("SELECT id FROM mutation_isolation".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("42")]]);
    assert_eq!(
        windows
            .load(&path, &legacy, "main")
            .unwrap()
            .active_project_id,
        workspace.active_project_id
    );
    service.execute("ROLLBACK".into()).await.unwrap();
    service
        .disconnect_after(|| windows.select(&path, &legacy, "main", "other"))
        .await
        .unwrap();
    assert!(service.execute("SELECT 1".into()).await.is_err());
    assert_eq!(
        windows
            .load(&path, &legacy, "main")
            .unwrap()
            .active_project_id,
        "other"
    );
}

#[tokio::test]
async fn testing_a_connection_preserves_active_transactions_and_releases_probe_sessions() {
    let (fixture, service) = PostgresFixture::start().await;
    service
        .execute("BEGIN; CREATE TEMP TABLE probe_isolation (id integer); INSERT INTO probe_isolation VALUES (42)".into())
        .await
        .unwrap();
    let initial = service
        .execute("SELECT pg_backend_pid(), count(*) FROM pg_stat_activity WHERE application_name = 'Taube'".into())
        .await
        .unwrap();
    let info = DatabaseService::test_connection(fixture.config.clone())
        .await
        .unwrap();
    assert_eq!(info.database, "postgres");
    let mut invalid = fixture.config.clone();
    invalid.database = "nonexistent_probe_database".into();
    assert!(DatabaseService::test_connection(invalid).await.is_err());
    let result = service
        .execute("SELECT id FROM probe_isolation; SELECT pg_backend_pid()".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("42")]]);
    assert_eq!(
        result.statements[1].rows[0][0],
        initial.statements[0].rows[0][0]
    );
    for _ in 0..50 {
        service
            .execute("SELECT pg_stat_clear_snapshot()".into())
            .await
            .unwrap();
        let result = service
            .execute(
                "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'Taube'".into(),
            )
            .await
            .unwrap();
        if result.statements[0].rows[0][0] == initial.statements[0].rows[0][1] {
            service.execute("ROLLBACK".into()).await.unwrap();
            service.disconnect().await.unwrap();
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("Test Connection leaked PostgreSQL sessions");
}

#[tokio::test]
async fn isolated_source_introspection_preserves_active_transactions_and_releases_sessions() {
    let (_first_fixture, active) = PostgresFixture::start().await;
    let (second_fixture, observer) = PostgresFixture::start().await;
    observer
        .execute("CREATE SCHEMA catalog_source; CREATE TABLE catalog_source.widgets (id integer PRIMARY KEY)".into())
        .await
        .unwrap();
    active
        .execute("BEGIN; CREATE TEMP TABLE source_isolation (id integer); INSERT INTO source_isolation VALUES (42)".into())
        .await
        .unwrap();
    let initial_pid = active
        .execute("SELECT pg_backend_pid()".into())
        .await
        .unwrap();
    let initial_sessions = observer
        .execute("SELECT count(*) FROM pg_stat_activity WHERE application_name = 'Taube'".into())
        .await
        .unwrap();
    let schema = DatabaseService::introspect_source(second_fixture.config.clone())
        .await
        .unwrap();
    assert!(schema.schemas.contains(&"catalog_source".into()));
    assert!(schema.tables.iter().any(|table| {
        table.schema == "catalog_source" && table.name == "widgets" && table.columns[0].primary_key
    }));
    let mut invalid = second_fixture.config.clone();
    invalid.database = "nonexistent_introspection_database".into();
    assert!(DatabaseService::introspect_source(invalid).await.is_err());
    assert_eq!(
        active.transaction_status().await.unwrap().state,
        "transaction"
    );
    let result = active
        .execute("SELECT id FROM source_isolation; SELECT pg_backend_pid()".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("42")]]);
    assert_eq!(result.statements[1].rows, initial_pid.statements[0].rows);
    for _ in 0..50 {
        let sessions = observer
            .execute(
                "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'Taube'".into(),
            )
            .await
            .unwrap();
        if sessions.statements[0].rows == initial_sessions.statements[0].rows {
            active.execute("ROLLBACK".into()).await.unwrap();
            active.disconnect().await.unwrap();
            observer.disconnect().await.unwrap();
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("Source introspection leaked PostgreSQL sessions");
}

#[tokio::test]
async fn rejects_invalid_inputs_retains_failed_reconnect_and_disconnects() {
    let (fixture, service) = PostgresFixture::start().await;
    let mut invalid = fixture.config.clone();
    invalid.port = 0;
    assert!(
        service
            .connect(invalid)
            .await
            .unwrap_err()
            .message
            .contains("Port")
    );
    let mut invalid = fixture.config.clone();
    invalid.host.clear();
    assert!(
        service
            .connect(invalid)
            .await
            .unwrap_err()
            .message
            .contains("host")
    );
    let mut unsupported_tls = fixture.config.clone();
    unsupported_tls.tls = TlsMode::Verify;
    assert!(service.connect(unsupported_tls).await.is_err());
    assert_eq!(
        service
            .execute("SELECT 42".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("42")]]
    );
    service.disconnect().await.unwrap();
    assert!(
        service
            .execute("SELECT 1".to_owned())
            .await
            .unwrap_err()
            .message
            .contains("Connect")
    );
    assert!(
        service
            .schema()
            .await
            .unwrap_err()
            .message
            .contains("Connect")
    );
}

#[tokio::test]
async fn imported_search_path_and_prefer_tls_work_on_plaintext_server() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA inventory; CREATE SCHEMA \"odd;schema\"; CREATE TABLE inventory.products (id integer)".to_owned()).await.unwrap();
    let mut config = fixture.config.clone();
    config.tls = TlsMode::Prefer;
    config.search_path = Some("\"odd;schema\", inventory, public".to_owned());
    service.connect(config).await.unwrap();
    assert_eq!(
        service.schema().await.unwrap().search_path,
        vec!["odd;schema", "inventory", "public"]
    );
    let result = service
        .execute("SELECT current_schema(); SELECT id FROM products".to_owned())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("odd;schema")]]);
    assert!(result.statements[1].rows.is_empty());
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn rejects_invalid_ca_files_without_replacing_working_connection() {
    let (fixture, service) = PostgresFixture::start().await;
    let directory = tempfile::tempdir().unwrap();
    let mut config = fixture.config.clone();
    config.tls = TlsMode::Prefer;
    config.ssl_root_cert = Some(
        directory
            .path()
            .join("missing.pem")
            .to_string_lossy()
            .into_owned(),
    );
    assert!(
        service
            .connect(config.clone())
            .await
            .unwrap_err()
            .message
            .contains("Cannot open")
    );
    config.ssl_root_cert = Some(directory.path().to_string_lossy().into_owned());
    assert!(
        service
            .connect(config.clone())
            .await
            .unwrap_err()
            .message
            .contains("regular file")
    );
    let invalid = directory.path().join("invalid.pem");
    std::fs::write(&invalid, "not a certificate").unwrap();
    config.ssl_root_cert = Some(invalid.to_string_lossy().into_owned());
    assert!(
        service
            .connect(config.clone())
            .await
            .unwrap_err()
            .message
            .contains("valid PEM or DER")
    );
    let oversized = directory.path().join("oversized.pem");
    std::fs::write(&oversized, vec![b'x'; 1_048_577]).unwrap();
    config.ssl_root_cert = Some(oversized.to_string_lossy().into_owned());
    assert!(
        service
            .connect(config)
            .await
            .unwrap_err()
            .message
            .contains("no larger than 1 MB")
    );
    assert_eq!(
        service
            .execute("SELECT 42".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("42")]]
    );
    service.disconnect().await.unwrap();
}

#[test]
fn connection_dto_preserves_existing_profiles_and_serializes_imported_settings() {
    let mut config: ConnectionConfig = serde_json::from_value(json!({
        "name": "Saved connection", "host": "localhost", "port": 5432, "database": "postgres",
        "user": "postgres", "password": "", "tls": "disable"
    }))
    .unwrap();
    assert!(config.search_path.is_none());
    assert!(config.ssl_root_cert.is_none());
    config.tls = TlsMode::VerifyCa;
    config.search_path = Some("inventory, public".to_owned());
    config.ssl_root_cert = Some("/test/root.pem".to_owned());
    let serialized = serde_json::to_value(config).unwrap();
    assert_eq!(serialized["tls"], "verifyca");
    assert_eq!(serialized["searchPath"], "inventory, public");
    assert_eq!(serialized["sslRootCert"], "/test/root.pem");
}

#[tokio::test]
async fn verify_ca_trusts_selected_certificate_while_verify_checks_hostname() {
    let (mut fixture, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    let certificate = fixture.enable_tls();
    let mut config = fixture.config.clone();
    config.tls = TlsMode::VerifyCa;
    config.ssl_root_cert = Some(certificate.to_string_lossy().into_owned());
    service.connect(config.clone()).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("t")]]
    );
    config.tls = TlsMode::Verify;
    assert!(service.connect(config.clone()).await.is_err());
    config.tls = TlsMode::VerifyCa;
    config.ssl_root_cert = None;
    assert!(service.connect(config.clone()).await.is_err());
    config.tls = TlsMode::Require;
    service.connect(config).await.unwrap();
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn imported_datagrip_profile_round_trips_into_a_working_postgres_connection() {
    let (fixture, setup) = PostgresFixture::start().await;
    setup.execute("CREATE SCHEMA imported_workspace; CREATE TABLE imported_workspace.products (id integer PRIMARY KEY, label text NOT NULL); INSERT INTO imported_workspace.products VALUES (1, 'Imported connection works')".to_owned()).await.unwrap();
    setup.disconnect().await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let source_path = directory.path().join("dataSources.xml");
    let password = "fixture-only-password-not-for-storage";
    let project = format!(
        "<project version=\"4\"><component name=\"DataSourceManagerImpl\"><data-source source=\"LOCAL\" name=\"Imported fixture\" uuid=\"owned-postgres\"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://{}:{}/{}?sslmode=prefer&amp;currentSchema=imported_workspace%2Cpublic&amp;password={password}</jdbc-url></data-source></component></project>",
        fixture.config.host, fixture.config.port, fixture.config.database,
    );
    let companion = format!(
        "<project version=\"4\"><component name=\"dataSourceStorageLocal\"><data-source uuid=\"owned-postgres\"><user-name>{}</user-name></data-source></component></project>",
        fixture.config.user,
    );
    std::fs::write(&source_path, project).unwrap();
    std::fs::write(directory.path().join("dataSources.local.xml"), companion).unwrap();
    let imported = import_file(&source_path).unwrap();
    assert_eq!(imported.sources.len(), 1);
    assert_eq!(imported.sources[0].config.user, fixture.config.user);
    assert_eq!(imported.sources[0].config.password, password);
    let profile_path = directory.path().join("profiles.json");
    let saved = save_profiles(&profile_path, imported.sources).unwrap();
    assert!(saved[0].config.password.is_empty());
    assert!(
        !std::fs::read_to_string(&profile_path)
            .unwrap()
            .contains(password)
    );
    let mut profiles = load_profiles(&profile_path).unwrap();
    assert_eq!(profiles.len(), 1);
    let profile = profiles.remove(0);
    assert_eq!(profile.id, "datagrip:owned-postgres");
    assert!(profile.requires_password);
    assert!(profile.config.password.is_empty());
    assert!(matches!(profile.config.tls, TlsMode::Prefer));
    assert_eq!(
        profile.config.search_path.as_deref(),
        Some("imported_workspace,public")
    );
    let service = DatabaseService::default();
    let connection = service.connect(profile.config).await.unwrap();
    assert_eq!(connection.name, "Imported fixture");
    assert_eq!(connection.user, fixture.config.user);
    let schema = service.schema().await.unwrap();
    assert_eq!(schema.search_path, vec!["imported_workspace", "public"]);
    let products = schema
        .tables
        .iter()
        .find(|table| table.schema == "imported_workspace" && table.name == "products")
        .unwrap();
    assert_eq!(
        products
            .columns
            .iter()
            .map(|column| column.name.as_str())
            .collect::<Vec<_>>(),
        vec!["id", "label"]
    );
    assert!(products.columns[0].primary_key);
    let result = service
        .execute("SELECT id, label FROM products ORDER BY id".to_owned())
        .await
        .unwrap();
    assert_eq!(
        result.statements[0].rows,
        vec![vec![json!("1"), json!("Imported connection works")]]
    );
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn project_windows_keep_connections_transactions_and_cancellation_independent() {
    let (fixture, _setup) = PostgresFixture::start().await;
    let windows = taube_lib::windows::ProjectWindows::default();
    windows.bind("main", "development").unwrap();
    windows.bind("project-1", "analytics").unwrap();
    let first = windows.database("main").unwrap();
    let second = windows.database("project-1").unwrap();
    first.connect(fixture.config.clone()).await.unwrap();
    second.connect(fixture.config.clone()).await.unwrap();
    first.execute("BEGIN; CREATE TEMP TABLE first_window (id integer); INSERT INTO first_window VALUES (42);".into()).await.unwrap();
    assert!(
        second
            .execute("SELECT * FROM first_window;".into())
            .await
            .is_err()
    );
    let querying = first.clone();
    let slow = tokio::spawn(async move { querying.execute("SELECT pg_sleep(30);".into()).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    let result = second.execute("SELECT 7;".into()).await.unwrap();
    assert_eq!(result.statements[0].rows[0][0], json!("7"));
    first.cancel().await.unwrap();
    assert_eq!(
        slow.await.unwrap().unwrap_err().code.as_deref(),
        Some("57014")
    );
    first.execute("ROLLBACK;".into()).await.unwrap();
    first.disconnect().await.unwrap();
    windows.remove_window("main");
    assert_eq!(
        second.execute("SELECT 8;".into()).await.unwrap().statements[0].rows[0][0],
        json!("8")
    );
    second.disconnect().await.unwrap();
}

#[tokio::test]
async fn restricted_activity_access_preserves_sql_and_transaction_guards() {
    let (fixture, admin) = PostgresFixture::start().await;
    admin
        .execute(
            "CREATE ROLE session_user_test LOGIN;
             REVOKE SELECT ON pg_catalog.pg_stat_activity FROM PUBLIC;
             CREATE TABLE visible_rows(id integer PRIMARY KEY);
             INSERT INTO visible_rows VALUES (1);
             GRANT SELECT, INSERT ON visible_rows TO session_user_test"
                .into(),
        )
        .await
        .unwrap();
    let service = DatabaseService::default();
    let mut config = fixture.config.clone();
    config.user = "session_user_test".into();
    let info = service.connect(config.clone()).await.unwrap();
    let initial = service.transaction_status().await.unwrap();
    assert_eq!(initial.state, "idle");
    assert!(!initial.connection_lost);
    service
        .set_search_path(Some("public".into()))
        .await
        .unwrap();
    let table = service
        .open_table("public".into(), "visible_rows".into())
        .await
        .unwrap();
    assert!(table.statements[0].page.is_some());
    assert_eq!(table.statements[0].rows, vec![vec![json!("1")]]);
    service
        .execute(
            "BEGIN; INSERT INTO visible_rows VALUES (2); SAVEPOINT taube_check_transaction".into(),
        )
        .await
        .unwrap();
    let active = service.transaction_status().await.unwrap();
    assert_eq!(active.state, "transaction");
    assert!(!active.connection_lost);
    assert!(service.connect(config).await.is_err());
    assert!(service.disconnect().await.is_err());
    service
        .execute("ROLLBACK TO taube_check_transaction".into())
        .await
        .unwrap();
    service.finish_transaction(true).await.unwrap();
    service.execute("BEGIN".into()).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT 1 / 0".into())
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("22012")
    );
    let failed = service.transaction_status().await.unwrap();
    assert_eq!(failed.state, "failed");
    assert!(!failed.connection_lost);
    assert!(service.finish_transaction(true).await.is_err());
    assert!(service.disconnect().await.is_err());
    assert!(
        !service
            .finish_transaction(false)
            .await
            .unwrap()
            .connection_lost
    );
    service.check_session(&info.session_id).unwrap();
    let rows = service
        .execute("SELECT id FROM visible_rows ORDER BY id".into())
        .await
        .unwrap();
    assert_eq!(
        rows.statements[0].rows,
        vec![vec![json!("1")], vec![json!("2")]]
    );
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn disabled_activity_tracking_keeps_read_only_transactions_live() {
    let (fixture, admin) = PostgresFixture::start().await;
    admin
        .execute("ALTER ROLE taube_test SET track_activities = off".into())
        .await
        .unwrap();
    let service = DatabaseService::default();
    let mut config = fixture.config.clone();
    config.read_only = true;
    let info = service.connect(config).await.unwrap();
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    service.execute("BEGIN".into()).await.unwrap();
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    assert!(service.disconnect().await.is_err());
    let result = service
        .execute("SHOW transaction_read_only".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("on")]]);
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    assert!(
        !service
            .finish_transaction(false)
            .await
            .unwrap()
            .connection_lost
    );
    let after = service.execute("SELECT 42".into()).await.unwrap();
    assert_eq!(after.statements[0].rows, vec![vec![json!("42")]]);
    service.check_session(&info.session_id).unwrap();
    service.disconnect().await.unwrap();
}

async fn stalled_connection(
    mut config: ConnectionConfig,
    stall_query: bool,
    setup: Option<&str>,
) -> (DatabaseService, tokio::task::JoinHandle<()>) {
    use tokio::io::copy_bidirectional;
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::oneshot;

    async fn relay(
        mut client: TcpStream,
        port: u16,
        pause: Option<(oneshot::Receiver<()>, oneshot::Sender<()>)>,
    ) {
        let mut backend = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        if let Some((pause, paused)) = pause {
            tokio::select! {
                _ = copy_bidirectional(&mut client, &mut backend) => {}
                _ = pause => {
                    paused.send(()).unwrap();
                    let _ = tokio::io::copy(&mut client, &mut backend).await;
                }
            }
        } else {
            let _ = copy_bidirectional(&mut client, &mut backend).await;
        }
    }

    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = config.port;
    config.port = proxy.local_addr().unwrap().port();
    let (pause, pause_rx) = oneshot::channel();
    let (paused, paused_rx) = oneshot::channel();
    let forwarding = tokio::spawn(async move {
        let signal = Some((pause_rx, paused));
        let (sql_pause, control_pause) = if stall_query {
            (signal, None)
        } else {
            (None, signal)
        };
        let (sql, _) = proxy.accept().await.unwrap();
        tokio::join!(relay(sql, port, sql_pause), async {
            let (control, _) = proxy.accept().await.unwrap();
            relay(control, port, control_pause).await;
        });
    });
    let service = DatabaseService::default();
    service.connect(config).await.unwrap();
    if let Some(setup) = setup {
        service.execute(setup.into()).await.unwrap();
    }
    pause.send(()).unwrap();
    paused_rx.await.unwrap();
    (service, forwarding)
}

#[tokio::test]
async fn stalled_control_connection_only_releases_proven_idle_sql_sessions() {
    let (fixture, admin) = PostgresFixture::start().await;
    admin
        .execute("CREATE TABLE protected_rows(id integer)".into())
        .await
        .unwrap();
    let check = async |active: bool| {
        let setup = active.then_some("BEGIN; INSERT INTO protected_rows VALUES (7)");
        let (service, forwarding) = stalled_connection(fixture.config.clone(), false, setup).await;
        let status = service.transaction_status().await.unwrap();
        assert_eq!(status.connection_lost, !active);
        if active {
            assert_eq!(status.state, "transaction");
            assert!(service.disconnect().await.is_err());
            assert!(
                service
                    .finish_transaction(false)
                    .await
                    .unwrap()
                    .connection_lost
            );
        } else {
            assert_eq!(status.state, "idle");
        }
        forwarding.abort();
        service.connect(fixture.config.clone()).await.unwrap();
        let result = service
            .execute("SELECT count(*) FROM protected_rows".into())
            .await
            .unwrap();
        assert_eq!(result.statements[0].rows, vec![vec![json!("0")]]);
        service.disconnect().await.unwrap();
    };
    tokio::time::timeout(Duration::from_secs(30), async {
        tokio::join!(check(false), check(true));
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn stalled_schema_change_releases_the_idle_session_without_sending_the_query() {
    let (fixture, _observer) = PostgresFixture::start().await;
    let (service, forwarding) = stalled_connection(fixture.config.clone(), true, None).await;
    let result = tokio::time::timeout(
        Duration::from_secs(22),
        service.set_search_path(Some("public".into())),
    )
    .await
    .unwrap()
    .unwrap_err();
    assert!(result.message.contains("timed out"));
    assert!(service.transaction_status().await.unwrap().connection_lost);
    forwarding.abort();
    service.connect(fixture.config.clone()).await.unwrap();
    service.execute("SELECT 1".into()).await.unwrap();
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn disconnect_after_cancel_is_scoped_to_the_stalled_query() {
    use futures_util::poll;

    let (fixture, observer) = PostgresFixture::start().await;
    observer
        .execute("CREATE TABLE pending_query(id integer PRIMARY KEY)".into())
        .await
        .unwrap();
    let (service, forwarding) = stalled_connection(
        fixture.config.clone(),
        true,
        Some("BEGIN; INSERT INTO pending_query VALUES (1)"),
    )
    .await;
    let id = "872439b9-e9cb-4ea6-9aa4-a1157c144a94";
    let query = service.execute_with_cancel_id("SELECT pg_sleep(30)".into(), Some(id.into()));
    tokio::pin!(query);
    assert!(poll!(query.as_mut()).is_pending());
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let observed = observer.execute(
                "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE state = 'active' AND query = 'SELECT pg_sleep(30)')".into()
            ).await.unwrap();
            if observed.statements[0].rows[0][0] == json!("t") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    assert!(!service.cancel_query(Some(id), true).await.unwrap());
    assert!(!service.cancel_query(Some("other"), false).await.unwrap());
    let cancel = service.cancel_query(Some(id), false);
    tokio::pin!(cancel);
    assert!(poll!(cancel.as_mut()).is_pending());
    assert!(!service.cancel_query(Some(id), true).await.unwrap());
    assert!(cancel.await.unwrap());
    assert!(poll!(query.as_mut()).is_pending());
    assert!(!observer.cancel_query(Some(id), true).await.unwrap());
    assert!(!service.cancel_query(None, true).await.unwrap());
    assert!(!service.cancel_query(Some("other"), true).await.unwrap());
    assert!(service.cancel_query(Some(id), true).await.unwrap());
    assert!(!service.cancel_query(Some(id), true).await.unwrap());
    assert!(service.transaction_status().await.is_err());
    assert!(
        tokio::time::timeout(Duration::from_secs(3), query)
            .await
            .unwrap()
            .is_err()
    );
    assert!(service.transaction_status().await.unwrap().connection_lost);
    assert!(
        service
            .session_transaction_status()
            .await
            .unwrap()
            .is_none()
    );
    assert!(service.transaction_status().await.unwrap().connection_lost);
    forwarding.abort();

    service.connect(fixture.config.clone()).await.unwrap();
    let next = service.open_table_with_cancel_id(
        "public".into(),
        "pending_query".into(),
        Some("next".into()),
    );
    tokio::pin!(next);
    assert!(poll!(next.as_mut()).is_pending());
    assert!(!service.cancel_query(Some(id), false).await.unwrap());
    assert!(!service.cancel_query(Some(id), true).await.unwrap());
    assert!(!service.cancel_query(Some("next"), true).await.unwrap());
    assert!(next.await.unwrap().statements[0].rows.is_empty());
    assert!(!service.cancel_query(Some("next"), true).await.unwrap());
    for invalid in [String::new(), "a".repeat(129), "wrong id".to_owned()] {
        assert!(
            service
                .execute_with_cancel_id("SELECT 1".into(), Some(invalid))
                .await
                .is_err()
        );
    }
    service.disconnect().await.unwrap();
}
