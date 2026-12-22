use crate::database::{ConnectionConfig, ConnectionEnvironment, TlsMode};
use crate::datagrip::{ImportResult, ImportedSource, SshImportState};
use crate::ssh::{SshAuth, SshConfig};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

const IMPORT_FILE_LIMIT: u64 = 10 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ExternalClientFormat {
    Tableplus,
    Dbeaver,
    Pgadmin,
    Pgpass,
    Pgservice,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalPostgresDiscovery {
    pub label: String,
    pub source: String,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub user: String,
}

fn current_user() -> String {
    std::env::var("USER")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "postgres".into())
}

pub fn discover_local_postgres() -> Vec<LocalPostgresDiscovery> {
    let home = std::env::home_dir();
    let pgservice = std::env::var_os("PGSERVICEFILE").map(PathBuf::from);
    discover_local_postgres_in(
        home.as_deref(),
        &[Path::new("/tmp"), Path::new("/private/tmp")],
        &[Path::new("/opt/homebrew/var"), Path::new("/usr/local/var")],
        pgservice,
    )
}

fn discover_local_postgres_in(
    home: Option<&Path>,
    socket_dirs: &[&Path],
    brew_dirs: &[&Path],
    pgservice_override: Option<PathBuf>,
) -> Vec<LocalPostgresDiscovery> {
    let mut found = Vec::new();
    let mut seen = BTreeSet::new();
    let default_user = current_user();
    let mut push = |item: LocalPostgresDiscovery| {
        let key = (
            item.host.clone(),
            item.port,
            item.database.clone(),
            item.user.clone(),
        );
        if seen.insert(key) {
            found.push(item);
        }
    };

    for dir in socket_dirs {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        let dir_label = dir.to_string_lossy().into_owned();
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            let Some(port_str) = name.strip_prefix(".s.PGSQL.") else {
                continue;
            };
            if port_str.contains('.') {
                continue;
            }
            let Ok(port) = port_str.parse::<u16>() else {
                continue;
            };
            if port == 0 {
                continue;
            }
            push(LocalPostgresDiscovery {
                label: format!("Local Unix socket ({dir_label}, port {port})"),
                source: "socket".into(),
                host: dir_label.clone(),
                port,
                database: "postgres".into(),
                user: default_user.clone(),
            });
        }
    }

    if let Some(home) = home {
        let pg_app_dir = home.join("Library/Application Support/Postgres");
        if let Ok(entries) = std::fs::read_dir(&pg_app_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if let Some(version) = name.strip_prefix("var-") {
                    let port = read_postmaster_port(&entry.path()).unwrap_or(5432);
                    push(LocalPostgresDiscovery {
                        label: format!("Postgres.app {version} (localhost:{port})"),
                        source: "postgres-app".into(),
                        host: "localhost".into(),
                        port,
                        database: "postgres".into(),
                        user: default_user.clone(),
                    });
                }
            }
        }

        let pgpass = home.join(".pgpass");
        if let Ok(content) = read_bounded(&pgpass)
            && let Ok(parsed) = parse_pgpass(&content, None)
        {
            for source in parsed.sources {
                push(LocalPostgresDiscovery {
                    label: format!("~/.pgpass · {}", source.config.name),
                    source: "pgpass".into(),
                    host: source.config.host,
                    port: source.config.port,
                    database: source.config.database,
                    user: source.config.user,
                });
            }
        }

        let pgservice = pgservice_override.unwrap_or_else(|| home.join(".pg_service.conf"));
        if let Ok(content) = read_bounded(&pgservice)
            && let Ok(parsed) = parse_pgservice(&content, None)
        {
            for source in parsed.sources {
                push(LocalPostgresDiscovery {
                    label: format!("pg_service · {}", source.config.name),
                    source: "pg-service".into(),
                    host: source.config.host,
                    port: source.config.port,
                    database: source.config.database,
                    user: source.config.user,
                });
            }
        }
    }

    for brew_var in brew_dirs {
        let Ok(entries) = std::fs::read_dir(brew_var) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == "postgres" || name.starts_with("postgresql") {
                let port = read_postmaster_port(&entry.path()).unwrap_or(5432);
                push(LocalPostgresDiscovery {
                    label: format!("Homebrew {name} (localhost:{port})"),
                    source: "homebrew".into(),
                    host: "localhost".into(),
                    port,
                    database: "postgres".into(),
                    user: default_user.clone(),
                });
            }
        }
    }

    found
}

fn read_postmaster_port(data_dir: &Path) -> Option<u16> {
    let pid_file = std::fs::read_to_string(data_dir.join("postmaster.pid")).ok()?;
    pid_file.lines().nth(3)?.trim().parse::<u16>().ok()
}

fn read_bounded(path: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|error| error.to_string())?;
    if !meta.is_file() || meta.len() > IMPORT_FILE_LIMIT {
        return Err("Select a regular configuration file up to 10 MiB.".into());
    }
    std::fs::read_to_string(path).map_err(|error| error.to_string())
}

pub fn import_client_file(
    format: ExternalClientFormat,
    path: &Path,
) -> Result<ImportResult, String> {
    let content = read_bounded(path)?;
    parse_client_import(format, &content, Some(&path.to_string_lossy()))
}

pub fn parse_client_import(
    format: ExternalClientFormat,
    content: &str,
    source_path: Option<&str>,
) -> Result<ImportResult, String> {
    if content.len() as u64 > IMPORT_FILE_LIMIT {
        return Err("Configuration content exceeds the 10 MiB limit.".into());
    }
    match format {
        ExternalClientFormat::Tableplus => parse_tableplus_plist(content, source_path),
        ExternalClientFormat::Dbeaver => parse_dbeaver_json(content, source_path),
        ExternalClientFormat::Pgadmin => parse_pgadmin_json(content, source_path),
        ExternalClientFormat::Pgpass => parse_pgpass(content, source_path),
        ExternalClientFormat::Pgservice => parse_pgservice(content, source_path),
    }
}

fn map_ssl_mode(value: Option<&str>, host: &str) -> TlsMode {
    match value.map(|v| v.trim().to_ascii_lowercase()).as_deref() {
        Some("disable" | "off" | "false" | "0" | "none") => TlsMode::Disable,
        Some("prefer" | "allow") => TlsMode::Prefer,
        Some("require" | "on" | "true" | "1" | "required") => TlsMode::Require,
        Some("verify-ca" | "verifyca") => TlsMode::VerifyCa,
        Some("verify-full" | "verify" | "full") => TlsMode::Verify,
        _ => {
            if matches!(host, "localhost" | "127.0.0.1" | "::1") || host.starts_with('/') {
                TlsMode::Disable
            } else {
                TlsMode::Prefer
            }
        }
    }
}

fn map_environment(value: Option<&str>) -> Option<ConnectionEnvironment> {
    match value.map(|v| v.trim().to_ascii_lowercase()).as_deref() {
        Some("production" | "prod") => Some(ConnectionEnvironment::Production),
        Some("staging" | "stage") => Some(ConnectionEnvironment::Staging),
        Some("development" | "dev" | "local") => Some(ConnectionEnvironment::Development),
        _ => None,
    }
}

fn build_imported_source(
    prefix: &str,
    index: usize,
    raw_id: Option<&str>,
    config: ConnectionConfig,
    source_path: Option<&str>,
    warnings: Vec<String>,
) -> ImportedSource {
    let id = raw_id
        .filter(|value| !value.trim().is_empty())
        .map(|value| format!("{prefix}:{value}"))
        .unwrap_or_else(|| format!("{prefix}:entry-{index}"));
    ImportedSource {
        id,
        ssh_import_state: config.ssh.as_ref().map(|ssh| {
            if ssh.enabled {
                SshImportState::Configured
            } else {
                SshImportState::Disabled
            }
        }),
        ssh_credential_reference: None,
        config,
        source_path: source_path.map(str::to_owned),
        source_id: raw_id.map(str::to_owned),
        warnings,
        requires_password: true,
    }
}

fn parse_tableplus_plist(content: &str, source_path: Option<&str>) -> Result<ImportResult, String> {
    let document = roxmltree::Document::parse(content)
        .map_err(|_| "TablePlus Connections.plist must be valid XML plist data.".to_string())?;
    let mut sources = Vec::new();
    let mut warnings = Vec::new();
    for (index, dict) in document
        .descendants()
        .filter(|node| node.has_tag_name("dict"))
        .enumerate()
    {
        let map = plist_dict_strings(dict);
        let Some(driver) = map.get("Driver") else {
            continue;
        };
        if !driver.to_ascii_lowercase().contains("postgres") {
            continue;
        }
        let host = map
            .get("ServerAddress")
            .cloned()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "localhost".into());
        let port = map
            .get("ServerPort")
            .and_then(|v| v.trim().parse::<u16>().ok())
            .filter(|p| *p > 0)
            .unwrap_or(5432);
        let database = map
            .get("DatabaseName")
            .cloned()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "postgres".into());
        let user = map
            .get("DatabaseUser")
            .cloned()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(current_user);
        let name = map
            .get("ConnectionName")
            .cloned()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| format!("{host}/{database}"));
        let env = map_environment(
            map.get("Enviroment")
                .or_else(|| map.get("Environment"))
                .map(String::as_str),
        );
        let ssh_enabled = map
            .get("isOverSSH")
            .is_some_and(|v| v == "1" || v == "true");
        let ssh = if ssh_enabled {
            Some(SshConfig {
                enabled: true,
                host: map.get("sshAddress").cloned().unwrap_or_default(),
                port: map
                    .get("sshPort")
                    .and_then(|v| v.parse::<u16>().ok())
                    .filter(|p| *p > 0)
                    .unwrap_or(22),
                user: map.get("sshUser").cloned().unwrap_or_default(),
                auth: SshAuth::Agent,
                private_key: None,
                agent_socket_path: None,
                password: String::new(),
                passphrase: String::new(),
                known_hosts_path: None,
                host_key_fingerprint: None,
            })
        } else {
            None
        };
        let tls = map_ssl_mode(map.get("TlsKeyName").map(String::as_str), &host);
        let read_only = matches!(env, Some(ConnectionEnvironment::Production));
        let mut item_warnings = Vec::new();
        if ssh_enabled {
            item_warnings.push("Verify SSH authentication settings before connecting.".into());
        }
        let config = ConnectionConfig {
            read_only,
            mcp_access: false,
            environment: env,
            name,
            host,
            port,
            database,
            user,
            password: String::new(),
            tls,
            channel_binding: None,
            search_path: None,
            ssl_root_cert: None,
            ssl_client_cert: None,
            ssl_client_key: None,
            ssh,
            credential_sources: None,
        };
        sources.push(build_imported_source(
            "tableplus",
            index,
            map.get("ID").map(String::as_str),
            config,
            source_path,
            item_warnings,
        ));
    }
    if sources.is_empty() {
        warnings.push("No PostgreSQL connections were found in the TablePlus plist.".into());
    }
    Ok(ImportResult { sources, warnings })
}

fn plist_dict_strings(dict: roxmltree::Node<'_, '_>) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let children: Vec<_> = dict.children().filter(|node| node.is_element()).collect();
    let mut idx = 0;
    while idx + 1 < children.len() {
        if children[idx].has_tag_name("key") {
            let key = children[idx].text().unwrap_or("").trim().to_owned();
            let value_node = children[idx + 1];
            let value = match value_node.tag_name().name() {
                "true" => "true".into(),
                "false" => "false".into(),
                _ => value_node.text().unwrap_or("").trim().to_owned(),
            };
            map.insert(key, value);
            idx += 2;
        } else {
            idx += 1;
        }
    }
    map
}

fn parse_dbeaver_json(content: &str, source_path: Option<&str>) -> Result<ImportResult, String> {
    let value: serde_json::Value = serde_json::from_str(content)
        .map_err(|_| "DBeaver data-sources.json must be valid JSON.".to_string())?;
    let Some(connections) = value
        .get("connections")
        .and_then(serde_json::Value::as_object)
    else {
        return Err(
            "Expected a top-level \"connections\" object in DBeaver data-sources.json.".into(),
        );
    };
    let mut sources = Vec::new();
    let mut warnings = Vec::new();
    for (index, (id, entry)) in connections.iter().enumerate() {
        let provider = entry.get("provider").and_then(|v| v.as_str()).unwrap_or("");
        let driver = entry.get("driver").and_then(|v| v.as_str()).unwrap_or("");
        if !provider.to_ascii_lowercase().contains("postgres")
            && !driver.to_ascii_lowercase().contains("postgres")
        {
            continue;
        }
        let cfg = entry.get("configuration").unwrap_or(entry);
        let host = cfg
            .get("host")
            .and_then(|v| v.as_str())
            .filter(|v| !v.trim().is_empty())
            .unwrap_or("localhost")
            .to_owned();
        let port = cfg
            .get("port")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
            })
            .and_then(|p| u16::try_from(p).ok())
            .filter(|p| *p > 0)
            .unwrap_or(5432);
        let database = cfg
            .get("database")
            .and_then(|v| v.as_str())
            .filter(|v| !v.trim().is_empty())
            .unwrap_or("postgres")
            .to_owned();
        let user = cfg
            .get("user")
            .and_then(|v| v.as_str())
            .filter(|v| !v.trim().is_empty())
            .map(str::to_owned)
            .unwrap_or_else(current_user);
        let name = entry
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|v| !v.trim().is_empty())
            .unwrap_or(&database)
            .to_owned();
        let ssl_mode = cfg
            .get("properties")
            .and_then(|p| p.get("sslmode"))
            .and_then(|v| v.as_str());
        let ssh_handler = cfg
            .get("handlers")
            .and_then(|h| h.get("ssh_tunnel"))
            .filter(|h| h.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false));
        let ssh = ssh_handler.map(|handler| {
            let props = handler.get("properties").unwrap_or(handler);
            SshConfig {
                enabled: true,
                host: props
                    .get("host")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_owned(),
                port: props
                    .get("port")
                    .and_then(|v| {
                        v.as_u64()
                            .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
                    })
                    .and_then(|p| u16::try_from(p).ok())
                    .filter(|p| *p > 0)
                    .unwrap_or(22),
                user: props
                    .get("user")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_owned(),
                auth: SshAuth::Agent,
                private_key: None,
                agent_socket_path: None,
                password: String::new(),
                passphrase: String::new(),
                known_hosts_path: None,
                host_key_fingerprint: None,
            }
        });
        let tls = map_ssl_mode(ssl_mode, &host);
        let env = map_environment(entry.get("type").and_then(|v| v.as_str()));
        let config = ConnectionConfig {
            read_only: matches!(env, Some(ConnectionEnvironment::Production)),
            mcp_access: false,
            environment: env,
            name,
            host,
            port,
            database,
            user,
            password: String::new(),
            tls,
            channel_binding: None,
            search_path: None,
            ssl_root_cert: None,
            ssl_client_cert: None,
            ssl_client_key: None,
            ssh,
            credential_sources: None,
        };
        sources.push(build_imported_source(
            "dbeaver",
            index,
            Some(id.as_str()),
            config,
            source_path,
            Vec::new(),
        ));
    }
    if sources.is_empty() {
        warnings.push("No PostgreSQL connections were found in the DBeaver file.".into());
    }
    Ok(ImportResult { sources, warnings })
}

fn parse_pgadmin_json(content: &str, source_path: Option<&str>) -> Result<ImportResult, String> {
    let value: serde_json::Value = serde_json::from_str(content)
        .map_err(|_| "pgAdmin servers.json must be valid JSON.".to_string())?;
    let Some(servers) = value.get("Servers").and_then(serde_json::Value::as_object) else {
        return Err("Expected a top-level \"Servers\" object in pgAdmin servers.json.".into());
    };
    let mut sources = Vec::new();
    let mut warnings = Vec::new();
    for (index, (id, entry)) in servers.iter().enumerate() {
        let host = entry
            .get("Host")
            .and_then(|v| v.as_str())
            .filter(|v| !v.trim().is_empty())
            .unwrap_or("localhost")
            .to_owned();
        let port = entry
            .get("Port")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
            })
            .and_then(|p| u16::try_from(p).ok())
            .filter(|p| *p > 0)
            .unwrap_or(5432);
        let database = entry
            .get("MaintenanceDB")
            .and_then(|v| v.as_str())
            .filter(|v| !v.trim().is_empty())
            .unwrap_or("postgres")
            .to_owned();
        let user = entry
            .get("Username")
            .and_then(|v| v.as_str())
            .filter(|v| !v.trim().is_empty())
            .map(str::to_owned)
            .unwrap_or_else(current_user);
        let name = entry
            .get("Name")
            .and_then(|v| v.as_str())
            .filter(|v| !v.trim().is_empty())
            .unwrap_or(&database)
            .to_owned();
        let ssl_mode = entry
            .get("SSLMode")
            .or_else(|| {
                entry
                    .get("ConnectionParameters")
                    .and_then(|p| p.get("sslmode"))
            })
            .and_then(|v| v.as_str());
        let use_ssh = entry
            .get("UseSSHTunnel")
            .and_then(|v| v.as_u64().map(|n| n != 0).or_else(|| v.as_bool()))
            .unwrap_or(false);
        let ssh = if use_ssh {
            Some(SshConfig {
                enabled: true,
                host: entry
                    .get("TunnelHost")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_owned(),
                port: entry
                    .get("TunnelPort")
                    .and_then(|v| v.as_u64())
                    .and_then(|p| u16::try_from(p).ok())
                    .filter(|p| *p > 0)
                    .unwrap_or(22),
                user: entry
                    .get("TunnelUsername")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_owned(),
                auth: SshAuth::Agent,
                private_key: None,
                agent_socket_path: None,
                password: String::new(),
                passphrase: String::new(),
                known_hosts_path: None,
                host_key_fingerprint: None,
            })
        } else {
            None
        };
        let tls = map_ssl_mode(ssl_mode, &host);
        let config = ConnectionConfig {
            read_only: false,
            mcp_access: false,
            environment: None,
            name,
            host,
            port,
            database,
            user,
            password: String::new(),
            tls,
            channel_binding: None,
            search_path: None,
            ssl_root_cert: None,
            ssl_client_cert: None,
            ssl_client_key: None,
            ssh,
            credential_sources: None,
        };
        sources.push(build_imported_source(
            "pgadmin",
            index,
            Some(id.as_str()),
            config,
            source_path,
            Vec::new(),
        ));
    }
    if sources.is_empty() {
        warnings.push("No PostgreSQL servers were found in pgAdmin servers.json.".into());
    }
    Ok(ImportResult { sources, warnings })
}

fn split_pgpass_fields(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut escaped = false;
    for ch in line.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == ':' {
            fields.push(std::mem::take(&mut current));
        } else {
            current.push(ch);
        }
    }
    fields.push(current);
    fields
}

fn parse_pgpass(content: &str, source_path: Option<&str>) -> Result<ImportResult, String> {
    let mut sources = Vec::new();
    let mut warnings = Vec::new();
    for (index, raw_line) in content.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let fields = split_pgpass_fields(line);
        if fields.len() < 4 {
            continue;
        }
        let host = if fields[0].is_empty() || fields[0] == "*" {
            "localhost".to_owned()
        } else {
            fields[0].clone()
        };
        let port = if fields[1] == "*" {
            5432
        } else {
            fields[1].parse::<u16>().unwrap_or(5432).max(1)
        };
        let database = if fields[2].is_empty() || fields[2] == "*" {
            "postgres".to_owned()
        } else {
            fields[2].clone()
        };
        let user = if fields[3].is_empty() || fields[3] == "*" {
            current_user()
        } else {
            fields[3].clone()
        };
        let tls = map_ssl_mode(None, &host);
        let config = ConnectionConfig {
            read_only: false,
            mcp_access: false,
            environment: None,
            name: format!("{database} ({host})"),
            host,
            port,
            database,
            user,
            password: String::new(),
            tls,
            channel_binding: None,
            search_path: None,
            ssl_root_cert: None,
            ssl_client_cert: None,
            ssl_client_key: None,
            ssh: None,
            credential_sources: None,
        };
        sources.push(build_imported_source(
            "pgpass",
            index,
            None,
            config,
            source_path,
            vec!["Passwords in .pgpass are not imported automatically; save in Keychain or configure a credential source.".into()],
        ));
    }
    if sources.is_empty() {
        warnings.push("No valid entries were found in .pgpass.".into());
    }
    Ok(ImportResult { sources, warnings })
}

fn parse_pgservice(content: &str, source_path: Option<&str>) -> Result<ImportResult, String> {
    let mut sections: Vec<(String, BTreeMap<String, String>)> = Vec::new();
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let name = line[1..line.len() - 1].trim().to_owned();
            if !name.is_empty() {
                sections.push((name, BTreeMap::new()));
            }
            continue;
        }
        if let Some((key, value)) = line.split_once('=')
            && let Some((_, map)) = sections.last_mut()
        {
            map.insert(key.trim().to_ascii_lowercase(), value.trim().to_owned());
        }
    }
    let mut sources = Vec::new();
    let mut warnings = Vec::new();
    for (index, (section_name, map)) in sections.into_iter().enumerate() {
        let host = map
            .get("host")
            .cloned()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "localhost".into());
        let port = map
            .get("port")
            .and_then(|v| v.parse::<u16>().ok())
            .filter(|p| *p > 0)
            .unwrap_or(5432);
        let database = map
            .get("dbname")
            .cloned()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "postgres".into());
        let user = map
            .get("user")
            .cloned()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(current_user);
        let tls = map_ssl_mode(map.get("sslmode").map(String::as_str), &host);
        let config = ConnectionConfig {
            read_only: false,
            mcp_access: false,
            environment: None,
            name: section_name.clone(),
            host,
            port,
            database,
            user,
            password: String::new(),
            tls,
            channel_binding: None,
            search_path: None,
            ssl_root_cert: map.get("sslrootcert").cloned().filter(|v| !v.is_empty()),
            ssl_client_cert: map.get("sslcert").cloned().filter(|v| !v.is_empty()),
            ssl_client_key: map.get("sslkey").cloned().filter(|v| !v.is_empty()),
            ssh: None,
            credential_sources: None,
        };
        sources.push(build_imported_source(
            "pgservice",
            index,
            Some(&section_name),
            config,
            source_path,
            Vec::new(),
        ));
    }
    if sources.is_empty() {
        warnings.push("No [service] definitions were found in pg_service.conf.".into());
    }
    Ok(ImportResult { sources, warnings })
}

#[cfg(test)]
#[path = "client_imports_tests.rs"]
mod tests;
