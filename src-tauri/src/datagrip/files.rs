use super::ssh_import::{SshRecords, apply_ssh_document, ssh_records};
use super::{
    ARCHIVE_LIMIT, ConfigurationCandidate, ENTRY_LIMIT, ImportResult, ImportedSource, SOURCE_LIMIT,
    XML_LIMIT, add_warning, document, merge_local, parse_datagrip_xml,
};
use roxmltree::Node;
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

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

pub(super) fn read_xml(path: &Path) -> Result<String, String> {
    let metadata = std::fs::metadata(path)
        .map_err(|_| "The selected DataGrip configuration could not be opened.".to_string())?;
    if !metadata.is_file() {
        return Err("The selected DataGrip configuration must be a regular file.".into());
    }
    if metadata.len() > XML_LIMIT as u64 {
        return Err("DataGrip XML exceeds the 8 MiB import limit.".into());
    }
    let file = File::open(path)
        .map_err(|_| "The selected DataGrip configuration could not be opened.".to_string())?;
    let size = file
        .metadata()
        .map_err(|_| "Could not inspect the selected file.".to_string())?;
    if !size.is_file() {
        return Err("The selected DataGrip configuration must be a regular file.".into());
    }
    if size.len() > XML_LIMIT as u64 {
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
        if entry.size() > XML_LIMIT as u64 || total.saturating_add(entry.size()) > ARCHIVE_LIMIT {
            return Err("DataGrip settings archive exceeds the expanded XML size limit.".into());
        }
        let remaining = (ARCHIVE_LIMIT - total).min(XML_LIMIT as u64);
        let mut bytes = Vec::new();
        entry
            .take(remaining + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Could not read settings archive XML.".to_string())?;
        if bytes.len() > XML_LIMIT {
            return Err("DataGrip XML exceeds the 8 MiB import limit.".into());
        }
        total = total
            .checked_add(bytes.len() as u64)
            .ok_or_else(|| "The settings archive is too large.".to_string())?;
        if total > ARCHIVE_LIMIT {
            return Err("DataGrip settings archive exceeds the expanded XML size limit.".into());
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
