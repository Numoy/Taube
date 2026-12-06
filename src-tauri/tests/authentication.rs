mod support;

use fieldwork_lib::database::{ChannelBindingMode, DatabaseService, TlsMode};
use serde_json::json;
use std::path::PathBuf;
use support::PostgresFixture;

const EXACT_PASSWORD: &str = " \tBirdSQL café 日本語 🔒 ' \\ $&=;% \t ";

fn sql_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

async fn require_password_authentication(owner: &DatabaseService, method: &str, user: &str) {
    let directory = owner.execute("SHOW data_directory".into()).await.unwrap();
    let directory = PathBuf::from(directory.statements[0].rows[0][0].as_str().unwrap());
    assert!(
        directory
            .to_string_lossy()
            .contains("fieldwork-rust-postgres-")
    );
    let hba = directory.join("pg_hba.conf");
    let existing = std::fs::read_to_string(&hba).unwrap();
    std::fs::write(
        &hba,
        format!("host all {user} 127.0.0.1/32 {method}\n{existing}"),
    )
    .unwrap();
    owner
        .execute(format!(
            "SET password_encryption = {}; CREATE ROLE {user} LOGIN PASSWORD {}",
            sql_literal(method),
            sql_literal(EXACT_PASSWORD)
        ))
        .await
        .unwrap();
    owner
        .execute("SELECT pg_reload_conf()".into())
        .await
        .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
}

#[tokio::test]
async fn scram_authentication_preserves_exact_utf8_whitespace_and_punctuation() {
    let (fixture, owner) = PostgresFixture::start().await;
    require_password_authentication(&owner, "scram-sha-256", "credential_scram").await;
    let mut config = fixture.config.clone();
    config.user = "credential_scram".into();
    config.password = EXACT_PASSWORD.into();
    let service = DatabaseService::default();
    let info = service.connect(config.clone()).await.unwrap();
    assert_eq!(info.user, "credential_scram");
    assert_eq!(
        service
            .execute(
                "SELECT current_user, count(*) FROM pg_stat_activity WHERE usename = current_user"
                    .into()
            )
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("credential_scram"), json!("2")]]
    );
    assert_eq!(
        DatabaseService::test_connection(config.clone())
            .await
            .unwrap()
            .user,
        "credential_scram"
    );
    let mut unnamed = config.clone();
    unnamed.name = String::new();
    assert_eq!(
        DatabaseService::test_connection(unnamed)
            .await
            .unwrap()
            .name,
        config.database
    );
    for wrong in [
        String::new(),
        EXACT_PASSWORD.trim().into(),
        "wrong fixture password".into(),
    ] {
        let mut incorrect = config.clone();
        incorrect.password = wrong;
        let error = DatabaseService::test_connection(incorrect)
            .await
            .unwrap_err();
        assert_eq!(error.code.as_deref(), Some("28P01"));
        assert!(!error.message.contains(EXACT_PASSWORD));
        assert!(
            error
                .detail
                .as_deref()
                .unwrap()
                .contains("Test Connection / SQL session")
        );
        assert!(!error.detail.as_deref().unwrap().contains(EXACT_PASSWORD));
    }
    assert_eq!(
        service
            .execute("SELECT 42".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("42")]]
    );
}

#[tokio::test]
async fn md5_authentication_preserves_exact_utf8_whitespace_and_punctuation() {
    let (fixture, owner) = PostgresFixture::start().await;
    require_password_authentication(&owner, "md5", "credential_md5").await;
    let verifier = owner
        .execute(
            "SELECT left(rolpassword, 3) FROM pg_authid WHERE rolname = 'credential_md5'".into(),
        )
        .await
        .unwrap();
    assert_eq!(verifier.statements[0].rows, vec![vec![json!("md5")]]);
    let mut config = fixture.config.clone();
    config.user = "credential_md5".into();
    config.password = EXACT_PASSWORD.into();
    let service = DatabaseService::default();
    assert_eq!(
        service.connect(config.clone()).await.unwrap().user,
        "credential_md5"
    );
    assert_eq!(
        service
            .execute("SELECT current_user".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("credential_md5")]]
    );
    let mut incorrect = config;
    incorrect.password = EXACT_PASSWORD.trim().into();
    assert_eq!(
        DatabaseService::test_connection(incorrect)
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("28P01")
    );
}

#[tokio::test]
async fn scram_authentication_over_tls_preserves_exact_password_on_both_sessions() {
    let (mut fixture, owner) = PostgresFixture::start().await;
    owner.disconnect().await.unwrap();
    fixture.enable_tls();
    let mut owner_config = fixture.config.clone();
    owner_config.tls = TlsMode::Require;
    owner.connect(owner_config.clone()).await.unwrap();
    require_password_authentication(&owner, "scram-sha-256", "credential_tls").await;
    let mut config = owner_config;
    config.user = "credential_tls".into();
    config.password = EXACT_PASSWORD.into();
    config.channel_binding = Some(ChannelBindingMode::Require);
    let service = DatabaseService::default();
    assert_eq!(
        service.connect(config.clone()).await.unwrap().user,
        "credential_tls"
    );
    assert_eq!(service.execute("SELECT count(*) FROM pg_stat_ssl WHERE ssl AND pid IN (SELECT pid FROM pg_stat_activity WHERE usename = current_user)".into()).await.unwrap().statements[0].rows, vec![vec![json!("2")]]);
    assert_eq!(
        DatabaseService::test_connection(config.clone())
            .await
            .unwrap()
            .user,
        "credential_tls"
    );
    config.tls = TlsMode::Disable;
    let error = DatabaseService::test_connection(config).await.unwrap_err();
    assert!(
        error
            .detail
            .as_deref()
            .unwrap_or("")
            .contains("channel binding"),
        "{error:?}"
    );
    assert!(!error.message.contains(EXACT_PASSWORD));
}

#[tokio::test]
async fn incompatible_hosted_endpoints_fail_before_resolving_credentials_or_connecting() {
    for (host, port, guidance) in [
        ("db.owned.supabase.co", 6543, "Session pooler"),
        (
            "aws-0-eu-central-1.pooler.supabase.com",
            6543,
            "Session pooler",
        ),
        (
            "ep-owned-pooler.eu-central-1.aws.neon.tech",
            5432,
            "Connection pooling off",
        ),
        ("postgres.railway.internal", 5432, "DATABASE_PUBLIC_URL"),
    ] {
        let config = serde_json::from_value(json!({
            "name": "Synthetic hosted endpoint", "host": host, "port": port,
            "database": "postgres", "user": "owned", "password": "", "tls": "verify",
            "credentialSources": { "databasePassword": { "provider": "environment", "variable": "BIRDSQL_MISSING_CONNECTOR_FIXTURE_SECRET" } }
        })).unwrap();
        let error = DatabaseService::test_connection(config).await.unwrap_err();
        assert!(error.message.contains(guidance), "{}", error.message);
    }
}

#[tokio::test]
async fn connection_errors_distinguish_query_and_control_sessions_without_credentials() {
    let (fixture, owner) = PostgresFixture::start().await;
    require_password_authentication(&owner, "scram-sha-256", "credential_stage").await;
    owner
        .execute("ALTER ROLE credential_stage CONNECTION LIMIT 1".into())
        .await
        .unwrap();
    let mut config = fixture.config.clone();
    config.user = "credential_stage".into();
    config.password = EXACT_PASSWORD.into();
    let service = DatabaseService::default();
    let error = service.connect(config.clone()).await.unwrap_err();
    assert_eq!(error.code.as_deref(), Some("53300"));
    assert!(error.message.contains("too many connections"));
    assert!(
        error
            .detail
            .as_deref()
            .unwrap()
            .contains("Connect / Control session")
    );
    assert!(!error.detail.as_deref().unwrap().contains(EXACT_PASSWORD));
    assert!(
        !error
            .detail
            .as_deref()
            .unwrap()
            .contains("credential_stage")
    );
    owner
        .execute("ALTER ROLE credential_stage CONNECTION LIMIT -1".into())
        .await
        .unwrap();
    assert_eq!(
        service.connect(config.clone()).await.unwrap().user,
        "credential_stage"
    );
    let mut wrong = config;
    wrong.password = "wrong fixture password".into();
    let error = service.connect(wrong).await.unwrap_err();
    assert_eq!(error.code.as_deref(), Some("28P01"));
    assert!(
        error
            .detail
            .as_deref()
            .unwrap()
            .contains("Connect / SQL session")
    );
    assert_eq!(
        service
            .execute("SELECT current_user".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("credential_stage")]]
    );
}

#[tokio::test]
async fn source_introspection_authentication_failures_preserve_the_active_session() {
    let (fixture, owner) = PostgresFixture::start().await;
    require_password_authentication(&owner, "scram-sha-256", "introspection_credentials").await;
    owner
        .execute("BEGIN; CREATE TEMP TABLE introspection_auth_isolation (id integer); INSERT INTO introspection_auth_isolation VALUES (42)".into())
        .await
        .unwrap();
    let mut config = fixture.config.clone();
    config.user = "introspection_credentials".into();
    config.password = "wrong fixture password".into();
    let error = DatabaseService::introspect_source(config.clone())
        .await
        .unwrap_err();
    assert_eq!(error.code.as_deref(), Some("28P01"));
    assert!(
        error
            .detail
            .as_deref()
            .unwrap()
            .contains("Introspect / SQL session")
    );
    assert!(!error.message.contains(&config.password));
    config.password = EXACT_PASSWORD.into();
    let schema = DatabaseService::introspect_source(config.clone())
        .await
        .unwrap();
    assert!(schema.schemas.contains(&"public".into()));
    let administrator = DatabaseService::default();
    administrator.connect(fixture.config.clone()).await.unwrap();
    administrator
        .execute("REVOKE SELECT ON pg_catalog.pg_namespace FROM PUBLIC".into())
        .await
        .unwrap();
    administrator.disconnect().await.unwrap();
    let metadata_error = DatabaseService::introspect_source(config)
        .await
        .unwrap_err();
    assert_eq!(metadata_error.code.as_deref(), Some("42501"));
    assert_eq!(
        owner.transaction_status().await.unwrap().state,
        "transaction"
    );
    let result = owner
        .execute("SELECT id FROM introspection_auth_isolation".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("42")]]);
    for _ in 0..50 {
        owner
            .execute("SELECT pg_stat_clear_snapshot()".into())
            .await
            .unwrap();
        let sessions = owner
            .execute(
                "SELECT count(*) FROM pg_stat_activity WHERE usename = 'introspection_credentials'"
                    .into(),
            )
            .await
            .unwrap();
        if sessions.statements[0].rows == vec![vec![json!("0")]] {
            owner.execute("ROLLBACK".into()).await.unwrap();
            owner.disconnect().await.unwrap();
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("Authenticated source introspection leaked PostgreSQL sessions");
}

#[tokio::test]
async fn credential_sources_resolve_natively_for_both_sessions_and_never_fall_back() {
    use fieldwork_lib::secret_sources::{CredentialSources, SecretSource};
    let (fixture, owner) = PostgresFixture::start().await;
    require_password_authentication(&owner, "scram-sha-256", "credential_provider").await;
    let expected = std::env::var("PATH").unwrap();
    owner
        .execute(format!(
            "ALTER ROLE credential_provider PASSWORD {}",
            sql_literal(&expected)
        ))
        .await
        .unwrap();
    let mut config = fixture.config.clone();
    config.user = "credential_provider".into();
    config.password = "deliberately incorrect manual fallback".into();
    config.credential_sources = Some(CredentialSources {
        database_password: Some(SecretSource::Environment {
            variable: "PATH".into(),
        }),
        ..Default::default()
    });
    let tested = DatabaseService::test_connection(config.clone())
        .await
        .unwrap();
    assert_eq!(tested.user, "credential_provider");
    let client = DatabaseService::default();
    client.connect(config.clone()).await.unwrap();
    assert_eq!(
        client
            .execute("SELECT current_user".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("credential_provider")]]
    );
    client.disconnect().await.unwrap();
    config.password = expected;
    config
        .credential_sources
        .as_mut()
        .unwrap()
        .database_password = Some(SecretSource::Environment {
        variable: format!("BIRDSQL_OWNED_MISSING_PASSWORD_{}", std::process::id()),
    });
    let error = DatabaseService::test_connection(config).await.unwrap_err();
    assert_eq!(error.code.as_deref(), Some("CREDENTIAL_PROVIDER"));
    owner.disconnect().await.unwrap();
}

#[tokio::test]
async fn ddl_export_uses_exact_scram_password_and_preserves_destination_on_authentication_failure()
{
    use fieldwork_lib::ddl_export::{DdlExportOptions, DdlScope, export};
    let (fixture, owner) = PostgresFixture::start().await;
    require_password_authentication(&owner, "scram-sha-256", "credential_export").await;
    owner.execute("CREATE TABLE public.export_auth(id integer); GRANT SELECT ON public.export_auth TO credential_export".into()).await.unwrap();
    let mut config = fixture.config.clone();
    config.user = "credential_export".into();
    config.password = EXACT_PASSWORD.into();
    let options = DdlExportOptions {
        scope: DdlScope::Database,
        include_owner: false,
        include_privileges: false,
        pg_dump_path: Some(
            support::postgres_bin()
                .join("pg_dump")
                .display()
                .to_string(),
        ),
    };
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("auth.sql");
    export(config.clone(), options.clone(), &path)
        .await
        .unwrap();
    let ddl = std::fs::read_to_string(&path).unwrap();
    assert!(ddl.contains("CREATE TABLE public.export_auth"));
    assert!(!ddl.contains(EXACT_PASSWORD));
    use fieldwork_lib::pg_tools::{
        BackupContent, BackupFormat, BackupOptions, RestoreOptions, backup, inspect_backup, restore,
    };
    let archive = directory.path().join("auth.dump");
    let (_sender, cancelled) = tokio::sync::watch::channel(false);
    backup(
        config.clone(),
        BackupOptions {
            export: options.clone(),
            content: BackupContent::All,
            format: BackupFormat::Custom,
            jobs: None,
            globals: false,
        },
        &archive,
        cancelled.clone(),
    )
    .await
    .unwrap();
    owner
        .execute(
            "DROP TABLE public.export_auth; GRANT CREATE ON SCHEMA public TO credential_export"
                .into(),
        )
        .await
        .unwrap();
    restore(
        config.clone(),
        RestoreOptions {
            file: inspect_backup(archive).await.unwrap(),
            content: BackupContent::All,
            clean: false,
            include_owner: false,
            include_privileges: false,
            tool_path: Some(
                options
                    .pg_dump_path
                    .clone()
                    .unwrap()
                    .replace("pg_dump", "pg_restore"),
            ),
            jobs: None,
            selected: None,
        },
        cancelled,
    )
    .await
    .unwrap();
    assert!(
        owner
            .execute("SELECT * FROM public.export_auth".into())
            .await
            .is_ok()
    );
    config.password = "wrong private export password".into();
    let error = export(config.clone(), options, &path).await.err().unwrap();
    assert!(error.message.contains("password authentication failed"));
    assert!(!error.message.contains(&config.password));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), ddl);
}
