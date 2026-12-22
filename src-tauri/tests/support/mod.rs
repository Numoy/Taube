use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;
use taube_lib::database::{ConnectionConfig, DatabaseService, TlsMode};
use tempfile::TempDir;

pub fn postgres_bin() -> PathBuf {
    if let Some(directory) = std::env::var_os("TAUBE_POSTGRES_BIN") {
        return PathBuf::from(directory);
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    [
        "/opt/homebrew/opt/postgresql@17/bin",
        "/usr/local/opt/postgresql@17/bin",
    ]
    .into_iter()
    .map(PathBuf::from)
    .chain(std::env::split_paths(&path))
    .find(|dir| dir.join("initdb").is_file())
    .expect("install PostgreSQL 17 or set TAUBE_POSTGRES_BIN for the isolated fixtures")
}

pub struct PostgresFixture {
    _directory: TempDir,
    data: PathBuf,
    binaries: PathBuf,
    started: bool,
    pub config: ConnectionConfig,
}

impl PostgresFixture {
    pub async fn start() -> (Self, DatabaseService) {
        Self::start_with_bin(postgres_bin()).await
    }

    pub async fn start_with_bin(binaries: PathBuf) -> (Self, DatabaseService) {
        let directory = tempfile::Builder::new()
            .prefix("taube-rust-postgres-")
            .tempdir_in("/private/tmp")
            .expect("create isolated PostgreSQL directory");
        let data = directory.path().join("data");
        let listener = TcpListener::bind("127.0.0.1:0").expect("allocate isolated PostgreSQL port");
        let port = listener.local_addr().expect("read PostgreSQL port").port();
        drop(listener);
        let config = ConnectionConfig {
            mcp_access: false,
            read_only: false,
            environment: None,
            credential_sources: None,
            channel_binding: None,
            name: "Isolated Rust verification".to_owned(),
            host: "127.0.0.1".to_owned(),
            port,
            database: "postgres".to_owned(),
            user: "taube_test".to_owned(),
            password: String::new(),
            tls: TlsMode::Disable,
            search_path: None,
            ssl_root_cert: None,
            ssl_client_cert: None,
            ssl_client_key: None,
            ssh: None,
        };
        let mut fixture = Self {
            _directory: directory,
            data,
            binaries,
            started: false,
            config,
        };
        let initialized = Command::new(fixture.binaries.join("initdb"))
            .arg("-D")
            .arg(&fixture.data)
            .args([
                "-A",
                "trust",
                "-U",
                "taube_test",
                "-E",
                "UTF8",
                "--no-locale",
            ])
            .output()
            .expect("run initdb for isolated PostgreSQL");
        assert!(
            initialized.status.success(),
            "initdb failed: {}",
            String::from_utf8_lossy(&initialized.stderr)
        );
        let options = format!(
            "-h 127.0.0.1 -p {port} -k {} -F -c shared_buffers=16MB -c max_connections=20",
            fixture._directory.path().display()
        );
        let started = Command::new(fixture.binaries.join("pg_ctl"))
            .arg("-D")
            .arg(&fixture.data)
            .arg("-l")
            .arg(fixture._directory.path().join("postgres.log"))
            .args(["-o", &options, "-w", "start"])
            .output()
            .expect("start isolated PostgreSQL");
        fixture.started = true;
        assert!(
            started.status.success(),
            "pg_ctl failed: {}\n{}",
            String::from_utf8_lossy(&started.stderr),
            std::fs::read_to_string(fixture._directory.path().join("postgres.log"))
                .unwrap_or_default()
        );
        let service = DatabaseService::default();
        service
            .connect(fixture.config.clone())
            .await
            .expect("connect to isolated PostgreSQL");
        (fixture, service)
    }

    #[allow(dead_code)]
    pub fn socket_dir(&self) -> &std::path::Path {
        self._directory.path()
    }

    pub fn enable_tls(&mut self) -> PathBuf {
        let certificate = self.data.join("server.crt");
        let key = self.data.join("server.key");
        let ca = self.data.join("root.crt");
        let ca_key = self.data.join("root.key");
        let request = self.data.join("server.csr");
        let extensions = self.data.join("certificate.conf");
        std::fs::write(&extensions, "[req]\ndistinguished_name=dn\n[dn]\n[ca_ext]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n[server_ext]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:taube-fixture.invalid\n").unwrap();
        let generated = Command::new("/usr/bin/openssl")
            .args([
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-days",
                "1",
                "-subj",
                "/CN=TaubeFixtureCA",
                "-extensions",
                "ca_ext",
            ])
            .arg("-config")
            .arg(&extensions)
            .arg("-keyout")
            .arg(&ca_key)
            .arg("-out")
            .arg(&ca)
            .output()
            .expect("generate isolated TLS root certificate");
        assert!(
            generated.status.success(),
            "TLS root generation failed: {}",
            String::from_utf8_lossy(&generated.stderr)
        );
        let generated = Command::new("/usr/bin/openssl")
            .args([
                "req",
                "-new",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-subj",
                "/CN=taube-fixture.invalid",
            ])
            .arg("-config")
            .arg(&extensions)
            .arg("-keyout")
            .arg(&key)
            .arg("-out")
            .arg(&request)
            .output()
            .expect("generate isolated TLS server request");
        assert!(
            generated.status.success(),
            "TLS request generation failed: {}",
            String::from_utf8_lossy(&generated.stderr)
        );
        let generated = Command::new("/usr/bin/openssl")
            .args([
                "x509",
                "-req",
                "-CAcreateserial",
                "-days",
                "1",
                "-extensions",
                "server_ext",
            ])
            .arg("-in")
            .arg(&request)
            .arg("-CA")
            .arg(&ca)
            .arg("-CAkey")
            .arg(&ca_key)
            .arg("-extfile")
            .arg(&extensions)
            .arg("-out")
            .arg(&certificate)
            .output()
            .expect("sign isolated TLS server certificate");
        assert!(
            generated.status.success(),
            "TLS certificate signing failed: {}",
            String::from_utf8_lossy(&generated.stderr)
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&key, std::fs::Permissions::from_mode(0o600))
                .expect("restrict isolated PostgreSQL TLS key permissions");
        }
        let stopped = Command::new(self.binaries.join("pg_ctl"))
            .arg("-D")
            .arg(&self.data)
            .args(["-m", "fast", "-w", "stop"])
            .output()
            .expect("stop isolated PostgreSQL before TLS restart");
        assert!(stopped.status.success(), "TLS fixture restart stop failed");
        let options = format!(
            "-h 127.0.0.1 -p {} -k {} -F -c shared_buffers=16MB -c max_connections=20 -c ssl=on",
            self.config.port,
            self._directory.path().display()
        );
        let started = Command::new(self.binaries.join("pg_ctl"))
            .arg("-D")
            .arg(&self.data)
            .arg("-l")
            .arg(self._directory.path().join("postgres.log"))
            .args(["-o", &options, "-w", "start"])
            .output()
            .expect("restart isolated PostgreSQL with TLS");
        assert!(
            started.status.success(),
            "TLS fixture restart failed: {}; {}",
            String::from_utf8_lossy(&started.stderr),
            std::fs::read_to_string(self._directory.path().join("postgres.log"))
                .unwrap_or_default()
        );
        ca
    }
}

impl Drop for PostgresFixture {
    fn drop(&mut self) {
        if self.started {
            let _ = Command::new(self.binaries.join("pg_ctl"))
                .arg("-D")
                .arg(&self.data)
                .args(["-m", "immediate", "-w", "stop"])
                .output();
        }
    }
}
