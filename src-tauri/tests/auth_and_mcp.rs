#[allow(dead_code)]
mod support;

use support::PostgresFixture;
use taube_lib::database::{ConnectionConfig, DatabaseService, TlsMode};
use taube_lib::secret_sources::{CredentialSources, SecretSource, resolve};

#[tokio::test]
async fn connects_over_unix_domain_socket_directly_to_postgres() {
    let (fixture, _db) = PostgresFixture::start().await;
    let mut socket_config = fixture.config.clone();
    socket_config.host = fixture.socket_dir().to_string_lossy().into_owned();
    socket_config.tls = TlsMode::Prefer;

    let info = DatabaseService::test_connection(socket_config.clone())
        .await
        .unwrap();
    assert_eq!(info.database, "postgres");

    let socket_db = DatabaseService::default();
    socket_db.connect(socket_config).await.unwrap();
    let result = socket_db
        .execute("SELECT 42 AS answer".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows[0][0].as_str(), Some("42"));
}

#[tokio::test]
async fn custom_command_credential_source_resolves_secret_and_rejects_relative_paths() {
    let base = ConnectionConfig {
        read_only: false,
        mcp_access: false,
        environment: None,
        name: "Cmd".into(),
        host: "127.0.0.1".into(),
        port: 5432,
        database: "postgres".into(),
        user: "postgres".into(),
        password: String::new(),
        tls: TlsMode::Disable,
        channel_binding: None,
        search_path: None,
        ssl_root_cert: None,
        ssl_client_cert: None,
        ssl_client_key: None,
        ssh: None,
        credential_sources: Some(CredentialSources {
            database_password: Some(SecretSource::Command {
                program: "/bin/echo".into(),
                args: vec!["ephemeral-iam-token-123".into()],
            }),
            ssh_password: None,
            ssh_passphrase: None,
        }),
    };
    let resolved = resolve(base.clone()).await.unwrap();
    assert_eq!(resolved.password, "ephemeral-iam-token-123");

    let mut invalid = base;
    invalid.credential_sources = Some(CredentialSources {
        database_password: Some(SecretSource::Command {
            program: "echo".into(),
            args: vec!["bad".into()],
        }),
        ssh_password: None,
        ssh_passphrase: None,
    });
    assert!(resolve(invalid).await.is_err());
}

#[tokio::test]
async fn mtls_requires_matching_client_cert_and_key_and_loads_valid_pkcs8_pair() {
    let dir = tempfile::tempdir().unwrap();
    let cert_path = dir.path().join("client.crt");
    let key_path = dir.path().join("client.key");
    let output = std::process::Command::new("/usr/bin/openssl")
        .args([
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-subj",
            "/CN=taube-client",
            "-days",
            "1",
            "-keyout",
        ])
        .arg(&key_path)
        .arg("-out")
        .arg(&cert_path)
        .output()
        .unwrap();
    assert!(output.status.success());

    let (mut fixture, _db) = PostgresFixture::start().await;
    let ca_path = fixture.enable_tls();

    let mut partial = fixture.config.clone();
    partial.tls = TlsMode::VerifyCa;
    partial.ssl_root_cert = Some(ca_path.to_string_lossy().into_owned());
    partial.ssl_client_cert = Some(cert_path.to_string_lossy().into_owned());
    partial.ssl_client_key = None;
    let err = DatabaseService::test_connection(partial).await.unwrap_err();
    assert!(err.message.contains("matching client private key"));

    let mut full = fixture.config.clone();
    full.tls = TlsMode::VerifyCa;
    full.ssl_root_cert = Some(ca_path.to_string_lossy().into_owned());
    full.ssl_client_cert = Some(cert_path.to_string_lossy().into_owned());
    full.ssl_client_key = Some(key_path.to_string_lossy().into_owned());
    let info = DatabaseService::test_connection(full).await.unwrap();
    assert_eq!(info.database, "postgres");
}
