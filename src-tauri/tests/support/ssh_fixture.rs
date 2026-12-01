use fieldwork_lib::ssh::{SshAuth, SshConfig};
use russh::keys::{Algorithm, HashAlg, PrivateKey, PublicKey, ssh_key::LineEnding};
use russh::server::{ChannelOpenHandle, Msg, Server as _, Session};
use russh::{Channel, server};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tempfile::TempDir;
use tokio::net::{TcpListener, TcpStream};

struct CountGuard(Arc<AtomicUsize>);

impl Drop for CountGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

struct Forwarder {
    allowed_key: PublicKey,
    database_port: u16,
    sessions: Arc<AtomicUsize>,
    channels: Arc<AtomicUsize>,
    auth_attempts: Arc<AtomicUsize>,
    session_guard: Option<CountGuard>,
}

impl server::Server for Forwarder {
    type Handler = Self;
    fn new_client(&mut self, _: Option<std::net::SocketAddr>) -> Self {
        self.sessions.fetch_add(1, Ordering::SeqCst);
        Self {
            allowed_key: self.allowed_key.clone(),
            database_port: self.database_port,
            sessions: self.sessions.clone(),
            channels: self.channels.clone(),
            auth_attempts: self.auth_attempts.clone(),
            session_guard: Some(CountGuard(self.sessions.clone())),
        }
    }
}

impl server::Handler for Forwarder {
    type Error = russh::Error;

    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> Result<server::Auth, Self::Error> {
        self.auth_attempts.fetch_add(1, Ordering::SeqCst);
        Ok(if user == "tunnel_user" && password == "fixture-password" {
            server::Auth::Accept
        } else {
            server::Auth::reject()
        })
    }

    async fn auth_publickey(
        &mut self,
        user: &str,
        key: server::VerifiedPublicKey<'_>,
    ) -> Result<server::Auth, Self::Error> {
        self.auth_attempts.fetch_add(1, Ordering::SeqCst);
        Ok(
            if user == "tunnel_user" && key.public_key == &self.allowed_key {
                server::Auth::Accept
            } else {
                server::Auth::reject()
            },
        )
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        host: &str,
        port: u32,
        _: &str,
        _: u32,
        reply: ChannelOpenHandle,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        if port != u32::from(self.database_port)
            || !["127.0.0.1", "fieldwork-fixture.invalid"].contains(&host)
        {
            return Ok(());
        }
        let mut target = TcpStream::connect(("127.0.0.1", self.database_port)).await?;
        reply.accept().await;
        self.channels.fetch_add(1, Ordering::SeqCst);
        let count = CountGuard(self.channels.clone());
        tokio::spawn(async move {
            let _count = count;
            let mut source = channel.into_stream();
            let _ = tokio::io::copy_bidirectional(&mut source, &mut target).await;
        });
        Ok(())
    }
}

impl Drop for Forwarder {
    fn drop(&mut self) {
        let _ = self.session_guard.take();
    }
}

pub struct SshFixture {
    directory: TempDir,
    shutdown: server::RunningServerHandle,
    server_task: tokio::task::JoinHandle<()>,
    pub config: SshConfig,
    pub fingerprint: String,
    pub sessions: Arc<AtomicUsize>,
    pub channels: Arc<AtomicUsize>,
    pub auth_attempts: Arc<AtomicUsize>,
    pub public_key: String,
    pub private_key: PathBuf,
    client_key: PrivateKey,
}

impl SshFixture {
    pub async fn start(database_port: u16) -> Self {
        let directory = tempfile::Builder::new()
            .prefix("fieldwork-ssh-")
            .tempdir_in("/private/tmp")
            .unwrap();
        let host_key =
            PrivateKey::random(&mut russh::keys::key::safe_rng(), Algorithm::Ed25519).unwrap();
        let client_key =
            PrivateKey::random(&mut russh::keys::key::safe_rng(), Algorithm::Ed25519).unwrap();
        let fingerprint = host_key
            .public_key()
            .fingerprint(HashAlg::Sha256)
            .to_string();
        let public_key = host_key.public_key().to_openssh().unwrap();
        let private_key = directory.path().join("client_key");
        std::fs::write(
            &private_key,
            client_key.to_openssh(LineEnding::LF).unwrap().as_bytes(),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&private_key, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        let known_hosts = directory.path().join("known_hosts");
        std::fs::write(&known_hosts, "").unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let sessions = Arc::new(AtomicUsize::new(0));
        let channels = Arc::new(AtomicUsize::new(0));
        let auth_attempts = Arc::new(AtomicUsize::new(0));
        let mut server = Forwarder {
            allowed_key: client_key.public_key().clone(),
            database_port,
            sessions: sessions.clone(),
            channels: channels.clone(),
            auth_attempts: auth_attempts.clone(),
            session_guard: None,
        };
        let options = Arc::new(server::Config {
            keys: vec![host_key],
            auth_rejection_time: Duration::from_millis(1),
            auth_rejection_time_initial: Some(Duration::ZERO),
            ..server::Config::default()
        });
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let server_task = tokio::spawn(async move {
            let running = server.run_on_socket(options, &listener);
            let _ = sender.send(running.handle());
            let _ = running.await;
        });
        let shutdown = receiver.await.unwrap();
        let config = SshConfig {
            enabled: true,
            host: "127.0.0.1".to_owned(),
            port,
            user: "tunnel_user".to_owned(),
            auth: SshAuth::Key,
            private_key: Some(private_key.to_string_lossy().into_owned()),
            password: String::new(),
            passphrase: String::new(),
            known_hosts_path: Some(known_hosts.to_string_lossy().into_owned()),
            host_key_fingerprint: Some(fingerprint.clone()),
            agent_socket_path: None,
        };
        Self {
            directory,
            shutdown,
            server_task,
            config,
            fingerprint,
            sessions,
            channels,
            auth_attempts,
            public_key,
            private_key,
            client_key,
        }
    }

    pub fn encrypted_key(&self, passphrase: &str) -> PathBuf {
        let path = self.directory.path().join("encrypted_key");
        let encrypted = self
            .client_key
            .encrypt(&mut russh::keys::key::safe_rng(), passphrase)
            .unwrap();
        std::fs::write(
            &path,
            encrypted.to_openssh(LineEnding::LF).unwrap().as_bytes(),
        )
        .unwrap();
        path
    }

    pub fn write_known_hosts(&self, text: &str) {
        std::fs::write(self.config.known_hosts_path.as_ref().unwrap(), text).unwrap();
    }

    pub async fn wait_clean(&self) {
        tokio::time::timeout(Duration::from_secs(3), async {
            while self.sessions.load(Ordering::SeqCst) > 0
                || self.channels.load(Ordering::SeqCst) > 0
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("SSH sessions and forwarding channels must close");
    }
}

impl Drop for SshFixture {
    fn drop(&mut self) {
        self.shutdown.shutdown("Fixture finished".to_owned());
        self.server_task.abort();
    }
}
