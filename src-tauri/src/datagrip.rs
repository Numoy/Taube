pub mod batch;
pub mod credentials;
mod files;
mod profiles;
mod ssh_import;
use crate::database::{ConnectionConfig, TlsMode};
pub use files::{
    credential_source, credential_source_with_home, discover_datagrip, discover_datagrip_in,
    import_file, import_file_with_home,
};
pub(crate) use profiles::strip_profiles;
pub use profiles::{load_profiles, save_profiles};
use roxmltree::{Document, Node, ParsingOptions};
use serde::{Deserialize, Serialize};
use ssh_import::{apply_ssh, ssh_records};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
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
                "Blocking: DataGrip allows plaintext first with TLS fallback. Taube cannot reproduce this mode; review the TLS setting before connecting.",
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
                    "Blocking: Custom certificate, client key, or SSL verification settings are present. Taube uses the system certificate store and cannot reproduce these settings.",
                );
            }
            "readonly" | "read-only" | "readonlymode" => {}
            _ => {
                add_warning(
                    warnings,
                    "Blocking: Additional JDBC driver options are present and are not applied by Taube. Review the original data source's Advanced settings before connecting.",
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
                    "Blocking: Custom client key or IDE/Java trust store settings are present. Taube cannot reproduce these settings.",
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
            "Blocking: DataGrip connection initialization scripts are present and will not run in Taube. Review those scripts before connecting.",
        );
    }
    if child_text(node, "auth-provider")
        .is_some_and(|provider| provider != "user-pass" && provider != "no-auth")
    {
        add_warning(
            warnings,
            "Blocking: This data source uses a specialized authentication provider. Taube supports a directly supplied PostgreSQL username and password.",
        );
    }
    if child_text(node, "domain-auth").is_some() {
        add_warning(
            warnings,
            "Blocking: Domain authentication is present and is not supported by Taube.",
        );
    }
    if node.descendants().any(|entry| {
        entry.has_tag_name("session-template") || entry.has_tag_name("session-templates")
    }) {
        add_warning(
            warnings,
            "Blocking: DataGrip session templates are present and are not applied by Taube. Review their URL and read-only overrides before connecting.",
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
            "Blocking: This data source uses a specialized PostgreSQL driver. Taube uses a direct PostgreSQL connection and does not implement that driver's authentication or proxy behavior.",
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
            "Blocking: This JDBC URL has multiple PostgreSQL hosts. Taube supports one host; select the intended endpoint before connecting.",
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
            "A supplied password is included in this import. Taube saves credentials separately from connection settings.",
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
        ssl_client_cert: None,
        ssl_client_key: None,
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
                "A supplied password is included in this import. Taube saves credentials separately from connection settings.",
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
