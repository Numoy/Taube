use crate::database::{AppError, ConnectionConfig};
use crate::ssh::SshAuth;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

const SECRET_LIMIT: usize = 65_536;
const METADATA_LIMIT: usize = 2_097_152;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "provider", rename_all = "lowercase", deny_unknown_fields)]
pub enum SecretSource {
    Onepassword {
        reference: String,
        #[serde(default)]
        account: String,
    },
    Environment {
        variable: String,
    },
    Command {
        program: String,
        #[serde(default)]
        args: Vec<String>,
    },
}

#[derive(Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CredentialSources {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database_password: Option<SecretSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_password: Option<SecretSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_passphrase: Option<SecretSource>,
}

fn failure(message: &str) -> AppError {
    let mut error = AppError::message(message);
    error.code = Some("CREDENTIAL_PROVIDER".into());
    error
}

fn valid_account(account: &str) -> bool {
    account.len() <= 256 && !account.chars().any(char::is_control)
}

pub fn validate_reference(reference: &str) -> bool {
    if reference.len() > 4096
        || reference.chars().any(char::is_control)
        || reference.contains(['?', '#', '\\'])
    {
        return false;
    }
    let Some(path) = reference.strip_prefix("op://") else {
        return false;
    };
    let parts = path.split('/').collect::<Vec<_>>();
    (3..=4).contains(&parts.len()) && parts.iter().all(|part| !part.trim().is_empty())
}

fn valid_variable(variable: &str) -> bool {
    !variable.is_empty()
        && variable.len() <= 256
        && variable
            .bytes()
            .enumerate()
            .all(|(i, c)| c.is_ascii_alphabetic() || c == b'_' || i > 0 && c.is_ascii_digit())
}

fn valid_command(program: &str, args: &[String]) -> bool {
    let trimmed = program.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 1024
        && Path::new(trimmed).is_absolute()
        && !trimmed.chars().any(char::is_control)
        && args.len() <= 32
        && args
            .iter()
            .all(|arg| arg.len() <= 1024 && !arg.chars().any(|c| c == '\0' || c.is_control()))
}

impl SecretSource {
    pub fn validate(&self) -> Result<(), AppError> {
        match self {
            Self::Onepassword { reference, account }
                if validate_reference(reference) && valid_account(account) =>
            {
                Ok(())
            }
            Self::Environment { variable } if valid_variable(variable) => Ok(()),
            Self::Command { program, args } if valid_command(program, args) => Ok(()),
            _ => Err(failure(
                "Enter a valid 1Password op:// reference, environment variable name, or absolute command path.",
            )),
        }
    }
}

pub fn validate(config: &ConnectionConfig) -> Result<(), AppError> {
    if let Some(sources) = &config.credential_sources {
        for source in [
            &sources.database_password,
            &sources.ssh_password,
            &sources.ssh_passphrase,
        ]
        .into_iter()
        .flatten()
        {
            source.validate()?;
        }
    }
    Ok(())
}

fn cli_path() -> Result<PathBuf, AppError> {
    let path = ["/opt/homebrew/bin/op", "/usr/local/bin/op"].into_iter().map(PathBuf::from).find(|path| path.is_file())
        .ok_or_else(|| failure("Install 1Password CLI 2, then enable Settings > Developer > Integrate with 1Password CLI in 1Password. Restart Taube after installation."))?;
    Ok(path)
}

async fn verify_cli(path: &Path) -> Result<(), AppError> {
    #[cfg(target_os = "macos")]
    {
        let status = Command::new("/usr/bin/codesign")
            .args([
                "--verify",
                "--strict",
                "-R",
                "=anchor apple generic and certificate leaf[subject.OU] = \"2BUA8C4S2C\"",
            ])
            .arg(path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .status();
        if !tokio::time::timeout(Duration::from_secs(5), status)
            .await
            .is_ok_and(|result| result.is_ok_and(|status| status.success()))
        {
            return Err(failure(
                "The 1Password CLI signature could not be verified. Reinstall it from 1Password's official download.",
            ));
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err(failure(
            "The 1Password provider is currently supported on macOS.",
        ))
    }
}

async fn output(
    path: &Path,
    args: &[String],
    limit: usize,
    duration: Duration,
) -> Result<Vec<u8>, AppError> {
    let mut command = Command::new(path);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("OP_SESSION_") {
            command.env_remove(key);
        }
    }
    let mut child = command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("OP_SERVICE_ACCOUNT_TOKEN")
        .env_remove("OP_CONNECT_HOST")
        .env_remove("OP_CONNECT_TOKEN")
        .env("OP_BIOMETRIC_UNLOCK_ENABLED", "true")
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| failure("1Password CLI could not start. Check its installation and retry."))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| failure("1Password output is unavailable."))?
        .take((limit + 1) as u64);
    tokio::time::timeout(duration, async {
        let mut bytes = Vec::new();
        stdout.read_to_end(&mut bytes).await.map_err(|_| failure("1Password output could not be read."))?;
        if bytes.len() > limit { return Err(failure("1Password returned more data than Taube can accept. Use a specific secret reference instead.")); }
        let status = child.wait().await.map_err(|_| failure("1Password did not finish its request."))?;
        if !status.success() { return Err(failure("1Password could not authorize or find the requested item. Unlock 1Password, enable CLI integration, and check the account, vault and reference. No saved-password fallback was used.")); }
        Ok(bytes)
    }).await.map_err(|_| failure("1Password authorization timed out. Retry and approve its desktop prompt."))?
}

async fn op(args: Vec<String>, limit: usize) -> Result<Vec<u8>, AppError> {
    let path = cli_path()?;
    verify_cli(&path).await?;
    output(&path, &args, limit, Duration::from_secs(90)).await
}

fn account_args(account: &str) -> Result<Vec<String>, AppError> {
    if !valid_account(account) {
        return Err(failure("Enter a valid 1Password account name or ID."));
    }
    Ok(if account.trim().is_empty() {
        vec![]
    } else {
        vec![format!("--account={account}")]
    })
}

async fn run_credential_command(program: &str, args: &[String]) -> Result<String, AppError> {
    let mut child = Command::new(program.trim())
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| failure("The credential command could not be started. Check its absolute path and permissions."))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| failure("Credential command output is unavailable."))?
        .take((SECRET_LIMIT + 1) as u64);
    let bytes = tokio::time::timeout(Duration::from_secs(30), async {
        let mut out = Vec::new();
        stdout
            .read_to_end(&mut out)
            .await
            .map_err(|_| failure("Credential command output could not be read."))?;
        if out.len() > SECRET_LIMIT {
            return Err(failure(
                "The credential command returned more than 64 KiB of output.",
            ));
        }
        let status = child
            .wait()
            .await
            .map_err(|_| failure("The credential command did not finish."))?;
        if !status.success() {
            return Err(failure(
                "The credential command exited with a non-zero status. Check its arguments and authentication state.",
            ));
        }
        Ok(out)
    })
    .await
    .map_err(|_| failure("The credential command timed out after 30 seconds."))??;
    let text = String::from_utf8(bytes)
        .map_err(|_| failure("The credential command did not return valid UTF-8."))?;
    Ok(text
        .strip_suffix("\r\n")
        .or_else(|| text.strip_suffix('\n'))
        .unwrap_or(&text)
        .to_owned())
}

pub(crate) async fn resolve_source(source: &SecretSource) -> Result<String, AppError> {
    source.validate()?;
    let value = match source {
        SecretSource::Onepassword { reference, account } => {
            let mut args = vec!["read".into(), "--no-newline".into()];
            args.extend(account_args(account)?);
            args.push(reference.clone());
            String::from_utf8(op(args, SECRET_LIMIT).await?).map_err(|_| failure("The referenced password is not valid UTF-8."))?
        }
        SecretSource::Environment { variable } => std::env::var(variable).map_err(|_| failure("The referenced environment variable is unavailable to Taube. Launch Taube from the process that supplies it, or choose another credential source."))?,
        SecretSource::Command { program, args } => run_credential_command(program, args).await?,
    };
    if value.is_empty() || value.len() > SECRET_LIMIT || value.contains('\0') {
        return Err(failure(
            "The credential source returned an empty, invalid or oversized password.",
        ));
    }
    Ok(value)
}

pub async fn resolve(mut config: ConnectionConfig) -> Result<ConnectionConfig, AppError> {
    validate(&config)?;
    if let Some(sources) = &config.credential_sources {
        if let Some(source) = &sources.database_password {
            config.password = resolve_source(source).await?;
        }
        if let Some(ssh) = config.ssh.as_mut().filter(|ssh| ssh.enabled) {
            if matches!(ssh.auth, SshAuth::Password)
                && let Some(source) = &sources.ssh_password
            {
                ssh.password = resolve_source(source).await?;
            }
            if matches!(ssh.auth, SshAuth::Key)
                && let Some(source) = &sources.ssh_passphrase
            {
                ssh.passphrase = resolve_source(source).await?;
            }
        }
    }
    Ok(config)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub onepassword_available: bool,
    pub onepassword_version: Option<String>,
    pub message: String,
    pub onepassword_agent_socket: String,
    pub onepassword_agent_available: bool,
}

pub async fn status(include_agent: bool) -> ProviderStatus {
    let result = async {
        let path = cli_path()?;
        verify_cli(&path).await?;
        let value = output(&path, &["--version".into()], 256, Duration::from_secs(5)).await?;
        let version = String::from_utf8_lossy(&value).trim().to_owned();
        if !version.starts_with("2.") {
            return Err(failure("Install 1Password CLI version 2."));
        }
        Ok::<_, AppError>(version)
    }
    .await;
    let socket = "~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock".to_string();
    let path = include_agent
        .then(std::env::home_dir)
        .flatten()
        .map(|home| home.join("Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"));
    #[cfg(unix)]
    let available = {
        use std::os::unix::fs::FileTypeExt;
        path.is_some_and(|path| {
            std::fs::metadata(path).is_ok_and(|metadata| metadata.file_type().is_socket())
        })
    };
    #[cfg(not(unix))]
    let available = false;
    ProviderStatus { onepassword_available: result.is_ok(), onepassword_version: result.as_ref().ok().cloned(), message: result.err().map(|error| error.message).unwrap_or_else(|| "1Password CLI is installed. Authorization is requested only when you browse or connect.".into()), onepassword_agent_socket: socket, onepassword_agent_available: available }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrowseRequest {
    #[serde(default)]
    pub account: String,
    pub vault_id: Option<String>,
    pub item_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub id: String,
    pub label: String,
    pub reference: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowseResult {
    pub kind: String,
    pub choices: Vec<Choice>,
}

pub async fn browse(request: BrowseRequest) -> Result<BrowseResult, AppError> {
    let id_valid = |id: &str| {
        (1..=64).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric())
    };
    if request.vault_id.as_ref().is_some_and(|id| !id_valid(id))
        || request.item_id.as_ref().is_some_and(|id| !id_valid(id))
        || request.item_id.is_some() && request.vault_id.is_none()
    {
        return Err(failure("Choose a valid 1Password vault and item."));
    }
    let (kind, mut args) = if let (Some(vault), Some(item)) = (&request.vault_id, &request.item_id)
    {
        (
            "fields",
            vec![
                "item".into(),
                "get".into(),
                item.clone(),
                format!("--vault={vault}"),
            ],
        )
    } else if let Some(vault) = &request.vault_id {
        (
            "items",
            vec!["item".into(), "list".into(), format!("--vault={vault}")],
        )
    } else {
        ("vaults", vec!["vault".into(), "list".into()])
    };
    args.push("--format=json".into());
    args.extend(account_args(&request.account)?);
    let bytes = op(args, METADATA_LIMIT).await?;
    parse_choices(kind, &bytes)
}

fn parse_choices(kind: &str, bytes: &[u8]) -> Result<BrowseResult, AppError> {
    let value: serde_json::Value = serde_json::from_slice(bytes)
        .map_err(|_| failure("1Password returned invalid item metadata."))?;
    let rows = if kind == "fields" {
        value.get("fields").and_then(serde_json::Value::as_array)
    } else {
        value.as_array()
    }
    .ok_or_else(|| failure("1Password returned unsupported item metadata."))?;
    if rows.len() > 1000 {
        return Err(failure(
            "This 1Password list exceeds 1,000 entries. Paste a secret reference from 1Password instead.",
        ));
    }
    let choices = rows
        .iter()
        .filter_map(|row| {
            let id = row.get("id")?.as_str()?.to_owned();
            let label = row
                .get(if kind == "items" {
                    "title"
                } else if kind == "fields" {
                    "label"
                } else {
                    "name"
                })?
                .as_str()?
                .to_owned();
            let reference = if kind == "fields" {
                Some(row.get("reference")?.as_str()?.to_owned())
            } else {
                None
            };
            if id.len() > 128
                || label.len() > 512
                || label.chars().any(char::is_control)
                || reference
                    .as_ref()
                    .is_some_and(|reference| !validate_reference(reference))
            {
                return None;
            }
            Some(Choice {
                id,
                label,
                reference,
            })
        })
        .collect();
    Ok(BrowseResult {
        kind: kind.into(),
        choices,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn references_and_environment_names_are_bounded_and_typed() {
        for value in [
            "op://vault/item/password",
            "op://vault/item/section/field",
            "op://Work Vault/Database/password",
        ] {
            assert!(validate_reference(value));
        }
        for value in [
            "https://vault/item/password",
            "op://v/i",
            "op://v//p",
            "op://v/i/p?attribute=otp",
            "op://v/i/p\n",
        ] {
            assert!(!validate_reference(value));
        }
        assert!(valid_variable("TAUBE_DB_PASSWORD_2"));
        assert!(!valid_variable("$(env)"));
        assert!(!valid_variable("2PASSWORD"));
    }

    #[test]
    fn picker_metadata_never_contains_field_values() {
        let result = parse_choices("fields", br#"{"fields":[{"id":"password","label":"Database password","type":"CONCEALED","value":"synthetic-secret","reference":"op://v/i/password"}]}"#).unwrap();
        let json = serde_json::to_string(&result).unwrap();
        assert!(json.contains("op://v/i/password"));
        assert!(!json.contains("synthetic-secret"));
        assert!(parse_choices("items", br#"{"error":"synthetic-secret"}"#).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cli_output_is_exact_bounded_redacted_and_timed_out() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("op");
        std::fs::write(&path, "#!/bin/sh\ncase \"$1\" in\nsecret) printf '  synthetic\\npassword  ';;\nerror) printf 'synthetic-secret' >&2; exit 1;;\nlarge) /usr/bin/head -c 66000 /dev/zero;;\nslow) exec /bin/sleep 5;;\nargs) printf '%s' \"$2\";;\nesac\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        let invoke = |name: &str| vec![name.into()];
        assert_eq!(
            output(
                &path,
                &invoke("secret"),
                SECRET_LIMIT,
                Duration::from_secs(1)
            )
            .await
            .unwrap(),
            b"  synthetic\npassword  "
        );
        assert!(
            !output(
                &path,
                &invoke("error"),
                SECRET_LIMIT,
                Duration::from_secs(1)
            )
            .await
            .unwrap_err()
            .message
            .contains("synthetic-secret")
        );
        assert!(
            output(
                &path,
                &invoke("large"),
                SECRET_LIMIT,
                Duration::from_secs(1)
            )
            .await
            .is_err()
        );
        assert!(
            output(
                &path,
                &invoke("slow"),
                SECRET_LIMIT,
                Duration::from_millis(30)
            )
            .await
            .is_err()
        );
        let reference = "op://v/$(touch should-never-exist)/password";
        assert_eq!(
            output(
                &path,
                &["args".into(), reference.into()],
                SECRET_LIMIT,
                Duration::from_secs(1)
            )
            .await
            .unwrap(),
            reference.as_bytes()
        );
        assert!(!directory.path().join("should-never-exist").exists());

        let ok_cmd = SecretSource::Command {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), "printf 'tok\\r\\n'".into()],
        };
        assert_eq!(resolve_source(&ok_cmd).await.unwrap(), "tok");

        let fail_cmd = SecretSource::Command {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), "exit 1".into()],
        };
        assert!(resolve_source(&fail_cmd).await.is_err());

        let missing_cmd = SecretSource::Command {
            program: "/nonexistent-taube-secret-bin".into(),
            args: vec![],
        };
        assert!(resolve_source(&missing_cmd).await.is_err());

        let big_cmd = SecretSource::Command {
            program: "/usr/bin/head".into(),
            args: vec!["-c".into(), "66000".into(), "/dev/zero".into()],
        };
        assert!(resolve_source(&big_cmd).await.is_err());
    }
}
