use super::{
    ImportResult, ImportedSource, SOURCE_LIMIT, SshCredentialReference, SshImportState,
    add_warning, child_raw_text, child_text, document,
};
use crate::ssh::{SshAuth, SshConfig};
use roxmltree::Node;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

#[derive(Clone)]
pub(super) struct SshRecord {
    config: SshConfig,
    credential_reference: Option<SshCredentialReference>,
    warnings: Vec<String>,
    use_openssh: bool,
    port_explicit: bool,
}

pub(super) type SshRecords = BTreeMap<String, SshRecord>;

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

pub(super) fn ssh_records(text: &str, source_path: Option<&str>) -> Result<SshRecords, String> {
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

pub(super) fn apply_ssh(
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

pub(super) fn apply_ssh_document(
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
