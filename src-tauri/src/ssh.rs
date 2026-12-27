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
        let optional = self.known_hosts_path.is_none();
        let text = tokio::task::spawn_blocking(move || {
            bounded_text_file(&path, 8_388_608, "SSH known_hosts", optional)
        })
        .await
        .map_err(|_| AppError::message("Cannot read SSH known_hosts."))??
        .unwrap_or_default();
        let entries = text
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
            .flat_map(|line| {
                KnownHosts::new(&line)
                    .filter_map(Result::ok)
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        let hosts = if self.port == 22 {
            vec![self.host.clone(), format!("[{}]:22", self.host)]
        } else {
            vec![format!("[{}]:{}", self.host, self.port)]
        };
        let matching = entries
            .iter()
            .filter(|entry| {
                hosts
                    .iter()
                    .any(|host| matches_host(entry.host_patterns(), host))
            })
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
        let mut options = client::Config::default();
        options.keepalive_interval = Some(Duration::from_secs(30));
        options.keepalive_max = 3;
        let options = Arc::new(options);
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
        HostPatterns::HashedName { salt, hash } => {
            let lowered = host.to_ascii_lowercase();
            Hmac::<Sha1>::new_from_slice(salt).is_ok_and(|mac| {
                mac.chain_update(lowered.as_bytes())
                    .verify_slice(hash)
                    .is_ok()
            })
        }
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
    let mut signing_failed = false;
    for identity in identities.into_iter().take(32) {
        match handle
            .authenticate_publickey_with(user, identity.public_key().into_owned(), hash, &mut agent)
            .await
        {
            Ok(outcome) if outcome.success() => return Ok(true),
            Ok(_) => {}
            Err(_) => signing_failed = true,
        }
    }
    if signing_failed {
        return Err(AppError::message(
            "The SSH agent could not sign the authentication request.",
        ));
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

#[cfg(test)]
mod tests {
    use super::*;
    use russh::client::Handler;

    fn base64_encode(bytes: &[u8]) -> String {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
        for chunk in bytes.chunks(3) {
            let b0 = u32::from(chunk[0]);
            let b1 = u32::from(*chunk.get(1).unwrap_or(&0));
            let b2 = u32::from(*chunk.get(2).unwrap_or(&0));
            let n = (b0 << 16) | (b1 << 8) | b2;
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push(if chunk.len() > 1 {
                TABLE[((n >> 6) & 0x3f) as usize] as char
            } else {
                '='
            });
            out.push(if chunk.len() > 2 {
                TABLE[(n & 0x3f) as usize] as char
            } else {
                '='
            });
        }
        out
    }

    fn hashed_entry(marker: &str, host: &str, key_openssh: &str) -> String {
        let salt = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            .to_le_bytes();
        let mut mac = Hmac::<Sha1>::new_from_slice(&salt).unwrap();
        mac.update(host.to_ascii_lowercase().as_bytes());
        let digest = mac.finalize().into_bytes();
        let prefix = if marker.is_empty() {
            String::new()
        } else {
            format!("{marker} ")
        };
        format!(
            "{prefix}|1|{}|{} {key_openssh}",
            base64_encode(&salt),
            base64_encode(&digest)
        )
    }

    #[tokio::test]
    async fn check_server_key_handles_mixed_case_hashes_port_22_revocations_and_malformed_lines() {
        let key = russh::keys::PrivateKey::random(
            &mut russh::keys::key::safe_rng(),
            russh::keys::Algorithm::Ed25519,
        )
        .unwrap();
        let server_key = PublicKeyOrCertificate::PublicKey {
            key: key.public_key().clone(),
            hash_alg: None,
        };
        let key_line = key.public_key().to_openssh().unwrap();

        let dir = tempfile::tempdir().unwrap();
        let kh = dir.path().join("known_hosts");

        let bare_entry = hashed_entry("", "db.Example.TEST", &key_line);
        std::fs::write(
            &kh,
            format!("corrupt-without-key\n   \n# comment\n{bare_entry}\n"),
        )
        .unwrap();
        let mut verifier = HostVerifier {
            host: "Db.Example.Test".into(),
            port: 22,
            fingerprint: None,
            known_hosts_path: Some(kh.to_string_lossy().into_owned()),
        };
        assert!(verifier.check_server_key(&server_key).await.unwrap());

        let bracket_entry = hashed_entry("", "[db.example.test]:22", &key_line);
        std::fs::write(&kh, format!("@unknownmarker host\n{bracket_entry}\n")).unwrap();
        assert!(verifier.check_server_key(&server_key).await.unwrap());

        let revoked_entry = hashed_entry("@revoked", "[db.example.test]:22", &key_line);
        std::fs::write(&kh, format!("{bracket_entry}\n{revoked_entry}\n")).unwrap();
        let err = verifier.check_server_key(&server_key).await.unwrap_err();
        assert_eq!(err.code.as_deref(), Some("SSH_HOST_KEY_CHANGED"));
    }
}
