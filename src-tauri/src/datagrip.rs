use crate::database::{ConnectionConfig, TlsMode};
use crate::ssh::{SshAuth, SshConfig};
use roxmltree::{Document, Node, ParsingOptions};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;

const XML_LIMIT: usize = 8 * 1024 * 1024;
const ARCHIVE_LIMIT: u64 = 32 * 1024 * 1024;
const NODE_LIMIT: u32 = 100_000;
const SOURCE_LIMIT: usize = 1_000;
const ENTRY_LIMIT: usize = 256;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SshImportState {
    Configured,
    Disabled,
    Missing,
    Unresolved,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshCredentialReference {
    pub id: String,
    pub host: String,
    pub port: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSource {
    pub id: String,
    pub config: ConnectionConfig,
    pub source_path: Option<String>,
    pub source_id: Option<String>,
    pub warnings: Vec<String>,
    pub requires_password: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_import_state: Option<SshImportState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_credential_reference: Option<SshCredentialReference>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub sources: Vec<ImportedSource>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigurationCandidate {
    pub path: String,
    pub label: String,
    pub count: usize,
}

fn document(text: &str) -> Result<Document<'_>, String> {
    if text.len() > XML_LIMIT {
        return Err("DataGrip XML exceeds the 8 MiB import limit.".into());
    }
    Document::parse_with_options(
        text,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: NODE_LIMIT,
            ..ParsingOptions::default()
        },
    )
    .map_err(|_| "Invalid DataGrip XML. DTDs and oversized documents are not supported.".into())
}

fn child_text<'a>(node: Node<'a, 'a>, tag: &str) -> Option<&'a str> {
    node.children()
        .find(|child| child.has_tag_name(tag))
        .and_then(|child| child.text())
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn child_raw_text<'a>(node: Node<'a, 'a>, tag: &str) -> Option<&'a str> {
    node.children()
        .find(|child| child.has_tag_name(tag))
        .and_then(|child| child.text())
        .filter(|text| !text.is_empty())
}

fn decode(text: &str) -> Result<String, String> {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut position = 0;
    while position < bytes.len() {
        if bytes[position] == b'%' {
            if position + 2 >= bytes.len() {
                return Err("Invalid percent encoding in the PostgreSQL JDBC URL.".into());
            }
            let high = char::from(bytes[position + 1]).to_digit(16);
            let low = char::from(bytes[position + 2]).to_digit(16);
            let (Some(high), Some(low)) = (high, low) else {
                return Err("Invalid percent encoding in the PostgreSQL JDBC URL.".into());
            };
            decoded.push((high * 16 + low) as u8);
            position += 3;
        } else {
            decoded.push(bytes[position]);
            position += 1;
        }
    }
    String::from_utf8(decoded).map_err(|_| "The PostgreSQL database name must be UTF-8.".into())
}

fn property_pairs(node: Node<'_, '_>) -> BTreeMap<String, String> {
    let mut values = BTreeMap::new();
    for container in node.children().filter(|node| {
        node.has_tag_name("driver-properties")
            || node.has_tag_name("jdbc-properties")
            || node.has_tag_name("jdbc-additional-properties")
    }) {
        for item in container.descendants().filter(Node::is_element) {
            let key = item
                .attribute("name")
                .or_else(|| item.attribute("key"))
                .or_else(|| item.attribute("property-name"));
            let value = item
                .attribute("value")
                .or_else(|| item.attribute("property-value"))
                .or_else(|| item.text());
            if let (Some(key), Some(value)) = (key, value) {
                values.insert(key.to_string(), value.to_string());
            }
        }
    }
    values
}

fn ssl_settings(node: Node<'_, '_>, values: &mut BTreeMap<String, String>) {
    if let Some(settings) = node
        .children()
        .find(|entry| entry.has_tag_name("ssl-config"))
        && child_text(settings, "enabled") == Some("true")
    {
        values.insert(
            "sslmode".into(),
            child_text(settings, "mode").unwrap_or("VERIFY_CA").into(),
        );
        if let Some(path) = child_text(settings, "ca-cert") {
            values.insert("sslrootcert".into(), path.into());
        }
    }
}

fn certificate_path(
    value: Option<&String>,
    source_path: Option<&str>,
    warnings: &mut Vec<String>,
) -> Option<String> {
    let mut path = value.filter(|value| !value.is_empty())?.clone();
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        path = path.replace("$USER_HOME$", &home.to_string_lossy());
    }
    if let Some(source_path) = source_path.filter(|source| !source.contains('#')) {
        let file = Path::new(source_path);
        let parent = file.parent();
        let project = parent
            .filter(|parent| parent.file_name().is_some_and(|name| name == ".idea"))
            .and_then(Path::parent);
        if let Some(project) = project {
            path = path
                .replace("$PROJECT_DIR$", &project.to_string_lossy())
                .replace("$ProjectFileDir$", &project.to_string_lossy());
        }
    }
    if path.contains('$') {
        add_warning(
            warnings,
            "Blocking: The CA certificate path uses an unresolved DataGrip path variable. Select the CA certificate file before connecting.",
        );
    }
    Some(path)
}

fn add_warning(warnings: &mut Vec<String>, text: impl Into<String>) {
    let text = text.into();
    if !warnings.contains(&text) {
        warnings.push(text);
    }
}

fn tls_mode(value: Option<&str>, ssl: Option<&str>, warnings: &mut Vec<String>) -> TlsMode {
    let mode = value
        .map(|value| value.to_ascii_lowercase().replace('_', "-"))
        .unwrap_or_else(|| match ssl.map(str::to_ascii_lowercase).as_deref() {
            Some("true" | "1" | "") => "verify-full".into(),
            Some("false" | "0") => "disable".into(),
            _ => "prefer".into(),
        });
    match mode.as_str() {
        "disable" => TlsMode::Disable,
        "require" => TlsMode::Require,
        "verify-full" => TlsMode::Verify,
        "prefer" => TlsMode::Prefer,
        "verify-ca" => TlsMode::VerifyCa,
        "allow" => {
            add_warning(
                warnings,
                "Blocking: DataGrip allows plaintext first with TLS fallback. BirdSQL cannot reproduce this mode; review the TLS setting before connecting.",
            );
            TlsMode::Require
        }
        _ => {
            add_warning(
                warnings,
                "Blocking: This DataGrip SSL mode is unsupported. Review the TLS setting before connecting.",
            );
            TlsMode::Require
        }
    }
}

fn inspect_options(
    node: Node<'_, '_>,
    values: &BTreeMap<String, String>,
    warnings: &mut Vec<String>,
) {
    for tag in ["proxy-properties", "proxy-config"] {
        for settings in node.descendants().filter(|entry| entry.has_tag_name(tag)) {
            let enabled = settings
                .attribute("enabled")
                .or_else(|| child_text(settings, "enabled"))
                .unwrap_or("false");
            if enabled.eq_ignore_ascii_case("true") || enabled == "1" {
                add_warning(
                    warnings,
                    "Blocking: This data source uses an unsupported proxy. Configure a direct PostgreSQL or SSH endpoint before connecting.",
                );
            }
        }
    }
    for key in values.keys() {
        let lower = key.to_ascii_lowercase();
        match lower.as_str() {
            "user" | "password" | "ssl" | "sslmode" | "sslrootcert" | "currentschema" => {}
            "sslcert" | "sslkey" | "sslpassword" | "sslfactory" | "sslhostnameverifier" => {
                add_warning(
                    warnings,
                    "Blocking: Custom certificate, client key, or SSL verification settings are present. BirdSQL uses the system certificate store and cannot reproduce these settings.",
                );
            }
            "readonly" | "read-only" | "readonlymode" => {}
            _ => {
                add_warning(
                    warnings,
                    "Blocking: Additional JDBC driver options are present and are not applied by BirdSQL. Review the original data source's Advanced settings before connecting.",
                );
            }
        }
    }
    for tag in ["ssl-config", "ssl-configuration"] {
        if let Some(settings) = node.descendants().find(|entry| entry.has_tag_name(tag)) {
            if child_text(settings, "enabled") != Some("true") {
                continue;
            }
            if settings.descendants().any(|entry| {
                entry.is_element()
                    && ["client-cert", "client-key", "trust-store", "key-store"]
                        .contains(&entry.tag_name().name())
                    && entry.text().is_some_and(|text| !text.trim().is_empty())
            }) || ["use-ide-store", "use-java-store"]
                .iter()
                .any(|key| settings.attribute(*key) == Some("true"))
            {
                add_warning(
                    warnings,
                    "Blocking: Custom client key or IDE/Java trust store settings are present. BirdSQL cannot reproduce these settings.",
                );
            }
        }
    }
    if child_text(node, "init-script").is_some()
        || node
            .descendants()
            .any(|entry| entry.has_tag_name("startup-script"))
    {
        add_warning(
            warnings,
            "Blocking: DataGrip connection initialization scripts are present and will not run in BirdSQL. Review those scripts before connecting.",
        );
    }
    if child_text(node, "auth-provider")
        .is_some_and(|provider| provider != "user-pass" && provider != "no-auth")
    {
        add_warning(
            warnings,
            "Blocking: This data source uses a specialized authentication provider. BirdSQL supports a directly supplied PostgreSQL username and password.",
        );
    }
    if child_text(node, "domain-auth").is_some() {
        add_warning(
            warnings,
            "Blocking: Domain authentication is present and is not supported by BirdSQL.",
        );
    }
    if node.descendants().any(|entry| {
        entry.has_tag_name("session-template") || entry.has_tag_name("session-templates")
    }) {
        add_warning(
            warnings,
            "Blocking: DataGrip session templates are present and are not applied by BirdSQL. Review their URL and read-only overrides before connecting.",
        );
    }
}

fn imported_read_only(
    node: Node<'_, '_>,
    values: &BTreeMap<String, String>,
    warnings: &mut Vec<String>,
) -> bool {
    let mut enabled = false;
    for value in node
        .attribute("read-only")
        .into_iter()
        .chain(child_text(node, "read-only"))
        .chain(
            values
                .iter()
                .filter(|(name, _)| {
                    matches!(name.to_ascii_lowercase().as_str(), "readonly" | "read-only")
                })
                .map(|(_, value)| value.as_str()),
        )
    {
        match value.to_ascii_lowercase().as_str() {
            "true" | "1" => enabled = true,
            "false" | "0" => {}
            _ => add_warning(
                warnings,
                "Blocking: The DataGrip read-only value is unsupported. Review the connection policy before connecting.",
            ),
        }
    }
    for (_, mode) in values
        .iter()
        .filter(|(name, _)| name.eq_ignore_ascii_case("readonlymode"))
    {
        if !matches!(
            mode.to_ascii_lowercase().as_str(),
            "always" | "transaction" | "ignore"
        ) {
            add_warning(
                warnings,
                "Blocking: The DataGrip read-only mode is unsupported. Review the connection policy before connecting.",
            );
        }
    }
    enabled
}

fn stable_id(source_id: Option<&str>, path: Option<&str>, config: &ConnectionConfig) -> String {
    if let Some(source_id) = source_id.filter(|id| !id.is_empty()) {
        return format!("datagrip:{source_id}");
    }
    let identity = format!(
        "{}\0{}\0{}\0{}\0{}\0{}",
        path.unwrap_or("clipboard"),
        config.name,
        config.host,
        config.port,
        config.database,
        config.user
    );
    let hash = identity.bytes().fold(0xcbf29ce484222325_u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3)
    });
    format!("datagrip:{hash:016x}")
}

#[derive(Clone)]
struct SshRecord {
    config: SshConfig,
    credential_reference: Option<SshCredentialReference>,
    warnings: Vec<String>,
    use_openssh: bool,
    port_explicit: bool,
}

type SshRecords = BTreeMap<String, SshRecord>;

fn ssh_value<'a>(node: Node<'a, 'a>, name: &str, legacy: &str) -> Option<&'a str> {
    node.attribute(name)
        .or_else(|| child_text(node, name))
        .or_else(|| child_text(node, legacy))
        .filter(|value| !value.is_empty())
}

fn ssh_path(
    path: Option<&str>,
    source_path: Option<&str>,
    warnings: &mut Vec<String>,
) -> Option<String> {
    let value = path.filter(|path| !path.is_empty())?;
    let mut expanded = value.to_string();
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        expanded = expanded.replace("$USER_HOME$", &home.to_string_lossy());
        if let Some(suffix) = expanded.strip_prefix("~/") {
            expanded = Path::new(&home).join(suffix).to_string_lossy().into_owned();
        }
    }
    if let Some(file) = source_path.filter(|path| !path.ends_with(".zip")) {
        let parent = Path::new(file).parent();
        if let Some(project) = parent
            .filter(|parent| parent.file_name().is_some_and(|name| name == ".idea"))
            .and_then(Path::parent)
        {
            expanded = expanded
                .replace("$PROJECT_DIR$", &project.to_string_lossy())
                .replace("$ProjectFileDir$", &project.to_string_lossy());
        }
    }
    if expanded.contains('$') || !Path::new(&expanded).is_absolute() {
        add_warning(
            warnings,
            "Blocking: An SSH key or known-hosts path cannot be resolved. Select the file in the SSH connection settings.",
        );
    }
    Some(expanded)
}

fn parse_ssh_record(node: Node<'_, '_>, source_path: Option<&str>, legacy: bool) -> SshRecord {
    let mut warnings = Vec::new();
    let host = ssh_value(node, "host", "proxy-host")
        .unwrap_or_default()
        .to_string();
    let user = ssh_value(node, "username", "user")
        .unwrap_or_default()
        .to_string();
    let port = match ssh_value(node, "port", "proxy-port")
        .unwrap_or("22")
        .parse::<u16>()
    {
        Ok(port) if port > 0 => port,
        _ => {
            add_warning(
                &mut warnings,
                "Blocking: The imported SSH port is invalid. Enter a port before connecting.",
            );
            22
        }
    };
    let default_auth = if legacy && child_text(node, "use-password") != Some("false") {
        "PASSWORD"
    } else {
        "KEY_PAIR"
    };
    let auth = match ssh_value(node, "authType", "auth-type")
        .unwrap_or(default_auth)
        .to_ascii_uppercase()
        .as_str()
    {
        "PASSWORD" => SshAuth::Password,
        "KEY_PAIR" | "KEY" => SshAuth::Key,
        "OPEN_SSH" | "AGENT" => SshAuth::Agent,
        _ => {
            add_warning(
                &mut warnings,
                "Blocking: The imported SSH authentication type is unsupported. Select a supported authentication method before connecting.",
            );
            SshAuth::Agent
        }
    };
    let private_key = ssh_path(
        ssh_value(node, "keyPath", "key-file"),
        source_path,
        &mut warnings,
    );
    let known_hosts_path = ssh_path(
        ssh_value(node, "knownHostsPath", "known-hosts-file"),
        source_path,
        &mut warnings,
    );
    let host_key_fingerprint =
        ssh_value(node, "hostKeyFingerprint", "host-key-fingerprint").map(str::to_string);
    let password = node
        .attribute("password")
        .or_else(|| child_raw_text(node, "password"))
        .unwrap_or_default()
        .to_string();
    let passphrase = node
        .attribute("passphrase")
        .or_else(|| child_raw_text(node, "passphrase"))
        .unwrap_or_default()
        .to_string();
    if host.is_empty() || user.is_empty() {
        add_warning(
            &mut warnings,
            "Blocking: The imported SSH host or username is missing. Complete the SSH connection settings before connecting.",
        );
    }
    if matches!(auth, SshAuth::Key) && private_key.is_none() {
        add_warning(
            &mut warnings,
            "Blocking: The imported SSH key path is missing. Select a private key before connecting.",
        );
    }
    let use_openssh = ssh_value(node, "useOpenSSHConfig", "use-openssh-config")
        .is_some_and(|value| value == "true")
        || matches!(auth, SshAuth::Agent);
    if node.descendants().any(|child| {
        child.has_tag_name("option")
            && child
                .attribute("name")
                .is_some_and(|name| name != "customName")
    }) || node
        .descendants()
        .any(|child| child.has_tag_name("proxy") || child.has_tag_name("connectionConfigPatch"))
    {
        add_warning(
            &mut warnings,
            "Blocking: Additional SSH proxy or connection overrides are present and are not applied. Review them before connecting.",
        );
    }
    if !password.is_empty() || !passphrase.is_empty() {
        add_warning(
            &mut warnings,
            "Supplied SSH passwords and passphrases are included in this import. BirdSQL saves credentials separately from connection settings.",
        );
    }
    SshRecord {
        credential_reference: node.attribute("id").filter(|id| !id.is_empty()).map(|id| {
            SshCredentialReference {
                id: id.to_string(),
                host: node
                    .attribute("host")
                    .or_else(|| child_raw_text(node, "host"))
                    .unwrap_or_default()
                    .to_string(),
                port: node
                    .attribute("port")
                    .or_else(|| child_raw_text(node, "port"))
                    .unwrap_or_default()
                    .to_string(),
            }
        }),
        config: SshConfig {
            enabled: true,
            host,
            port,
            user,
            auth,
            private_key,
            password,
            passphrase,
            known_hosts_path,
            host_key_fingerprint,
            agent_socket_path: ssh_path(
                ssh_value(node, "agentSocketPath", "agent-socket-path"),
                source_path,
                &mut warnings,
            ),
        },
        warnings,
        use_openssh,
        port_explicit: ssh_value(node, "port", "proxy-port").is_some(),
    }
}

fn ssh_words(line: &str) -> Option<Vec<String>> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut quote = None;
    let mut escape = false;
    for character in line.chars() {
        if escape {
            current.push(character);
            escape = false;
            continue;
        }
        if character == '\\' {
            escape = true;
            continue;
        }
        if let Some(quoted) = quote {
            if character == quoted {
                quote = None;
            } else {
                current.push(character);
            }
        } else if character == '\'' || character == '"' {
            quote = Some(character);
        } else if character == '#' {
            break;
        } else if character.is_whitespace()
            || (character == '=' && (words.is_empty() || (words.len() == 1 && current.is_empty())))
        {
            if !current.is_empty() {
                words.push(std::mem::take(&mut current));
            }
        } else {
            current.push(character);
        }
    }
    if quote.is_some() || escape {
        return None;
    }
    if !current.is_empty() {
        words.push(current);
    }
    Some(words)
}

fn ssh_pattern(pattern: &str, host: &str) -> bool {
    if pattern.len() > 512 || host.len() > 512 {
        return false;
    }
    let pattern = pattern.to_ascii_lowercase();
    let host = host.to_ascii_lowercase();
    let mut matched = vec![false; host.len() + 1];
    matched[0] = true;
    for token in pattern.bytes() {
        let mut next = vec![false; host.len() + 1];
        if token == b'*' {
            next[0] = matched[0];
        }
        for (position, value) in host.bytes().enumerate() {
            next[position + 1] = if token == b'*' {
                matched[position + 1] || next[position]
            } else {
                matched[position] && (token == b'?' || token == value)
            };
        }
        matched = next;
    }
    matched[host.len()]
}

fn apply_openssh_overrides(record: &mut SshRecord, home: Option<&Path>) {
    if !record.use_openssh {
        return;
    }
    let Some(home) = home else {
        add_warning(
            &mut record.warnings,
            "Blocking: Imported SSH OpenSSH configuration cannot be located. Review the SSH settings before connecting.",
        );
        return;
    };
    let path = home.join(".ssh/config");
    if !path.exists() {
        return;
    }
    let text = (|| {
        if !fs::metadata(&path).map_err(|_| ())?.is_file() {
            return Err(());
        }
        let file = File::open(&path).map_err(|_| ())?;
        if file.metadata().map_err(|_| ())?.len() > 1_048_576 {
            return Err(());
        }
        let mut text = String::new();
        file.take(1_048_577)
            .read_to_string(&mut text)
            .map_err(|_| ())?;
        if text.len() > 1_048_576 {
            return Err(());
        }
        Ok(text)
    })();
    let Ok(text) = text else {
        add_warning(
            &mut record.warnings,
            "Blocking: Imported SSH OpenSSH configuration could not be read within the import limits. Review the SSH settings before connecting.",
        );
        return;
    };
    let original_host = record.config.host.clone();
    let mut active = true;
    let mut values = BTreeMap::new();
    for (position, line) in text.lines().enumerate() {
        if position >= 10_000 {
            add_warning(
                &mut record.warnings,
                "Blocking: Imported SSH OpenSSH configuration exceeds the line limit. Review the SSH settings before connecting.",
            );
            break;
        }
        let Some(words) = ssh_words(line) else {
            add_warning(
                &mut record.warnings,
                "Blocking: Imported SSH OpenSSH configuration contains unsupported quoting. Review the SSH settings before connecting.",
            );
            continue;
        };
        let Some(keyword) = words.first().map(|word| word.to_ascii_lowercase()) else {
            continue;
        };
        if keyword == "host" {
            active =
                words.iter().skip(1).any(|pattern| {
                    !pattern.starts_with('!') && ssh_pattern(pattern, &original_host)
                }) && !words.iter().skip(1).any(|pattern| {
                    pattern
                        .strip_prefix('!')
                        .is_some_and(|pattern| ssh_pattern(pattern, &original_host))
                });
            continue;
        }
        if keyword == "match" {
            add_warning(
                &mut record.warnings,
                "Blocking: Imported SSH OpenSSH Match rules are unsupported. Review their connection overrides before connecting.",
            );
            active = false;
            continue;
        }
        if !active {
            continue;
        }
        let Some(value) = words.get(1) else {
            continue;
        };
        match keyword.as_str() {
            "hostname" | "user" | "port" | "identityfile" | "userknownhostsfile"
            | "identityagent" => {
                if words.len() != 2 {
                    add_warning(
                        &mut record.warnings,
                        "Blocking: Imported SSH OpenSSH settings contain multiple values that cannot be reproduced. Review them before connecting.",
                    );
                }
                if keyword == "identityfile"
                    && record.config.private_key.is_none()
                    && values
                        .get(&keyword)
                        .is_some_and(|previous| previous != value)
                {
                    add_warning(
                        &mut record.warnings,
                        "Blocking: Imported SSH OpenSSH has multiple identity files. BirdSQL uses one private key; select the intended key before connecting.",
                    );
                }
                values.entry(keyword).or_insert_with(|| value.clone());
            }
            "serveraliveinterval"
            | "serveralivecountmax"
            | "tcpkeepalive"
            | "loglevel"
            | "compression"
            | "addkeystoagent"
            | "controlmaster"
            | "controlpath"
            | "controlpersist" => {}
            "identitiesonly" if value == "no" || matches!(record.config.auth, SshAuth::Key) => {}
            _ => add_warning(
                &mut record.warnings,
                "Blocking: Imported SSH OpenSSH connection overrides are unsupported, including proxy, include, command, or authentication overrides. Review them before connecting.",
            ),
        }
    }
    if let Some(host) = values.get("hostname") {
        record.config.host = host
            .replace("%h", &original_host)
            .replace("%n", &original_host);
    }
    if record.config.user.is_empty()
        && let Some(user) = values.get("user")
    {
        record.config.user = user.clone();
    }
    if !record.port_explicit
        && let Some(port) = values.get("port")
    {
        match port.parse::<u16>() {
            Ok(port) if port > 0 => record.config.port = port,
            _ => add_warning(
                &mut record.warnings,
                "Blocking: Imported SSH OpenSSH port is invalid. Review the port before connecting.",
            ),
        }
    }
    for (keyword, destination) in [
        ("identityfile", &mut record.config.private_key),
        ("userknownhostsfile", &mut record.config.known_hosts_path),
    ] {
        if destination.is_none()
            && let Some(value) = values.get(keyword)
        {
            let value = value.replace("%d", &home.to_string_lossy());
            let expanded = value
                .strip_prefix("~/")
                .map(|suffix| home.join(suffix).to_string_lossy().into_owned())
                .unwrap_or(value);
            if expanded.contains('%') || !Path::new(&expanded).is_absolute() {
                add_warning(
                    &mut record.warnings,
                    "Blocking: Imported SSH OpenSSH path variables cannot be resolved. Select the relevant file before connecting.",
                );
            }
            *destination = Some(expanded);
        }
    }
    if matches!(record.config.auth, SshAuth::Agent)
        && let Some(value) = values.get("identityagent")
    {
        match value.as_str() {
            "SSH_AUTH_SOCK" | "${SSH_AUTH_SOCK}" => record.config.agent_socket_path = None,
            "none" => add_warning(
                &mut record.warnings,
                "Blocking: Imported SSH OpenSSH disables the authentication agent. Select key or password authentication before connecting.",
            ),
            _ => {
                let value = value.replace("%d", &home.to_string_lossy());
                let expanded = value
                    .strip_prefix("~/")
                    .map(|suffix| home.join(suffix).to_string_lossy().into_owned())
                    .unwrap_or(value);
                if expanded.contains('%')
                    || expanded.contains('$')
                    || !Path::new(&expanded).is_absolute()
                {
                    add_warning(
                        &mut record.warnings,
                        "Blocking: Imported SSH OpenSSH agent socket variables cannot be resolved. Select the agent socket before connecting.",
                    );
                } else {
                    record.config.agent_socket_path = Some(expanded);
                }
            }
        }
    }
    if !record.config.host.is_empty() && !record.config.user.is_empty() {
        record
            .warnings
            .retain(|warning| !warning.starts_with("Blocking: The imported SSH host or username"));
    }
    if record.config.private_key.is_some() {
        record.warnings.retain(|warning| {
            !warning.starts_with("Blocking: The imported SSH key path is missing")
        });
    }
    if record.config.host.contains('%') {
        add_warning(
            &mut record.warnings,
            "Blocking: Imported SSH OpenSSH hostname variables cannot be resolved. Review the host before connecting.",
        );
    }
}

fn ssh_records(text: &str, source_path: Option<&str>) -> Result<SshRecords, String> {
    let parsed = document(text)?;
    let mut records = BTreeMap::new();
    for node in parsed
        .descendants()
        .filter(|node| node.has_tag_name("sshConfig"))
    {
        if let Some(id) = node.attribute("id") {
            if records.len() >= SOURCE_LIMIT {
                return Err("SSH configurations exceed the 1,000 profile import limit.".into());
            }
            let record = parse_ssh_record(node, source_path, false);
            records.insert(id.to_string(), record);
        }
    }
    Ok(records)
}

fn apply_ssh(
    source: &mut ImportedSource,
    node: Node<'_, '_>,
    records: &SshRecords,
    home: Option<&Path>,
) {
    let Some(settings) = node
        .children()
        .find(|child| child.has_tag_name("ssh-properties") || child.has_tag_name("ssh-tunnel"))
    else {
        return;
    };
    source.warnings.retain(|warning| {
        !warning.starts_with("Blocking: The referenced DataGrip SSH configuration")
            && !warning.starts_with("Blocking: Imported SSH")
            && !warning.starts_with("Blocking: The imported SSH")
            && !warning.starts_with("Blocking: An SSH key")
            && !warning.starts_with("Blocking: Additional SSH")
            && !warning.starts_with("SSH host verification")
    });
    let enabled = settings
        .attribute("enabled")
        .or_else(|| child_text(settings, "enabled"))
        .unwrap_or("false");
    if enabled != "true" && enabled != "1" {
        source.config.ssh = None;
        source.ssh_credential_reference = None;
        source.ssh_import_state = Some(SshImportState::Disabled);
        return;
    }
    let record = if let Some(inline) = settings
        .children()
        .find(|child| child.has_tag_name("sshConfig"))
    {
        Some(parse_ssh_record(
            inline,
            source.source_path.as_deref(),
            false,
        ))
    } else if let Some(id) =
        child_text(settings, "ssh-config-id").or_else(|| settings.attribute("ssh-config-id"))
    {
        records.get(id).cloned()
    } else if child_text(settings, "proxy-host").is_some() || settings.attribute("host").is_some() {
        Some(parse_ssh_record(
            settings,
            source.source_path.as_deref(),
            true,
        ))
    } else {
        None
    };
    let Some(mut record) = record else {
        source.config.ssh = None;
        source.ssh_credential_reference = None;
        source.ssh_import_state = Some(SshImportState::Unresolved);
        add_warning(
            &mut source.warnings,
            "Blocking: The referenced DataGrip SSH configuration could not be resolved. Import the matching sshConfigs.xml with the data source or enter the SSH connection settings before connecting.",
        );
        return;
    };
    apply_openssh_overrides(&mut record, home);
    source.ssh_credential_reference = record.credential_reference;
    source.config.ssh = Some(record.config);
    source.ssh_import_state = Some(SshImportState::Configured);
    for warning in record.warnings {
        add_warning(&mut source.warnings, warning);
    }
    if let Some(host) = child_text(settings, "remote-host") {
        source.config.host = host.to_string();
    }
    if let Some(port) = child_text(settings, "remote-port") {
        match port.parse::<u16>() {
            Ok(port) if port > 0 => source.config.port = port,
            _ => add_warning(
                &mut source.warnings,
                "Blocking: The legacy SSH remote PostgreSQL port is invalid. Review the database endpoint before connecting.",
            ),
        }
    }
}

fn apply_ssh_document(
    result: &mut ImportResult,
    text: &str,
    records: &SshRecords,
    home: Option<&Path>,
) -> Result<(), String> {
    let parsed = document(text)?;
    for node in parsed
        .descendants()
        .filter(|node| node.has_tag_name("data-source"))
    {
        if let Some(uuid) = node.attribute("uuid") {
            for source in result
                .sources
                .iter_mut()
                .filter(|source| source.source_id.as_deref() == Some(uuid))
            {
                apply_ssh(source, node, records, home);
            }
        }
    }
    Ok(())
}

fn datagrip_config_folders(home: &Path) -> Vec<PathBuf> {
    let mut folders = Vec::new();
    for root in [
        home.join("Library/Application Support/JetBrains"),
        home.join(".config/JetBrains"),
        home.join("AppData/Roaming/JetBrains"),
    ] {
        let Ok(entries) = fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten().take(100) {
            if entry.file_name().to_string_lossy().starts_with("DataGrip") && entry.path().is_dir()
            {
                folders.push(entry.path());
            }
        }
    }
    folders.sort();
    folders
}

fn related_ssh_records(path: &Path, home: Option<&Path>) -> (SshRecords, bool) {
    let mut records = BTreeMap::new();
    let mut files = Vec::new();
    if let Some(home) = home {
        for folder in datagrip_config_folders(home) {
            files.push(folder.join("options/sshConfigs.xml"));
        }
    }
    if let Some(parent) = path.parent() {
        files.push(parent.join("sshConfigs.xml"));
    }
    let mut failed = false;
    for file in files {
        if !file.is_file() {
            continue;
        }
        match read_xml(&file).and_then(|text| ssh_records(&text, file.to_str())) {
            Ok(imported) => {
                records.extend(imported);
                if records.len() > SOURCE_LIMIT {
                    failed = true;
                    while records.len() > SOURCE_LIMIT {
                        records.pop_last();
                    }
                    break;
                }
            }
            Err(_) => failed = true,
        }
    }
    (records, failed)
}

fn parse_source(
    node: Node<'_, '_>,
    source_path: Option<&str>,
) -> Result<Option<ImportedSource>, String> {
    let Some(jdbc) = child_text(node, "jdbc-url") else {
        return Ok(None);
    };
    let Some(rest) = jdbc.strip_prefix("jdbc:postgresql:") else {
        return Ok(None);
    };
    let mut warnings = Vec::new();
    let mut values = property_pairs(node);
    let driver = child_text(node, "driver-ref").unwrap_or("postgresql");
    if driver != "postgresql" {
        add_warning(
            &mut warnings,
            "Blocking: This data source uses a specialized PostgreSQL driver. BirdSQL uses a direct PostgreSQL connection and does not implement that driver's authentication or proxy behavior.",
        );
    }
    let normalized = if rest.starts_with("//") {
        format!("postgresql:{rest}")
    } else {
        format!("postgresql://localhost/{rest}")
    };
    let authority = normalized
        .strip_prefix("postgresql://")
        .and_then(|url| url.split(['/', '?', '#']).next())
        .unwrap_or_default();
    let multihost = authority.contains(',');
    let url_text = if multihost {
        add_warning(
            &mut warnings,
            "Blocking: This JDBC URL has multiple PostgreSQL hosts. BirdSQL supports one host; select the intended endpoint before connecting.",
        );
        let (_, suffix) = normalized.split_once("postgresql://").unwrap_or_default();
        let boundary = suffix.find(['/', '?', '#']).unwrap_or(suffix.len());
        let hosts = &suffix[..boundary];
        let tail = &suffix[boundary..];
        format!(
            "postgresql://{}{tail}",
            hosts.split(',').next().unwrap_or_default()
        )
    } else {
        normalized
    };
    let parsed = Url::parse(&url_text).map_err(|_| {
        "Unsupported PostgreSQL JDBC URL. Review the host, port, and database in DataGrip."
            .to_string()
    })?;
    for (key, value) in parsed.query_pairs() {
        values.insert(key.into_owned(), value.into_owned());
    }
    let host = parsed
        .host_str()
        .unwrap_or("localhost")
        .trim_matches(['[', ']'])
        .to_string();
    if host.is_empty() {
        return Err("The PostgreSQL JDBC URL does not contain a usable host.".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        add_warning(
            &mut warnings,
            "Blocking: JDBC URL authority credentials are unsupported. Supply the PostgreSQL username and password in the connection form.",
        );
    }
    let user = child_text(node, "user-name")
        .or_else(|| values.get("user").map(String::as_str))
        .unwrap_or_default()
        .to_string();
    let password = child_raw_text(node, "password")
        .or_else(|| values.get("password").map(String::as_str))
        .unwrap_or_default()
        .to_string();
    let decoded = decode(parsed.path().trim_start_matches('/'))?;
    let database = if decoded.is_empty() {
        if user.is_empty() {
            "postgres".to_string()
        } else {
            user.clone()
        }
    } else {
        decoded
    };
    ssl_settings(node, &mut values);
    let ssl_root_cert = certificate_path(values.get("sslrootcert"), source_path, &mut warnings);
    let tls = tls_mode(
        values.get("sslmode").map(String::as_str),
        values.get("ssl").map(String::as_str),
        &mut warnings,
    );
    inspect_options(node, &values, &mut warnings);
    if user.is_empty() {
        add_warning(
            &mut warnings,
            "The username is not present in this export. Enter it before connecting, or import the project file with its dataSources.local.xml companion.",
        );
    }
    if !password.is_empty() {
        add_warning(
            &mut warnings,
            "A supplied password is included in this import. BirdSQL saves credentials separately from connection settings.",
        );
    }
    let config = ConnectionConfig {
        mcp_access: false,
        read_only: imported_read_only(node, &values, &mut warnings),
        environment: None,
        credential_sources: None,
        channel_binding: None,
        name: node.attribute("name").unwrap_or("PostgreSQL").to_string(),
        host,
        port: parsed.port().unwrap_or(5432),
        database,
        user,
        password,
        tls,
        search_path: values
            .get("currentSchema")
            .cloned()
            .filter(|value| !value.is_empty()),
        ssl_root_cert,
        ssh: None,
    };
    let source_id = node.attribute("uuid").map(str::to_string);
    Ok(Some(ImportedSource {
        id: stable_id(source_id.as_deref(), source_path, &config),
        requires_password: config.password.is_empty(),
        config,
        source_path: source_path.map(str::to_string),
        source_id,
        warnings,
        ssh_import_state: Some(SshImportState::Missing),
        ssh_credential_reference: None,
    }))
}

pub fn parse_datagrip_xml(text: &str, source_path: Option<&str>) -> Result<ImportResult, String> {
    let document = document(text)?;
    let nodes: Vec<_> = document
        .descendants()
        .filter(|node| node.has_tag_name("data-source"))
        .collect();
    if nodes.len() > SOURCE_LIMIT {
        return Err("DataGrip import exceeds the 1,000 data source limit.".into());
    }
    let mut result = ImportResult::default();
    let records = ssh_records(text, source_path)?;
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    for node in nodes {
        match parse_source(node, source_path) {
            Ok(Some(mut source)) => {
                apply_ssh(&mut source, node, &records, home.as_deref());
                result.sources.push(source);
            }
            Ok(None) if child_text(node, "jdbc-url").is_some() => {
                add_warning(
                    &mut result.warnings,
                    "Non-PostgreSQL data sources were skipped.",
                );
            }
            Ok(None) => {}
            Err(error) => {
                add_warning(
                    &mut result.warnings,
                    format!("A PostgreSQL data source could not be imported: {error}"),
                );
            }
        }
    }
    Ok(result)
}

fn read_xml(path: &Path) -> Result<String, String> {
    let file = File::open(path)
        .map_err(|_| "The selected DataGrip configuration could not be opened.".to_string())?;
    let size = file
        .metadata()
        .map_err(|_| "Could not inspect the selected file.".to_string())?
        .len();
    if size > XML_LIMIT as u64 {
        return Err("DataGrip XML exceeds the 8 MiB import limit.".into());
    }
    let mut bytes = Vec::new();
    file.take(XML_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the selected DataGrip configuration.".to_string())?;
    if bytes.len() > XML_LIMIT {
        return Err("DataGrip XML exceeds the 8 MiB import limit.".into());
    }
    String::from_utf8(bytes).map_err(|_| "DataGrip configuration must be UTF-8 XML.".into())
}

fn merge_local(result: &mut ImportResult, text: &str) -> Result<(), String> {
    let document = document(text)?;
    for node in document
        .descendants()
        .filter(|node| node.has_tag_name("data-source"))
    {
        let Some(uuid) = node.attribute("uuid") else {
            continue;
        };
        let Some(source) = result
            .sources
            .iter_mut()
            .find(|source| source.source_id.as_deref() == Some(uuid))
        else {
            continue;
        };
        if let Some(user) = child_text(node, "user-name") {
            source.config.user = user.to_string();
            source
                .warnings
                .retain(|warning| !warning.starts_with("The username is not present"));
        }
        if let Some(password) = child_raw_text(node, "password") {
            source.config.password = password.to_string();
            source.requires_password = false;
            add_warning(
                &mut source.warnings,
                "A supplied password is included in this import. BirdSQL saves credentials separately from connection settings.",
            );
        }
        let mut values = property_pairs(node);
        ssl_settings(node, &mut values);
        if values.contains_key("sslmode") || values.contains_key("ssl") {
            source.warnings.retain(|warning| {
                !warning.starts_with("Blocking: DataGrip allows")
                    && !warning.starts_with("Blocking: DataGrip verifies")
                    && !warning.starts_with("Blocking: This DataGrip SSL")
            });
            source.config.tls = tls_mode(
                values.get("sslmode").map(String::as_str),
                values.get("ssl").map(String::as_str),
                &mut source.warnings,
            );
        }
        if let Some(schema) = values.get("currentSchema") {
            source.config.search_path = Some(schema.clone());
        }
        if let Some(certificate) = values.get("sslrootcert") {
            source.config.ssl_root_cert = certificate_path(
                Some(certificate),
                source.source_path.as_deref(),
                &mut source.warnings,
            );
        }
        inspect_options(node, &values, &mut source.warnings);
    }
    Ok(())
}

pub fn import_file(path: &Path) -> Result<ImportResult, String> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    import_file_with_home(path, home.as_deref().map(Path::new))
}

pub fn credential_source(profile: &ImportedSource) -> Result<ImportedSource, String> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    credential_source_with_home(profile, home.as_deref().map(Path::new))
}

pub fn credential_source_with_home(
    profile: &ImportedSource,
    home: Option<&Path>,
) -> Result<ImportedSource, String> {
    let source_id = profile
        .source_id
        .as_deref()
        .filter(|id| !id.is_empty() && id.len() <= 512 && !id.chars().any(char::is_control))
        .ok_or_else(|| "This data source has no original DataGrip identity.".to_string())?;
    let sources = if let Some(path) = profile.source_path.as_deref() {
        let path = Path::new(path);
        if !path.is_absolute() {
            return Err(
                "Reimport the original DataGrip file before copying saved passwords.".into(),
            );
        }
        import_file_with_home(path, home)?.sources
    } else {
        let home = home.ok_or_else(|| {
            "Could not locate the original DataGrip installation. Import its source file before copying saved passwords.".to_string()
        })?;
        let mut matches = Vec::new();
        for candidate in discover_datagrip_in(home)? {
            let Ok(imported) = import_file_with_home(Path::new(&candidate.path), Some(home)) else {
                continue;
            };
            matches.extend(imported.sources.into_iter().filter(|source| {
                source.source_id.as_deref() == Some(source_id)
                    && crate::credentials::same_target(&source.config, &profile.config)
            }));
            if matches.len() > 1 {
                break;
            }
        }
        matches
    };
    let mut matches = sources
        .into_iter()
        .filter(|source| source.source_id.as_deref() == Some(source_id));
    let source = matches.next().ok_or_else(|| {
        "The original DataGrip file no longer contains this data source. Reimport its current settings."
            .to_string()
    })?;
    if matches.next().is_some() {
        return Err(
            "The original DataGrip identity is ambiguous. Import the exact project data source file."
                .into(),
        );
    }
    if source
        .warnings
        .iter()
        .any(|warning| warning.starts_with("Blocking:"))
    {
        return Err(
            "The original DataGrip settings contain unresolved connection options. Resolve the import warnings before copying saved passwords."
                .into(),
        );
    }
    if !crate::credentials::same_target(&source.config, &profile.config) {
        return Err(
            "The BirdSQL connection differs from the original DataGrip target. Reimport its current settings before copying saved passwords."
                .into(),
        );
    }
    Ok(source)
}

pub fn import_file_with_home(path: &Path, home: Option<&Path>) -> Result<ImportResult, String> {
    if path
        .extension()
        .is_some_and(|extension| extension.to_string_lossy().eq_ignore_ascii_case("zip"))
    {
        return import_zip(path, home);
    }
    let text = read_xml(path)?;
    let source_path = path.to_string_lossy();
    let mut result = parse_datagrip_xml(&text, Some(&source_path))?;
    let (mut records, failed) = related_ssh_records(path, home);
    records.extend(ssh_records(&text, Some(&source_path))?);
    apply_ssh_document(&mut result, &text, &records, home)?;
    if path
        .file_name()
        .is_some_and(|name| name == "dataSources.xml")
    {
        let local = path.with_file_name("dataSources.local.xml");
        if local.is_file() {
            match read_xml(&local).and_then(|text| {
                records.extend(ssh_records(&text, local.to_str())?);
                merge_local(&mut result, &text)?;
                apply_ssh_document(&mut result, &text, &records, home)
            }) {
                Ok(()) => {}
                Err(error) => {
                    add_warning(
                        &mut result.warnings,
                        format!("The companion local settings could not be imported: {error}"),
                    );
                    for source in &mut result.sources {
                        add_warning(
                            &mut source.warnings,
                            "Blocking: DataGrip local settings could not be imported. SSL and SSH overrides may be missing; review the original connection settings before connecting.",
                        );
                    }
                }
            }
        }
    }
    if failed {
        for source in &mut result.sources {
            if source.config.ssh.is_some()
                || source
                    .warnings
                    .iter()
                    .any(|warning| warning.contains("referenced DataGrip SSH"))
            {
                add_warning(
                    &mut source.warnings,
                    "Blocking: A related DataGrip SSH configuration file could not be read. Local SSH overrides may be missing; review the SSH settings before connecting.",
                );
            }
        }
    }
    Ok(result)
}

fn import_zip(path: &Path, home: Option<&Path>) -> Result<ImportResult, String> {
    let file = File::open(path)
        .map_err(|_| "The selected DataGrip settings archive could not be opened.".to_string())?;
    if file
        .metadata()
        .map_err(|_| "Could not inspect the settings archive.".to_string())?
        .len()
        > ARCHIVE_LIMIT
    {
        return Err("DataGrip settings archive exceeds the 32 MiB limit.".into());
    }
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|_| "Invalid DataGrip settings ZIP archive.".to_string())?;
    if archive.len() > ENTRY_LIMIT {
        return Err("DataGrip settings archive exceeds the 256 entry limit.".into());
    }
    let mut total = 0_u64;
    let mut files = Vec::new();
    for position in 0..archive.len() {
        let entry = archive
            .by_index(position)
            .map_err(|_| "Could not read a settings archive entry.".to_string())?;
        let name = entry
            .name()
            .map_err(|_| "The settings archive contains an invalid entry name.".to_string())?
            .into_owned();
        if !name.ends_with(".xml") || entry.is_dir() {
            continue;
        }
        if entry.enclosed_name().is_none() {
            return Err("The settings archive contains an unsafe XML entry path.".into());
        }
        total = total
            .checked_add(entry.size())
            .ok_or_else(|| "The settings archive is too large.".to_string())?;
        if entry.size() > XML_LIMIT as u64 || total > ARCHIVE_LIMIT {
            return Err("DataGrip settings archive exceeds the expanded XML size limit.".into());
        }
        let mut bytes = Vec::new();
        entry
            .take(XML_LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Could not read settings archive XML.".to_string())?;
        if bytes.len() > XML_LIMIT {
            return Err("DataGrip XML exceeds the 8 MiB import limit.".into());
        }
        let text = String::from_utf8(bytes)
            .map_err(|_| "DataGrip settings archive XML must be UTF-8.".to_string())?;
        if text.contains("<data-source") || text.contains("<sshConfig") {
            files.push((name, text));
        }
    }
    let mut result = ImportResult::default();
    let mut records = BTreeMap::new();
    for (_, text) in &files {
        records.extend(ssh_records(text, path.to_str())?);
    }
    for (name, text) in &files {
        if name.ends_with("dataSources.local.xml") {
            continue;
        }
        let source_path = path.to_string_lossy();
        let mut imported = parse_datagrip_xml(text, Some(&source_path))?;
        apply_ssh_document(&mut imported, text, &records, home)?;
        result.sources.extend(imported.sources);
        for warning in imported.warnings {
            add_warning(&mut result.warnings, warning);
        }
        if result.sources.len() > SOURCE_LIMIT {
            return Err("DataGrip import exceeds the 1,000 data source limit.".into());
        }
    }
    for (name, text) in &files {
        if name.ends_with("dataSources.local.xml") {
            merge_local(&mut result, text)?;
            apply_ssh_document(&mut result, text, &records, home)?;
        }
    }
    if result.sources.is_empty() {
        add_warning(
            &mut result.warnings,
            "This settings archive contains no PostgreSQL data sources. Export global data sources or import a project's .idea/dataSources.xml file.",
        );
    }
    Ok(result)
}

pub fn discover_datagrip() -> Result<Vec<ConfigurationCandidate>, String> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .ok_or_else(|| "Could not locate your home directory.".to_string())?;
    discover_datagrip_in(Path::new(&home))
}

pub fn discover_datagrip_in(home: &Path) -> Result<Vec<ConfigurationCandidate>, String> {
    let roots = [
        home.join("Library/Application Support/JetBrains"),
        home.join(".config/JetBrains"),
        home.join("AppData/Roaming/JetBrains"),
    ];
    let mut candidates = BTreeSet::new();
    for root in roots {
        let Ok(entries) = fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten().take(100) {
            let folder = entry.path();
            if !entry.file_name().to_string_lossy().starts_with("DataGrip") || !folder.is_dir() {
                continue;
            }
            let options = folder.join("options");
            for name in ["dataSources.xml", "database.xml", "dataSources"] {
                let global = options.join(name);
                if global.is_file() {
                    candidates.insert(global);
                }
            }
            let recent = options.join("recentProjects.xml");
            if !recent.is_file() {
                continue;
            }
            let Ok(text) = read_xml(&recent) else {
                continue;
            };
            let Ok(document) = document(&text) else {
                continue;
            };
            for node in document.descendants().filter(Node::is_element) {
                let Some(key) = node.attribute("key") else {
                    continue;
                };
                let expanded = key.replace("$USER_HOME$", &home.to_string_lossy());
                let project = PathBuf::from(expanded);
                if !project.is_absolute() {
                    continue;
                }
                let candidate = project.join(".idea/dataSources.xml");
                if candidate.is_file() {
                    candidates.insert(candidate);
                }
                if candidates.len() >= SOURCE_LIMIT {
                    break;
                }
            }
        }
    }
    let mut result = Vec::new();
    for path in candidates.into_iter().take(SOURCE_LIMIT) {
        let Ok(imported) = import_file_with_home(&path, Some(home)) else {
            continue;
        };
        if imported.sources.is_empty() {
            continue;
        }
        let label = if path
            .parent()
            .and_then(Path::file_name)
            .is_some_and(|name| name == ".idea")
        {
            let project = path
                .parent()
                .and_then(Path::parent)
                .and_then(Path::file_name)
                .unwrap_or_default()
                .to_string_lossy();
            format!("{project} · project data sources")
        } else {
            let version = path
                .parent()
                .and_then(Path::parent)
                .and_then(Path::file_name)
                .unwrap_or_default()
                .to_string_lossy();
            format!("{version} · global data sources")
        };
        result.push(ConfigurationCandidate {
            path: path.to_string_lossy().into_owned(),
            label,
            count: imported.sources.len(),
        });
    }
    Ok(result)
}

pub fn load_profiles(path: &Path) -> Result<Vec<ImportedSource>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text =
        read_xml(path).map_err(|_| "Could not read saved connection profiles.".to_string())?;
    let profiles: Vec<ImportedSource> = serde_json::from_str(&text)
        .map_err(|_| "Saved connection profiles are invalid.".to_string())?;
    strip_profiles(profiles)
}

pub(crate) fn strip_profiles(sources: Vec<ImportedSource>) -> Result<Vec<ImportedSource>, String> {
    if sources.len() > SOURCE_LIMIT {
        return Err("Connection profiles exceed the 1,000 profile limit.".into());
    }
    let mut profiles = Vec::new();
    let mut positions = BTreeMap::new();
    for mut source in sources {
        if source.id.is_empty() || source.id.len() > 512 {
            return Err("A saved profile has an invalid identifier.".into());
        }
        crate::secret_sources::validate(&source.config).map_err(|error| error.message)?;
        source.config.password.clear();
        if let Some(ssh) = &mut source.config.ssh {
            ssh.password.clear();
            ssh.passphrase.clear();
        }
        source.requires_password = source
            .config
            .credential_sources
            .as_ref()
            .is_none_or(|sources| sources.database_password.is_none());
        source.warnings.retain(|warning| {
            warning
                != "A supplied password is included in this import. BirdSQL saves credentials separately from connection settings."
                && warning != "A supplied password is available for this session only and will not be saved."
                && warning != "Supplied SSH passwords and passphrases are included in this import. BirdSQL saves credentials separately from connection settings."
                && warning != "Supplied SSH passwords and passphrases are available for this session only and will not be saved."
        });
        if let Some(position) = positions.get(&source.id) {
            profiles[*position] = source;
        } else {
            positions.insert(source.id.clone(), profiles.len());
            profiles.push(source);
        }
    }
    Ok(profiles)
}

pub fn save_profiles(
    path: &Path,
    sources: Vec<ImportedSource>,
) -> Result<Vec<ImportedSource>, String> {
    let profiles = strip_profiles(sources)?;
    let bytes = serde_json::to_vec_pretty(&profiles)
        .map_err(|_| "Could not serialize connection profiles.".to_string())?;
    if bytes.len() > XML_LIMIT {
        return Err("Connection profiles exceed the 8 MiB storage limit.".into());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "Connection profile storage requires a parent directory.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|_| "Could not create the connection profile directory.".to_string())?;
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Could not prepare the connection profile save.".to_string())?
        .as_nanos();
    let temporary = parent.join(format!(".profiles-{}-{unique}.tmp", std::process::id()));
    let outcome = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&temporary)
            .map_err(|_| "Could not create a temporary connection profile file.".to_string())?;
        file.write_all(&bytes)
            .and_then(|()| file.sync_all())
            .map_err(|_| "Could not save connection profiles.".to_string())?;
        fs::rename(&temporary, path)
            .map_err(|_| "Could not replace saved connection profiles.".to_string())?;
        Ok(profiles)
    })();
    if outcome.is_err() {
        let _ = fs::remove_file(temporary);
    }
    outcome
}
