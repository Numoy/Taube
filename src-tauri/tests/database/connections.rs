use super::support::PostgresFixture;
use fieldwork_lib::database::{ConnectionConfig, DatabaseService, TlsMode};
use fieldwork_lib::datagrip::{import_file, load_profiles, save_profiles};
use serde_json::json;
use std::time::Duration;

#[tokio::test]
async fn failed_project_mutations_preserve_the_connected_session_and_transaction() {
    use fieldwork_lib::windows::ProjectWindows;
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
        .execute("SELECT pg_backend_pid(), count(*) FROM pg_stat_activity WHERE application_name = 'BirdSQL'".into())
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
                "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'BirdSQL'".into(),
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
        .execute("SELECT count(*) FROM pg_stat_activity WHERE application_name = 'BirdSQL'".into())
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
                "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'BirdSQL'".into(),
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
    let windows = fieldwork_lib::windows::ProjectWindows::default();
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
