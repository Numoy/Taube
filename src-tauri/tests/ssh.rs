#[path = "support/ssh_fixture.rs"]
mod ssh_fixture;
mod support;

use fieldwork_lib::database::{DatabaseService, TlsMode};
use fieldwork_lib::ssh::SshAuth;
use serde_json::json;
use ssh_fixture::SshFixture;
use std::sync::atomic::Ordering;
use std::time::Duration;
use support::PostgresFixture;

#[tokio::test]
async fn ssh_private_key_connects_two_channels_and_cancels_postgres_queries() {
    let (postgres, service) = PostgresFixture::start().await;
    let ssh = SshFixture::start(postgres.config.port).await;
    let mut config = postgres.config.clone();
    config.ssh = Some(ssh.config.clone());
    assert_eq!(
        DatabaseService::test_connection(config.clone())
            .await
            .unwrap()
            .database,
        postgres.config.database
    );
    service.connect(config).await.unwrap();
    assert_eq!(ssh.sessions.load(Ordering::SeqCst), 1);
    assert_eq!(ssh.channels.load(Ordering::SeqCst), 2);
    service.execute("CREATE TABLE tunnel_test (id integer PRIMARY KEY); INSERT INTO tunnel_test VALUES (42)".to_owned()).await.unwrap();
    assert!(
        service
            .schema()
            .await
            .unwrap()
            .tables
            .iter()
            .any(|table| table.name == "tunnel_test")
    );
    let execute = service.execute("SELECT pg_sleep(20)".to_owned());
    let cancel = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(service.cancel().await.unwrap());
    };
    let (execute, ()) = tokio::join!(execute, cancel);
    assert_eq!(execute.unwrap_err().code.as_deref(), Some("57014"));
    assert_eq!(
        service
            .execute("SELECT id FROM tunnel_test".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("42")]]
    );
    service.disconnect().await.unwrap();
    ssh.wait_clean().await;
}

#[tokio::test]
async fn ssh_unknown_and_changed_keys_are_rejected_before_credentials() {
    let (postgres, service) = PostgresFixture::start().await;
    let ssh = SshFixture::start(postgres.config.port).await;
    let mut config = postgres.config.clone();
    let mut ssh_config = ssh.config.clone();
    ssh_config.host_key_fingerprint = None;
    config.ssh = Some(ssh_config.clone());
    let unknown = service.connect(config.clone()).await.unwrap_err();
    assert_eq!(unknown.code.as_deref(), Some("SSH_HOST_KEY_UNKNOWN"));
    assert_eq!(unknown.detail.as_deref(), Some(ssh.fingerprint.as_str()));
    assert_eq!(ssh.auth_attempts.load(Ordering::SeqCst), 0);
    ssh_config.host_key_fingerprint = Some("SHA256:incorrect".to_owned());
    config.ssh = Some(ssh_config);
    assert_eq!(
        service.connect(config).await.unwrap_err().code.as_deref(),
        Some("SSH_HOST_KEY_CHANGED")
    );
    assert_eq!(ssh.auth_attempts.load(Ordering::SeqCst), 0);
    assert_eq!(
        service
            .execute("SELECT 1".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("1")]]
    );
    service.disconnect().await.unwrap();
    ssh.wait_clean().await;
}

#[tokio::test]
async fn ssh_password_and_encrypted_keys_authenticate_and_fail_safely() {
    let (postgres, service) = PostgresFixture::start().await;
    let ssh = SshFixture::start(postgres.config.port).await;
    let mut config = postgres.config.clone();
    let mut ssh_config = ssh.config.clone();
    ssh_config.auth = SshAuth::Password;
    ssh_config.password = "fixture-password".to_owned();
    config.ssh = Some(ssh_config.clone());
    service.connect(config.clone()).await.unwrap();
    ssh_config.password = "incorrect".to_owned();
    config.ssh = Some(ssh_config);
    assert_eq!(
        service
            .connect(config.clone())
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("SSH_AUTH_FAILED")
    );
    assert!(service.execute("SELECT 1".to_owned()).await.is_ok());
    let wrong = russh::keys::PrivateKey::random(
        &mut russh::keys::key::safe_rng(),
        russh::keys::Algorithm::Ed25519,
    )
    .unwrap();
    let wrong_directory = tempfile::tempdir().unwrap();
    let wrong_path = wrong_directory.path().join("wrong_key");
    std::fs::write(
        &wrong_path,
        wrong
            .to_openssh(russh::keys::ssh_key::LineEnding::LF)
            .unwrap()
            .as_bytes(),
    )
    .unwrap();
    let mut wrong_key = ssh.config.clone();
    wrong_key.private_key = Some(wrong_path.to_string_lossy().into_owned());
    config.ssh = Some(wrong_key);
    assert_eq!(
        service
            .connect(config.clone())
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("SSH_AUTH_FAILED")
    );
    let mut encrypted = ssh.config.clone();
    encrypted.private_key = Some(
        ssh.encrypted_key("fixture-passphrase")
            .to_string_lossy()
            .into_owned(),
    );
    encrypted.passphrase = "fixture-passphrase".to_owned();
    config.ssh = Some(encrypted.clone());
    service.connect(config.clone()).await.unwrap();
    ssh.write_known_hosts(&format!(
        "[127.0.0.?]:{} {}\n",
        ssh.config.port, ssh.public_key
    ));
    service.connect(config.clone()).await.unwrap();
    ssh.write_known_hosts(&format!(
        "[127.0.0.1]:{} {}\n",
        ssh.config.port, ssh.public_key
    ));
    encrypted.passphrase = "incorrect".to_owned();
    config.ssh = Some(encrypted);
    assert!(
        service
            .connect(config)
            .await
            .unwrap_err()
            .message
            .contains("unlock")
    );
    service.disconnect().await.unwrap();
    ssh.wait_clean().await;
}

struct AgentProcess(std::process::Child);

impl Drop for AgentProcess {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[tokio::test]
async fn isolated_ssh_agent_authenticates_without_changing_the_parent_environment() {
    let (postgres, setup) = PostgresFixture::start().await;
    setup.disconnect().await.unwrap();
    let ssh = SshFixture::start(postgres.config.port).await;
    let directory = tempfile::Builder::new()
        .prefix("fieldwork-agent-")
        .tempdir_in("/private/tmp")
        .unwrap();
    let socket = directory.path().join("agent.sock");
    let _agent = AgentProcess(
        std::process::Command::new("/usr/bin/ssh-agent")
            .args(["-D", "-a"])
            .arg(&socket)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap(),
    );
    tokio::time::timeout(Duration::from_secs(2), async {
        while !socket.exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let decoy_key = directory.path().join("decoy");
    let generated = tokio::process::Command::new("/usr/bin/ssh-keygen")
        .args(["-t", "ed25519", "-N", "", "-f"])
        .arg(&decoy_key)
        .output()
        .await
        .unwrap();
    assert!(generated.status.success());
    let added_decoy = tokio::process::Command::new("/usr/bin/ssh-add")
        .arg(&decoy_key)
        .env("SSH_AUTH_SOCK", &socket)
        .output()
        .await
        .unwrap();
    assert!(added_decoy.status.success());
    let added = tokio::process::Command::new("/usr/bin/ssh-add")
        .arg(&ssh.private_key)
        .env("SSH_AUTH_SOCK", &socket)
        .output()
        .await
        .unwrap();
    assert!(
        added.status.success(),
        "Cannot populate isolated SSH agent: {}",
        String::from_utf8_lossy(&added.stderr)
    );
    let mut config = postgres.config.clone();
    let mut ssh_config = ssh.config.clone();
    ssh_config.auth = SshAuth::Agent;
    config.ssh = Some(ssh_config);
    let config_path = directory.path().join("connection.json");
    std::fs::write(&config_path, serde_json::to_vec(&config).unwrap()).unwrap();
    let worker = tokio::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "agent_worker", "--nocapture"])
        .env("SSH_AUTH_SOCK", &socket)
        .env("FIELDWORK_AGENT_TEST_CONFIG", &config_path)
        .output()
        .await
        .unwrap();
    assert!(
        worker.status.success(),
        "Isolated SSH agent worker failed: {} {}",
        String::from_utf8_lossy(&worker.stdout),
        String::from_utf8_lossy(&worker.stderr)
    );
    assert!(ssh.auth_attempts.load(Ordering::SeqCst) > 0);
    ssh.wait_clean().await;
    let mut explicit = postgres.config.clone();
    let mut ssh_config = ssh.config.clone();
    ssh_config.auth = SshAuth::Agent;
    ssh_config.agent_socket_path = Some(socket.to_string_lossy().into_owned());
    explicit.ssh = Some(ssh_config.clone());
    let service = DatabaseService::default();
    service.connect(explicit.clone()).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT 84".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("84")]]
    );
    ssh_config.agent_socket_path = Some(
        directory
            .path()
            .join("missing.sock")
            .to_string_lossy()
            .into_owned(),
    );
    explicit.ssh = Some(ssh_config.clone());
    assert!(
        service
            .connect(explicit.clone())
            .await
            .unwrap_err()
            .message
            .contains("selected SSH agent socket")
    );
    ssh_config.agent_socket_path = Some(directory.path().to_string_lossy().into_owned());
    explicit.ssh = Some(ssh_config);
    assert!(
        service
            .connect(explicit)
            .await
            .unwrap_err()
            .message
            .contains("Unix socket")
    );
    assert!(service.execute("SELECT 1".to_owned()).await.is_ok());
    service.disconnect().await.unwrap();
    ssh.wait_clean().await;
}

#[tokio::test]
async fn agent_worker() {
    let Some(path) = std::env::var_os("FIELDWORK_AGENT_TEST_CONFIG") else {
        return;
    };
    let config = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let service = DatabaseService::default();
    service.connect(config).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT 83".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("83")]]
    );
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn ssh_handshake_timeout_closes_socket_and_preserves_working_database() {
    use tokio::io::AsyncReadExt;
    let (postgres, service) = PostgresFixture::start().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let socket_closed = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut received = Vec::new();
        stream.read_to_end(&mut received).await.unwrap();
    });
    let mut config = postgres.config.clone();
    config.ssh = Some(fieldwork_lib::ssh::SshConfig {
        enabled: true,
        host: "127.0.0.1".to_owned(),
        port,
        user: "fixture_user".to_owned(),
        auth: SshAuth::Password,
        private_key: None,
        password: String::new(),
        passphrase: String::new(),
        known_hosts_path: None,
        host_key_fingerprint: None,
        agent_socket_path: None,
    });
    assert!(
        service
            .connect(config)
            .await
            .unwrap_err()
            .message
            .contains("timed out")
    );
    tokio::time::timeout(Duration::from_secs(2), socket_closed)
        .await
        .unwrap()
        .unwrap();
    assert!(service.execute("SELECT 1".to_owned()).await.is_ok());
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn known_hosts_whitespace_hashes_and_revocation_are_enforced() {
    let (postgres, service) = PostgresFixture::start().await;
    let ssh = SshFixture::start(postgres.config.port).await;
    let mut config = postgres.config.clone();
    let mut ssh_config = ssh.config.clone();
    ssh_config.host_key_fingerprint = None;
    ssh.write_known_hosts(&format!(
        "[127.0.0.1]:{}\t   {}\n",
        ssh.config.port, ssh.public_key
    ));
    config.ssh = Some(ssh_config.clone());
    service.connect(config.clone()).await.unwrap();
    let status = std::process::Command::new("/usr/bin/ssh-keygen")
        .args(["-H", "-f"])
        .arg(ssh.config.known_hosts_path.as_ref().unwrap())
        .output()
        .unwrap();
    assert!(status.status.success());
    service.connect(config.clone()).await.unwrap();
    ssh.write_known_hosts(&format!(
        "@revoked [127.0.0.1]:{} {}\n",
        ssh.config.port, ssh.public_key
    ));
    ssh_config.host_key_fingerprint = Some(ssh.fingerprint.clone());
    config.ssh = Some(ssh_config.clone());
    assert_eq!(
        service
            .connect(config.clone())
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("SSH_HOST_KEY_CHANGED")
    );
    ssh.write_known_hosts(&format!(
        "@cert-authority [127.0.0.1]:{} {}\n",
        ssh.config.port, ssh.public_key
    ));
    ssh_config.host_key_fingerprint = None;
    config.ssh = Some(ssh_config);
    assert_eq!(
        service.connect(config).await.unwrap_err().code.as_deref(),
        Some("SSH_HOST_KEY_UNKNOWN")
    );
    service.disconnect().await.unwrap();
    ssh.wait_clean().await;
}

#[tokio::test]
async fn postgres_tls_verifies_original_database_hostname_through_ssh() {
    let (mut postgres, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    let ca = postgres.enable_tls();
    let ssh = SshFixture::start(postgres.config.port).await;
    let mut config = postgres.config.clone();
    config.host = "fieldwork-fixture.invalid".to_owned();
    config.tls = TlsMode::Verify;
    config.ssl_root_cert = Some(ca.to_string_lossy().into_owned());
    config.ssh = Some(ssh.config.clone());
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
    config.host = "127.0.0.1".to_owned();
    assert!(service.connect(config).await.is_err());
    assert!(service.execute("SELECT 1".to_owned()).await.is_ok());
    service.disconnect().await.unwrap();
    ssh.wait_clean().await;
}

#[tokio::test]
async fn ssh_tls_export_preserves_host_verification_and_cleans_up_its_channels() {
    use fieldwork_lib::ddl_export::{DdlExportOptions, DdlScope, export};
    let export_options = || DdlExportOptions {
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
    let (mut fixture, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    let ca = fixture.enable_tls();
    service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute("CREATE TABLE public.tunneled(id integer)".into())
        .await
        .unwrap();
    let ssh = ssh_fixture::SshFixture::start(fixture.config.port).await;
    let mut config = fixture.config.clone();
    config.ssh = Some(ssh.config.clone());
    config.tls = TlsMode::VerifyCa;
    config.ssl_root_cert = Some(ca.to_string_lossy().into_owned());
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("tunnel.sql");
    export(config.clone(), export_options(), &path)
        .await
        .unwrap();
    assert!(
        std::fs::read_to_string(&path)
            .unwrap()
            .contains("CREATE TABLE public.tunneled")
    );
    ssh.wait_clean().await;
    use fieldwork_lib::pg_tools::{
        BackupContent, BackupFormat, BackupOptions, RestoreOptions, backup, inspect_backup, restore,
    };
    let archive = directory.path().join("tunnel.dump");
    config.host = "fieldwork-fixture.invalid".into();
    config.tls = TlsMode::Verify;
    let (_sender, cancelled) = tokio::sync::watch::channel(false);
    backup(
        config.clone(),
        BackupOptions {
            export: export_options(),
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
    ssh.wait_clean().await;
    service
        .execute("DROP TABLE public.tunneled".into())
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
                export_options()
                    .pg_dump_path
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
        service
            .execute("SELECT * FROM public.tunneled".into())
            .await
            .is_ok()
    );
    ssh.wait_clean().await;
    config.ssh.as_mut().unwrap().host_key_fingerprint = Some("SHA256:incorrect".into());
    let error = export(config, export_options(), &path).await.err().unwrap();
    assert_eq!(error.code.as_deref(), Some("SSH_HOST_KEY_CHANGED"));
    ssh.wait_clean().await;
}
