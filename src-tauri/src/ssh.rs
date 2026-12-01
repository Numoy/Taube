use crate::database::AppError;
use hmac::{Hmac, KeyInit, Mac};
use russh::ChannelStream;
use russh::client;
use russh::keys::ssh_key::known_hosts::{HostPatterns, KnownHosts, Marker};
use russh::keys::{HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate, decode_secret_key};
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use std::io::Read;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::timeout;

const SSH_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SshAuth {
    Agent,
    Key,
    Password,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfig {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: SshAuth,
    #[serde(default)]
    pub private_key: Option<String>,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub passphrase: String,
    #[serde(default)]
    pub known_hosts_path: Option<String>,
    #[serde(default)]
    pub host_key_fingerprint: Option<String>,
    #[serde(default)]
    pub agent_socket_path: Option<String>,
}

impl From<russh::Error> for AppError {
    fn from(error: russh::Error) -> Self {
        let mut result = Self::message(format!("SSH connection failed: {error}"));
        result.code = Some("SSH_ERROR".to_owned());
        result
    }
}

struct HostVerifier {
    host: String,
    port: u16,
    known_hosts_path: Option<String>,
    fingerprint: Option<String>,
}

fn host_key_error(code: &str, fingerprint: String) -> AppError {
    AppError {
        message: if code == "SSH_HOST_KEY_UNKNOWN" {
            "This SSH host key is unknown. Verify its SHA256 fingerprint before trusting it."
        } else {
            "The SSH host key does not match the trusted key. The connection was rejected."
        }
        .to_owned(),
        code: Some(code.to_owned()),
        detail: Some(fingerprint),
        hint: None,
        position: None,
    }
}

impl client::Handler for HostVerifier {
    type Error = AppError;

    async fn check_server_key(
        &mut self,
        server_key: &PublicKeyOrCertificate,
    ) -> Result<bool, AppError> {
        let key = server_key.public_key();
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        let path = if let Some(path) = &self.known_hosts_path {
            expanded_path(path)?
        } else {
            std::env::home_dir().ok_or_else(|| AppError::message("Cannot locate SSH known_hosts. Select a known_hosts file or an explicit host fingerprint."))?.join(".ssh/known_hosts")
        };
        let text = bounded_text_file(
            &path,
            8_388_608,
            "SSH known_hosts",
            self.known_hosts_path.is_none(),
        )?
        .unwrap_or_default();
        let normalized = text
            .lines()
            .map(|line| {
                line.split('#')
                    .next()
                    .unwrap_or_default()
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        let entries = KnownHosts::new(&normalized)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| AppError::message("SSH known_hosts contains an invalid entry."))?;
        let host = if self.port == 22 {
            self.host.clone()
        } else {
            format!("[{}]:{}", self.host, self.port)
        };
        let matching = entries
            .iter()
            .filter(|entry| matches_host(entry.host_patterns(), &host))
            .collect::<Vec<_>>();
        if matching.iter().any(|entry| {
            entry.marker() == Some(&Marker::Revoked)
                && (*entry.public_key() == key
                    || server_key.certificate().is_some_and(|certificate| {
                        *entry.public_key().key_data() == *certificate.signature_key()
                    }))
        }) {
            return Err(host_key_error("SSH_HOST_KEY_CHANGED", fingerprint));
        }
        if server_key.certificate().is_some() {
            let mut error = AppError::message(
                "SSH host certificates are not supported. Use a server with a verifiable plain host key.",
            );
            error.code = Some("SSH_HOST_CERTIFICATE_UNSUPPORTED".to_owned());
            return Err(error);
        }
        if let Some(expected) = self
            .fingerprint
            .as_deref()
            .filter(|value| !value.is_empty())
        {
            return if expected == fingerprint {
                Ok(true)
            } else {
                Err(host_key_error("SSH_HOST_KEY_CHANGED", fingerprint))
            };
        }
        let keys = matching
            .into_iter()
            .filter(|entry| entry.marker().is_none())
            .collect::<Vec<_>>();
        if keys.iter().any(|entry| *entry.public_key() == key) {
            Ok(true)
        } else if keys.is_empty() {
            Err(host_key_error("SSH_HOST_KEY_UNKNOWN", fingerprint))
        } else {
            Err(host_key_error("SSH_HOST_KEY_CHANGED", fingerprint))
        }
    }
}

pub struct SshSession {
    handle: Option<client::Handle<HostVerifier>>,
}

impl SshSession {
    pub async fn connect(config: &SshConfig) -> Result<Arc<Self>, AppError> {
        if config.host.trim().is_empty()
            || config.user.trim().is_empty()
            || config.port == 0
            || config.host.contains('\0')
            || config.user.contains('\0')
        {
            return Err(AppError::message(
                "Enter a valid SSH host, port, and username.",
            ));
        }
        timeout(SSH_TIMEOUT, Self::authenticate(config))
            .await
            .map_err(|_| AppError::message("The SSH connection or authentication timed out."))?
    }

    async fn authenticate(config: &SshConfig) -> Result<Arc<Self>, AppError> {
        let verifier = HostVerifier {
            host: config.host.trim().to_owned(),
            port: config.port,
            known_hosts_path: config.known_hosts_path.clone(),
            fingerprint: config.host_key_fingerprint.clone(),
        };
        let options = Arc::new(client::Config {
            keepalive_interval: Some(Duration::from_secs(30)),
            keepalive_max: 3,
            ..client::Config::default()
        });
        let handle = client::connect(options, (config.host.trim(), config.port), verifier).await?;
        let mut session = Self {
            handle: Some(handle),
        };
        let handle = session
            .handle
            .as_mut()
            .ok_or_else(|| AppError::message("The SSH session closed."))?;
        let authenticated = match config.auth {
            SshAuth::Password => handle
                .authenticate_password(config.user.trim(), &config.password)
                .await?
                .success(),
            SshAuth::Key => {
                let path = config
                    .private_key
                    .clone()
                    .filter(|path| !path.is_empty())
                    .ok_or_else(|| AppError::message("Choose the SSH private key file."))?;
                let passphrase = config.passphrase.clone();
                let key = tokio::task::spawn_blocking(move || {
                    let path = expanded_path(&path)?;
                    let secret = bounded_text_file(&path, 1_048_576, "SSH private key", false)?
                        .ok_or_else(|| AppError::message("Cannot read the SSH private key."))?;
                    decode_secret_key(
                        &secret,
                        if passphrase.is_empty() {
                            None
                        } else {
                            Some(&passphrase)
                        },
                    )
                    .map_err(|_| {
                        AppError::message(
                            "Cannot unlock the SSH private key. Check its format and passphrase.",
                        )
                    })
                })
                .await
                .map_err(|_| AppError::message("Cannot load the SSH private key."))??;
                let hash = handle.best_supported_rsa_hash().await?.flatten();
                handle
                    .authenticate_publickey(
                        config.user.trim(),
                        PrivateKeyWithHashAlg::new(Arc::new(key), hash),
                    )
                    .await?
                    .success()
            }
            SshAuth::Agent => {
                authenticate_agent(
                    handle,
                    config.user.trim(),
                    config.agent_socket_path.as_deref(),
                )
                .await?
            }
        };
        if !authenticated {
            let mut error = AppError::message(
                "SSH authentication was rejected. Check the selected username and credentials.",
            );
            error.code = Some("SSH_AUTH_FAILED".to_owned());
            return Err(error);
        }
        Ok(Arc::new(session))
    }

    pub async fn channel(
        &self,
        host: &str,
        port: u16,
    ) -> Result<ChannelStream<client::Msg>, AppError> {
        let handle = self
            .handle
            .as_ref()
            .ok_or_else(|| AppError::message("The SSH session closed."))?;
        let channel = timeout(
            SSH_TIMEOUT,
            handle.channel_open_direct_tcpip(host, u32::from(port), "127.0.0.1", 0),
        )
        .await
        .map_err(|_| AppError::message("Opening the SSH database channel timed out."))??;
        Ok(channel.into_stream())
    }
}

fn expanded_path(path: &str) -> Result<PathBuf, AppError> {
    if path == "~" || path.starts_with("~/") {
        let home = std::env::home_dir().ok_or_else(|| {
            AppError::message("Cannot expand the home directory in the SSH file path.")
        })?;
        Ok(if path == "~" {
            home
        } else {
            home.join(&path[2..])
        })
    } else {
        Ok(PathBuf::from(path))
    }
}

fn bounded_text_file(
    path: &std::path::Path,
    limit: u64,
    label: &str,
    missing_allowed: bool,
) -> Result<Option<String>, AppError> {
    let metadata = match std::fs::metadata(path) {
        Err(error) if missing_allowed && error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(None);
        }
        Err(error) => {
            return Err(AppError::message(format!(
                "Cannot inspect {label}: {error}"
            )));
        }
        Ok(metadata) => metadata,
    };
    if !metadata.is_file() || metadata.len() > limit {
        return Err(AppError::message(format!(
            "{label} must be a regular file within the {} MB limit.",
            limit / 1_048_576
        )));
    }
    let file = std::fs::File::open(path)
        .map_err(|error| AppError::message(format!("Cannot open {label}: {error}")))?;
    let metadata = file.metadata().map_err(|error| {
        AppError::message(format!("Cannot inspect the opened {label}: {error}"))
    })?;
    if !metadata.is_file() || metadata.len() > limit {
        return Err(AppError::message(format!(
            "The opened {label} is not a valid file."
        )));
    }
    let mut text = String::new();
    file.take(limit + 1)
        .read_to_string(&mut text)
        .map_err(|error| AppError::message(format!("Cannot read {label}: {error}")))?;
    if text.len() as u64 > limit {
        return Err(AppError::message(format!(
            "{label} exceeds its size limit."
        )));
    }
    Ok(Some(text))
}

fn matches_host(patterns: &HostPatterns, host: &str) -> bool {
    match patterns {
        HostPatterns::HashedName { salt, hash } => Hmac::<Sha1>::new_from_slice(salt)
            .is_ok_and(|mac| mac.chain_update(host).verify_slice(hash).is_ok()),
        HostPatterns::Patterns(patterns) => {
            let mut matched = false;
            for pattern in patterns {
                let (negated, pattern) = pattern
                    .strip_prefix('!')
                    .map(|pattern| (true, pattern))
                    .unwrap_or((false, pattern));
                if glob_matches(pattern.as_bytes(), host.as_bytes()) {
                    if negated {
                        return false;
                    }
                    matched = true;
                }
            }
            matched
        }
    }
}

fn glob_matches(pattern: &[u8], value: &[u8]) -> bool {
    let (mut pattern_index, mut value_index) = (0, 0);
    let (mut star, mut restart) = (None, 0);
    while value_index < value.len() {
        if pattern_index < pattern.len()
            && (pattern[pattern_index] == b'?'
                || pattern[pattern_index].eq_ignore_ascii_case(&value[value_index]))
        {
            pattern_index += 1;
            value_index += 1;
        } else if pattern_index < pattern.len() && pattern[pattern_index] == b'*' {
            star = Some(pattern_index);
            pattern_index += 1;
            restart = value_index;
        } else if let Some(star_index) = star {
            pattern_index = star_index + 1;
            restart += 1;
            value_index = restart;
        } else {
            return false;
        }
    }
    while pattern_index < pattern.len() && pattern[pattern_index] == b'*' {
        pattern_index += 1;
    }
    pattern_index == pattern.len()
}

impl Drop for SshSession {
    fn drop(&mut self) {
        if let Some(handle) = self.handle.take()
            && let Ok(runtime) = tokio::runtime::Handle::try_current()
        {
            runtime.spawn(async move {
                let _ = timeout(
                    Duration::from_secs(2),
                    handle.disconnect(russh::Disconnect::ByApplication, "Connection closed", "en"),
                )
                .await;
            });
        }
    }
}

#[cfg(unix)]
async fn authenticate_agent(
    handle: &mut client::Handle<HostVerifier>,
    user: &str,
    socket_path: Option<&str>,
) -> Result<bool, AppError> {
    use std::os::unix::fs::FileTypeExt;
    let mut agent = if let Some(path) = socket_path {
        if path.trim().is_empty() || path.len() > 4096 || path.contains('\0') {
            return Err(AppError::message(
                "Enter a valid SSH agent socket path or clear it to use SSH_AUTH_SOCK.",
            ));
        }
        let path = expanded_path(path)?;
        let metadata = std::fs::metadata(&path)
            .map_err(|_| AppError::message("Cannot find the selected SSH agent socket."))?;
        if !metadata.file_type().is_socket() {
            return Err(AppError::message(
                "The selected SSH agent path must be a Unix socket.",
            ));
        }
        russh::keys::agent::client::AgentClient::connect_uds(path)
            .await
            .map_err(|_| AppError::message("Cannot connect to the selected SSH agent socket."))?
    } else {
        russh::keys::agent::client::AgentClient::connect_env().await
            .map_err(|_| AppError::message("Cannot connect to the SSH agent. Ensure SSH_AUTH_SOCK points to an active agent."))?
    };
    let identities = agent
        .request_identities()
        .await
        .map_err(|_| AppError::message("Cannot read keys from the SSH agent."))?;
    let hash = handle.best_supported_rsa_hash().await?.flatten();
    for identity in identities.into_iter().take(32) {
        if handle
            .authenticate_publickey_with(user, identity.public_key().into_owned(), hash, &mut agent)
            .await
            .map_err(|_| {
                AppError::message("The SSH agent could not sign the authentication request.")
            })?
            .success()
        {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(not(unix))]
async fn authenticate_agent(
    _: &mut client::Handle<HostVerifier>,
    _: &str,
    _: Option<&str>,
) -> Result<bool, AppError> {
    Err(AppError::message(
        "SSH_AUTH_SOCK agent authentication is unavailable on this platform. Choose a private key or password.",
    ))
}
