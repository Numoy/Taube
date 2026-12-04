use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const FILE_LIMIT: usize = 2 * 1024 * 1024;
const TOTAL_LIMIT: usize = 32 * 1024 * 1024;
const FILE_COUNT_LIMIT: usize = 5000;
const ENTRY_LIMIT: usize = 50_000;
const DIRECTORY_ENTRY_LIMIT: usize = 10_000;
const DEPTH_LIMIT: usize = 64;
const CONFIG_LIMIT: usize = 1024 * 1024;
const ROOT_LIMIT: usize = 32;
const WARNING_LIMIT: usize = 100;
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSqlFile {
    pub path: String,
    pub name: String,
    pub sql: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSqlRead {
    pub project_id: String,
    #[serde(flatten)]
    pub file: ProjectSqlFile,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSqlFiles {
    pub project_id: String,
    pub roots: Vec<String>,
    pub files: Vec<ProjectSqlFile>,
    pub aliases: BTreeMap<String, String>,
    pub warnings: Vec<String>,
    pub truncated: bool,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    version: u32,
    projects: BTreeMap<String, Vec<String>>,
}
#[derive(Default)]
pub struct ProjectSqlFolders {
    lock: Mutex<()>,
}
fn text_path(path: &Path) -> Result<String, String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| "SQL folder and file paths must use valid Unicode names.".into())
}
fn validate_project(project: &str) -> Result<(), String> {
    if project.is_empty() || project.len() > 512 || project.chars().any(char::is_control) {
        Err("Open a valid project before reading SQL folders.".into())
    } else {
        Ok(())
    }
}
fn load(path: &Path) -> Result<Config, String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Config {
                version: 1,
                ..Default::default()
            });
        }
        Err(_) => return Err("SQL folder settings could not be inspected.".into()),
    };
    if !metadata.is_file() || metadata.len() > CONFIG_LIMIT as u64 {
        return Err("SQL folder settings are invalid or oversized.".into());
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| "SQL folder settings could not be opened.")?
        .take(CONFIG_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "SQL folder settings could not be read.")?;
    if bytes.len() > CONFIG_LIMIT {
        return Err("SQL folder settings are oversized.".into());
    }
    let config: Config =
        serde_json::from_slice(&bytes).map_err(|_| "SQL folder settings are invalid.")?;
    if config.version != 1
        || config.projects.len() > 1024
        || config.projects.iter().any(|(project, roots)| {
            validate_project(project).is_err()
                || roots.len() > ROOT_LIMIT
                || roots.iter().any(|root| {
                    root.len() > 16_384 || !Path::new(root).is_absolute() || root.contains('\0')
                })
        })
    {
        return Err("SQL folder settings are invalid or oversized.".into());
    }
    Ok(config)
}
fn save(path: &Path, config: &Config) -> Result<(), String> {
    if config.projects.len() > 1024 {
        return Err("SQL folder settings contain too many projects.".into());
    }
    let bytes = serde_json::to_vec_pretty(config)
        .map_err(|_| "SQL folder settings could not be encoded.")?;
    if bytes.len() > CONFIG_LIMIT {
        return Err("SQL folder settings exceed their storage limit.".into());
    }
    let parent = path
        .parent()
        .ok_or("SQL folder settings require a parent directory.")?;
    fs::create_dir_all(parent)
        .map_err(|_| "SQL folder settings directory could not be created.")?;
    if fs::symlink_metadata(path).is_ok_and(|metadata| !metadata.is_file()) {
        return Err("SQL folder settings must be a regular file.".into());
    }
    let mut staging = tempfile::Builder::new();
    staging.prefix(".sql-folders-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        staging.permissions(fs::Permissions::from_mode(0o600));
    }
    let mut temporary = staging
        .tempfile_in(parent)
        .map_err(|_| "Temporary SQL folder settings could not be created.")?;
    temporary
        .as_file_mut()
        .write_all(&bytes)
        .map_err(|_| "SQL folder settings could not be written.")?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|_| "SQL folder settings could not be synchronized.")?;
    temporary
        .persist(path)
        .map(|_| ())
        .map_err(|_| "SQL folder settings could not be saved.".into())
}
fn usable_root(root: &Path) -> Result<PathBuf, String> {
    let metadata = fs::symlink_metadata(root)
        .map_err(|_| format!("SQL folder is missing or inaccessible: {}", root.display()))?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(format!(
            "SQL folder is not a regular directory: {}",
            root.display()
        ));
    }
    let canonical = root
        .canonicalize()
        .map_err(|_| format!("SQL folder could not be resolved: {}", root.display()))?;
    if canonical != root {
        return Err(format!(
            "SQL folder identity changed; remove and add it again: {}",
            root.display()
        ));
    }
    Ok(canonical)
}
fn extension(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case("sql"))
}
fn excluded(path: &Path) -> bool {
    path.file_name()
        .and_then(|value| value.to_str())
        .is_some_and(|value| {
            [".git", "node_modules", "target", ".idea", ".birdsql"].contains(&value)
        })
}
fn verify(path: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if !path.is_absolute() || !extension(path) {
        return Err("Select an absolute .sql file inside a configured project folder.".into());
    }
    let metadata = fs::symlink_metadata(path)
        .map_err(|_| "The project SQL file is missing or inaccessible.")?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("The project SQL file must be a regular file, not a symbolic link.".into());
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| "The project SQL file could not be resolved.")?;
    let root = roots
        .iter()
        .find(|root| canonical.starts_with(root))
        .ok_or("The SQL file is outside this project's configured folders.")?;
    let mut current = root.clone();
    for component in canonical
        .strip_prefix(root)
        .map_err(|_| "The SQL file is outside its project folder.")?
        .components()
    {
        current.push(component);
        let metadata = fs::symlink_metadata(&current)
            .map_err(|_| "The project SQL path changed while reading.")?;
        if metadata.file_type().is_symlink() {
            return Err("Symbolic links are excluded from project SQL folders.".into());
        }
        if current != canonical && excluded(&current) {
            return Err("This SQL path is in an excluded project directory.".into());
        }
    }
    Ok(canonical)
}
fn read_file(path: &Path, roots: &[PathBuf]) -> Result<ProjectSqlFile, String> {
    let canonical = verify(path, roots)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x100 | 0x4);
    }
    #[cfg(all(
        any(target_os = "linux", target_os = "android"),
        target_arch = "aarch64"
    ))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x10000 | 0x800);
    }
    #[cfg(all(
        any(target_os = "linux", target_os = "android"),
        not(target_arch = "aarch64")
    ))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x20000 | 0x800);
    }
    let file = options
        .open(&canonical)
        .map_err(|_| "The project SQL file could not be opened safely.")?;
    let metadata = file
        .metadata()
        .map_err(|_| "The project SQL file could not be inspected.")?;
    if !metadata.is_file() || metadata.len() > FILE_LIMIT as u64 {
        return Err("Project SQL files must be regular files of 2 MiB or smaller.".into());
    }
    if verify(&canonical, roots)? != canonical {
        return Err("The project SQL path changed while opening.".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let current = fs::symlink_metadata(&canonical)
            .map_err(|_| "The project SQL file changed while opening.")?;
        if current.dev() != metadata.dev() || current.ino() != metadata.ino() {
            return Err("The project SQL file changed while opening.".into());
        }
    }
    let mut bytes = Vec::new();
    file.take(FILE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The project SQL file could not be read.")?;
    if bytes.len() > FILE_LIMIT {
        return Err("Project SQL files must be 2 MiB or smaller.".into());
    }
    let sql =
        String::from_utf8(bytes).map_err(|_| "Project SQL files must use UTF-8 text encoding.")?;
    let sql = sql.strip_prefix('\u{feff}').unwrap_or(&sql).to_owned();
    if sql.contains('\0') {
        return Err("Project SQL files must be UTF-8 SQL text without NUL characters.".into());
    }
    Ok(ProjectSqlFile {
        path: text_path(&canonical)?,
        name: canonical
            .file_name()
            .and_then(|value| value.to_str())
            .ok_or("The project SQL file requires a Unicode file name.")?
            .into(),
        sql,
    })
}
fn warn(snapshot: &mut ProjectSqlFiles, message: String) {
    if snapshot.warnings.len() < WARNING_LIMIT {
        snapshot.warnings.push(message);
    } else if snapshot.warnings.len() == WARNING_LIMIT {
        snapshot
            .warnings
            .push("Additional project SQL folder warnings were omitted.".into());
    }
}
fn scan(project: &str, configured: Vec<String>, open_paths: &[String]) -> ProjectSqlFiles {
    let mut snapshot = ProjectSqlFiles {
        project_id: project.into(),
        roots: configured.clone(),
        files: Vec::new(),
        aliases: BTreeMap::new(),
        warnings: Vec::new(),
        truncated: false,
    };
    let mut roots = Vec::new();
    for root in configured {
        match usable_root(Path::new(&root)) {
            Ok(root) => {
                if !excluded(&root) {
                    roots.push(root);
                } else {
                    warn(
                        &mut snapshot,
                        format!("Excluded SQL folder: {}", root.display()),
                    );
                }
            }
            Err(error) => warn(&mut snapshot, error),
        }
    }
    let mut stack = roots
        .iter()
        .rev()
        .map(|root| (root.clone(), 0))
        .collect::<Vec<_>>();
    let mut visited = BTreeSet::new();
    let mut seen = BTreeSet::new();
    let mut entries = 0;
    let mut bytes = 0;
    'scan: while let Some((directory, depth)) = stack.pop() {
        if depth > DEPTH_LIMIT {
            snapshot.truncated = true;
            warn(
                &mut snapshot,
                format!(
                    "SQL folder nesting exceeded {DEPTH_LIMIT} levels: {}",
                    directory.display()
                ),
            );
            continue;
        }
        if !visited.insert(directory.clone()) {
            continue;
        }
        if usable_root(&directory).is_err() || !roots.iter().any(|root| directory.starts_with(root))
        {
            warn(
                &mut snapshot,
                format!(
                    "Skipped changed or inaccessible SQL directory: {}",
                    directory.display()
                ),
            );
            continue;
        }
        let listing = match fs::read_dir(&directory) {
            Ok(listing) => listing,
            Err(_) => {
                warn(
                    &mut snapshot,
                    format!("SQL folder could not be read: {}", directory.display()),
                );
                continue;
            }
        };
        let mut paths = Vec::new();
        for entry in listing {
            entries += 1;
            if entries > ENTRY_LIMIT || paths.len() >= DIRECTORY_ENTRY_LIMIT {
                snapshot.truncated = true;
                warn(
                    &mut snapshot,
                    format!(
                        "Project SQL traversal reached its {ENTRY_LIMIT}-entry or {DIRECTORY_ENTRY_LIMIT}-entries-per-folder limit."
                    ),
                );
                if entries > ENTRY_LIMIT {
                    break 'scan;
                }
                break;
            }
            match entry {
                Ok(entry) => paths.push(entry.path()),
                Err(_) => warn(
                    &mut snapshot,
                    format!("An entry could not be read in {}", directory.display()),
                ),
            }
        }
        paths.sort();
        let mut directories = Vec::new();
        for path in paths {
            let metadata = match fs::symlink_metadata(&path) {
                Ok(metadata) => metadata,
                Err(_) => {
                    warn(
                        &mut snapshot,
                        format!("SQL entry is missing or inaccessible: {}", path.display()),
                    );
                    continue;
                }
            };
            if metadata.file_type().is_symlink() {
                warn(
                    &mut snapshot,
                    format!("Skipped symbolic link: {}", path.display()),
                );
                continue;
            }
            if metadata.is_dir() {
                if !excluded(&path) {
                    directories.push(path);
                }
                continue;
            }
            if !metadata.is_file() || !extension(&path) {
                continue;
            }
            match read_file(&path, &roots) {
                Ok(file) => {
                    if !seen.insert(file.path.clone()) {
                        continue;
                    }
                    if snapshot.files.len() >= FILE_COUNT_LIMIT
                        || bytes + file.sql.len() > TOTAL_LIMIT
                    {
                        snapshot.truncated = true;
                        warn(
                            &mut snapshot,
                            format!(
                                "Project SQL search reached its {FILE_COUNT_LIMIT}-file or 32 MiB SQL-text limit."
                            ),
                        );
                        break 'scan;
                    }
                    bytes += file.sql.len();
                    snapshot.files.push(file);
                }
                Err(error) => warn(&mut snapshot, format!("{}: {error}", path.display())),
            }
        }
        for directory in directories.into_iter().rev() {
            stack.push((directory, depth + 1));
        }
    }
    snapshot
        .files
        .sort_by(|first, second| first.path.cmp(&second.path));
    let known = snapshot
        .files
        .iter()
        .map(|file| (PathBuf::from(&file.path), file.path.clone()))
        .collect::<BTreeMap<_, _>>();
    for input in open_paths.iter().take(FILE_COUNT_LIMIT) {
        if let Ok(canonical) = Path::new(input).canonicalize()
            && let Some(path) = known.get(&canonical)
        {
            snapshot.aliases.insert(input.clone(), path.clone());
        }
    }
    snapshot
}
impl ProjectSqlFolders {
    pub fn snapshot(
        &self,
        path: &Path,
        project: &str,
        open_paths: &[String],
    ) -> Result<ProjectSqlFiles, String> {
        validate_project(project)?;
        if open_paths.len() > FILE_COUNT_LIMIT
            || open_paths
                .iter()
                .any(|path| path.len() > 16_384 || path.contains('\0'))
        {
            return Err("Too many or oversized open SQL paths were supplied.".into());
        }
        let roots = {
            let _lock = self
                .lock
                .lock()
                .map_err(|_| "Project SQL folders are unavailable.")?;
            let config = load(path)?;
            config.projects.get(project).cloned().unwrap_or_default()
        };
        Ok(scan(project, roots, open_paths))
    }
    pub fn add(&self, path: &Path, project: &str, root: &Path) -> Result<ProjectSqlFiles, String> {
        validate_project(project)?;
        if !root.is_absolute() {
            return Err("Choose an absolute project SQL folder.".into());
        }
        let metadata =
            fs::symlink_metadata(root).map_err(|_| "The selected SQL folder is unavailable.")?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("Choose a regular SQL folder, not a symbolic link.".into());
        }
        let canonical = root
            .canonicalize()
            .map_err(|_| "The selected SQL folder could not be resolved.")?;
        if excluded(&canonical) {
            return Err("This directory is excluded from project SQL folders.".into());
        }
        let root = text_path(&canonical)?;
        let roots = {
            let _lock = self
                .lock
                .lock()
                .map_err(|_| "Project SQL folders are unavailable.")?;
            let mut config = load(path)?;
            let roots = config.projects.entry(project.into()).or_default();
            if !roots.contains(&root) {
                if roots.len() >= ROOT_LIMIT {
                    return Err(format!(
                        "A project can contain at most {ROOT_LIMIT} SQL folders."
                    ));
                }
                roots.push(root);
                roots.sort();
            }
            let roots = roots.clone();
            save(path, &config)?;
            roots
        };
        Ok(scan(project, roots, &[]))
    }
    pub fn remove(
        &self,
        path: &Path,
        project: &str,
        root: &str,
    ) -> Result<ProjectSqlFiles, String> {
        validate_project(project)?;
        let roots = {
            let _lock = self
                .lock
                .lock()
                .map_err(|_| "Project SQL folders are unavailable.")?;
            let mut config = load(path)?;
            let roots = config.projects.entry(project.into()).or_default();
            roots.retain(|candidate| candidate != root);
            let roots = roots.clone();
            save(path, &config)?;
            roots
        };
        Ok(scan(project, roots, &[]))
    }
    pub fn remove_project(&self, path: &Path, project: &str) -> Result<(), String> {
        validate_project(project)?;
        let _lock = self
            .lock
            .lock()
            .map_err(|_| "Project SQL folders are unavailable.")?;
        let mut config = load(path)?;
        if config.projects.remove(project).is_some() {
            save(path, &config)?;
        }
        Ok(())
    }
    pub fn allows_sql_write(
        &self,
        path: &Path,
        project: &str,
        file: &Path,
    ) -> Result<bool, String> {
        if !file.is_absolute() || !extension(file) {
            return Ok(false);
        }
        validate_project(project)?;
        let roots = {
            let _lock = self
                .lock
                .lock()
                .map_err(|_| "Project SQL folders are unavailable.")?;
            load(path)?
                .projects
                .get(project)
                .cloned()
                .unwrap_or_default()
        };
        let usable = roots
            .into_iter()
            .filter_map(|root| usable_root(Path::new(&root)).ok())
            .filter(|root| !excluded(root))
            .collect::<Vec<_>>();
        let Some(parent) = file.parent() else {
            return Ok(false);
        };
        let Ok(canonical_parent) = parent.canonicalize() else {
            return Ok(false);
        };
        let Some(root) = usable
            .iter()
            .find(|root| canonical_parent.starts_with(root))
        else {
            return Ok(false);
        };
        let mut current = root.clone();
        let Ok(relative) = canonical_parent.strip_prefix(root) else {
            return Ok(false);
        };
        for component in relative.components() {
            current.push(component);
            let Ok(metadata) = fs::symlink_metadata(&current) else {
                return Ok(false);
            };
            if metadata.file_type().is_symlink() || excluded(&current) {
                return Ok(false);
            }
        }
        if let Ok(metadata) = fs::symlink_metadata(file)
            && (metadata.file_type().is_symlink() || !metadata.is_file())
        {
            return Ok(false);
        }
        Ok(true)
    }
    pub fn read(&self, path: &Path, project: &str, file: &Path) -> Result<ProjectSqlRead, String> {
        validate_project(project)?;
        let roots = {
            let _lock = self
                .lock
                .lock()
                .map_err(|_| "Project SQL folders are unavailable.")?;
            load(path)?
                .projects
                .get(project)
                .cloned()
                .unwrap_or_default()
        }
        .into_iter()
        .filter_map(|root| usable_root(Path::new(&root)).ok())
        .filter(|root| !excluded(root))
        .collect::<Vec<_>>();
        let file = read_file(file, &roots)?;
        Ok(ProjectSqlRead {
            project_id: project.into(),
            file,
        })
    }
}
