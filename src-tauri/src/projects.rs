use crate::database::{ConnectionConfig, SchemaInfo};
use crate::datagrip::{ImportedSource, load_profiles, strip_profiles};
use crate::grid::{GridChange, GridRestoreSpec};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const WORKSPACE_LIMIT: usize = 32 * 1024 * 1024;
const SQL_LIMIT: usize = 2 * 1024 * 1024;
const SCHEMA_CACHE_LIMIT: usize = 8 * 1024 * 1024;
const EDITOR_RANGE_LIMIT: usize = 64;
const EDITOR_SCROLL_LIMIT: f64 = 10_000_000.0;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct EditorSelectionRange {
    pub anchor: usize,
    pub head: usize,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EditorViewState {
    pub ranges: Vec<EditorSelectionRange>,
    pub main_index: usize,
    pub scroll_top: f64,
    pub scroll_left: f64,
}

impl EditorViewState {
    fn sanitize(&mut self, sql: &str) {
        let length = sql.encode_utf16().count();
        self.ranges.truncate(EDITOR_RANGE_LIMIT);
        if self.ranges.is_empty() {
            self.ranges
                .push(EditorSelectionRange { anchor: 0, head: 0 });
        }
        for range in &mut self.ranges {
            range.anchor = range.anchor.min(length);
            range.head = range.head.min(length);
        }
        self.main_index = self.main_index.min(self.ranges.len() - 1);
        for scroll in [&mut self.scroll_top, &mut self.scroll_left] {
            *scroll = if scroll.is_finite() {
                scroll.clamp(0.0, EDITOR_SCROLL_LIMIT)
            } else {
                0.0
            };
        }
    }
}

fn deserialize_editor_view<'de, D>(deserializer: D) -> Result<Option<EditorViewState>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(value.and_then(|value| serde_json::from_value(value).ok()))
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTab {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database_session_id: Option<String>,
    pub id: String,
    pub name: String,
    pub sql: String,
    pub saved_sql: String,
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_source_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema_name: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pinned_result_recipes: Vec<PinnedResultRecipe>,
    #[serde(default)]
    pub selected_pinned_result_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_editor_view",
        skip_serializing_if = "Option::is_none"
    )]
    pub editor_view: Option<EditorViewState>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub transaction_interrupted: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recovered_edits: Vec<RecoveredGridEdits>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveredGridEdits {
    pub id: String,
    pub sql: String,
    pub schema: String,
    pub table: String,
    pub columns: Vec<String>,
    pub originals: BTreeMap<usize, Vec<serde_json::Value>>,
    pub changes: Vec<GridChange>,
}

fn validate_recovered_edits(edits: &[RecoveredGridEdits]) -> Result<usize, String> {
    let invalid = || "Recovered row edits contain invalid or oversized data.".to_string();
    if edits.len() > 128 {
        return Err(invalid());
    }
    for edit in edits {
        if !valid_id(&edit.id)
            || edit.sql.len() > SQL_LIMIT
            || edit.sql.contains('\0')
            || edit.schema.is_empty()
            || edit.schema.len() > 512
            || edit.table.is_empty()
            || edit.table.len() > 512
            || edit.columns.is_empty()
            || edit.columns.len() > 1600
            || edit.columns.iter().any(|name| name.len() > 512)
            || edit.changes.is_empty()
            || edit.changes.len() > 5000
            || edit.originals.len() > 5000
            || edit
                .originals
                .values()
                .any(|row| row.len() != edit.columns.len())
        {
            return Err(invalid());
        }
        for change in &edit.changes {
            let values = match change {
                GridChange::Update { row, values } => {
                    if !edit.originals.contains_key(row) {
                        return Err(invalid());
                    }
                    values
                }
                GridChange::Delete { row } => {
                    if !edit.originals.contains_key(row) {
                        return Err(invalid());
                    }
                    continue;
                }
                GridChange::Insert { values } => values,
            };
            if values.len() > edit.columns.len()
                || values.iter().any(|cell| cell.column >= edit.columns.len())
            {
                return Err(invalid());
            }
        }
    }
    let bytes = serde_json::to_vec(edits).map_err(|_| invalid())?.len();
    if bytes > 8 * 1024 * 1024 {
        return Err(invalid());
    }
    Ok(bytes)
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinnedResultRecipe {
    pub id: String,
    pub source_id: Option<String>,
    pub source_target: Option<String>,
    pub schema_name: Option<String>,
    pub title: Option<String>,
    pub caption: String,
    pub restore_reason: Option<String>,
    pub spec: Option<GridRestoreSpec>,
    pub sql: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_sql: Option<String>,
}

fn validate_result_recipe(recipe: &PinnedResultRecipe) -> Result<(), String> {
    if !valid_id(&recipe.id)
        || recipe.sql.len() > SQL_LIMIT
        || recipe.sql.contains('\0')
        || recipe
            .original_sql
            .as_ref()
            .is_some_and(|sql| sql.is_empty() || sql.len() > SQL_LIMIT || sql.contains('\0'))
        || recipe.caption.is_empty()
        || recipe.caption.len() > 1024
        || recipe.caption.contains('\0')
        || recipe.source_id.as_ref().is_some_and(|id| !valid_id(id))
        || recipe
            .schema_name
            .as_ref()
            .is_some_and(|name| name.len() > 512 || name.chars().any(char::is_control))
        || recipe.title.as_ref().is_some_and(|name| !valid_name(name))
        || recipe
            .restore_reason
            .as_ref()
            .is_some_and(|reason| reason.len() > 4096 || reason.contains('\0'))
    {
        return Err("A pinned result contains invalid or oversized restoration settings.".into());
    }
    if let Some(target) = &recipe.source_target {
        if target.len() > 16 * 1024 {
            return Err("A pinned result contains an oversized connection identity.".into());
        }
        let config: ConnectionConfig = serde_json::from_str(target)
            .map_err(|_| "A pinned result contains an invalid connection identity.")?;
        if !config.password.is_empty()
            || config
                .ssh
                .as_ref()
                .is_some_and(|ssh| !ssh.password.is_empty() || !ssh.passphrase.is_empty())
        {
            return Err("Pinned result settings must not contain connection passwords.".into());
        }
    }
    if let Some(spec) = &recipe.spec {
        spec.validate().map_err(|error| error.message)?;
        if spec.sql != recipe.sql {
            return Err("A pinned result must retain its original query consistently.".into());
        }
    }
    Ok(())
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectHistoryEntry {
    pub sql: String,
    pub time: String,
    pub duration: f64,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSchemaCache {
    pub target: String,
    pub schema: SchemaInfo,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorkspace {
    pub id: String,
    pub name: String,
    pub profiles: Vec<ImportedSource>,
    pub tabs: Vec<ProjectTab>,
    pub active_tab_id: String,
    pub history: Vec<ProjectHistoryEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sidebar_width: Option<f64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub schema_cache: BTreeMap<String, ProjectSchemaCache>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceState {
    pub version: u32,
    pub active_project_id: String,
    pub projects: Vec<ProjectWorkspace>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCreation {
    pub workspace: WorkspaceState,
    pub window_warning: Option<String>,
}

fn valid_id(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 512 && !value.chars().any(char::is_control)
}

fn valid_name(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= 120 && !value.chars().any(char::is_control)
}

fn validate_schema_cache(cache: &ProjectSchemaCache) -> Result<(), String> {
    let valid_text = |value: &str, limit: usize| {
        value.len() <= limit && !value.chars().any(|character| character == '\0')
    };
    let valid_identifier = |value: &str| valid_text(value, 512);
    let schema = &cache.schema;
    let column_count: usize = schema.tables.iter().map(|table| table.columns.len()).sum();
    if cache.target.is_empty()
        || cache.target.len() > 16 * 1024
        || cache.target.chars().any(char::is_control)
        || schema.schemas.len() > 10_000
        || schema.search_path.len() > 10_000
        || schema.tables.len() > 20_000
        || schema.routines.len() > 20_000
        || schema.foreign_keys.len() > 20_000
        || schema.types.len() > 20_000
        || column_count > 200_000
        || schema.schemas.iter().any(|name| !valid_identifier(name))
        || schema
            .search_path
            .iter()
            .any(|name| !valid_identifier(name))
        || schema.tables.iter().any(|table| {
            !valid_identifier(&table.schema)
                || !valid_identifier(&table.name)
                || !matches!(
                    table.kind.as_str(),
                    "table" | "view" | "materialized view" | "foreign table" | "partitioned table"
                )
                || table.columns.iter().any(|column| {
                    !valid_identifier(&column.name) || !valid_text(&column.data_type, 4096)
                })
        })
        || schema.routines.iter().any(|routine| {
            !valid_identifier(&routine.schema)
                || !valid_identifier(&routine.name)
                || !valid_text(&routine.arguments, 32 * 1024)
                || !valid_text(&routine.return_type, 4096)
                || routine.kind.as_deref().is_some_and(|kind| {
                    !matches!(kind, "function" | "procedure" | "aggregate" | "window")
                })
        })
        || schema.foreign_keys.iter().any(|key| {
            [
                &key.schema,
                &key.table,
                &key.referenced_schema,
                &key.referenced_table,
            ]
            .iter()
            .any(|name| name.is_empty() || !valid_identifier(name))
                || key.columns.is_empty()
                || key.columns.len() > 1600
                || key.columns.len() != key.referenced_columns.len()
                || key
                    .columns
                    .iter()
                    .chain(&key.referenced_columns)
                    .any(|name| name.is_empty() || !valid_identifier(name))
        })
        || schema.types.iter().any(|data_type| {
            !valid_identifier(&data_type.schema)
                || !valid_identifier(&data_type.name)
                || !valid_text(&data_type.kind, 64)
                || data_type.values.len() > 20_000
                || data_type.values.iter().any(|value| !valid_text(value, 512))
        })
    {
        return Err("A project contains invalid or oversized database metadata.".into());
    }
    let bytes = serde_json::to_vec(cache)
        .map_err(|_| "Could not serialize the cached database metadata.".to_string())?;
    if bytes.len() > SCHEMA_CACHE_LIMIT {
        return Err("Cached database metadata exceeds the 8 MiB per-source limit.".into());
    }
    Ok(())
}

pub(crate) fn prepare_workspace(mut workspace: WorkspaceState) -> Result<WorkspaceState, String> {
    if workspace.version != 1 {
        return Err("This project workspace version is not supported.".into());
    }
    if workspace.projects.is_empty() || workspace.projects.len() > 100 {
        return Err("A workspace must contain between 1 and 100 projects.".into());
    }
    let mut project_ids = BTreeSet::new();
    for project in &mut workspace.projects {
        if !valid_id(&project.id) || !project_ids.insert(project.id.clone()) {
            return Err("A project has an invalid or duplicate identifier.".into());
        }
        if !valid_name(&project.name) {
            return Err("Project names must contain between 1 and 120 characters.".into());
        }
        project.profiles = strip_profiles(std::mem::take(&mut project.profiles))?;
        project
            .schema_cache
            .retain(|id, _| project.profiles.iter().any(|profile| &profile.id == id));
        for cache in project.schema_cache.values() {
            validate_schema_cache(cache)?;
        }
        if project.tabs.len() > 256 {
            return Err("A project may contain at most 256 SQL tabs.".into());
        }
        let mut recovery_bytes = 0usize;
        let mut tab_ids = BTreeSet::new();
        let mut result_ids = BTreeSet::new();
        for tab in &mut project.tabs {
            recovery_bytes += validate_recovered_edits(&tab.recovered_edits)?;
            if recovery_bytes > 8 * 1024 * 1024 {
                return Err("Recovered row edits exceed the 8 MiB project limit.".into());
            }
            for recipe in &tab.pinned_result_recipes {
                if result_ids.len() >= 128 || !result_ids.insert(recipe.id.clone()) {
                    return Err("A project may restore at most 128 distinct pinned results.".into());
                }
                validate_result_recipe(recipe)?;
            }
            if tab.selected_pinned_result_id.as_ref().is_some_and(|id| {
                !tab.pinned_result_recipes
                    .iter()
                    .any(|recipe| &recipe.id == id)
            }) {
                tab.selected_pinned_result_id = None;
            }
            if tab
                .data_source_id
                .as_ref()
                .is_some_and(|id| !project.profiles.iter().any(|profile| &profile.id == id))
            {
                tab.data_source_id = None;
                tab.schema_name = None;
            }
            if tab
                .schema_name
                .as_ref()
                .is_some_and(|schema| schema.len() > 512 || schema.chars().any(char::is_control))
            {
                return Err("A SQL tab has an invalid schema name.".into());
            }
            if tab
                .database_session_id
                .as_ref()
                .is_some_and(|id| !valid_id(id))
                || !valid_id(&tab.id)
                || !tab_ids.insert(tab.id.clone())
                || !valid_name(&tab.name)
            {
                return Err("A SQL tab has an invalid name or duplicate identifier.".into());
            }
            if tab.sql.len() > SQL_LIMIT || tab.saved_sql.len() > SQL_LIMIT {
                return Err("SQL tabs exceed the 2 MiB document limit.".into());
            }
            if let Some(view) = &mut tab.editor_view {
                view.sanitize(&tab.sql);
            }
            if tab.path.as_ref().is_some_and(|path| {
                !Path::new(path).is_absolute()
                    || path.len() > 4096
                    || path.chars().any(char::is_control)
            }) {
                return Err("A SQL tab has an invalid file path.".into());
            }
        }
        if (project.tabs.is_empty() && !project.active_tab_id.is_empty())
            || (!project.tabs.is_empty() && !tab_ids.contains(&project.active_tab_id))
        {
            return Err("The active SQL tab does not belong to its project.".into());
        }
        if project.history.len() > 1000
            || project.history.iter().any(|entry| {
                entry.sql.len() > SQL_LIMIT
                    || entry.time.len() > 120
                    || !entry.duration.is_finite()
                    || entry.duration < 0.0
            })
        {
            return Err("A project contains invalid or oversized SQL history.".into());
        }
        if project
            .sidebar_width
            .is_some_and(|width| !width.is_finite() || !(180.0..=640.0).contains(&width))
        {
            return Err("The database sidebar width must be between 180 and 640 pixels.".into());
        }
    }
    if !project_ids.contains(&workspace.active_project_id) {
        return Err("The active project does not belong to this workspace.".into());
    }
    Ok(workspace)
}

pub(crate) fn default_workspace(profiles: Vec<ImportedSource>) -> WorkspaceState {
    let sql = "SELECT current_database(), current_user;\n".to_string();
    WorkspaceState {
        version: 1,
        active_project_id: "default".into(),
        projects: vec![ProjectWorkspace {
            id: "default".into(),
            name: "Default".into(),
            profiles,
            tabs: vec![ProjectTab {
                database_session_id: None,
                id: "default-query".into(),
                name: "Query 1".into(),
                sql: sql.clone(),
                saved_sql: sql,
                path: None,
                data_source_id: None,
                schema_name: None,
                pinned: false,
                pinned_result_recipes: Vec::new(),
                selected_pinned_result_id: None,
                editor_view: None,
                transaction_interrupted: false,
                recovered_edits: Vec::new(),
            }],
            active_tab_id: "default-query".into(),
            history: Vec::new(),
            sidebar_width: None,
            schema_cache: BTreeMap::new(),
        }],
    }
}

pub fn read_workspace_snapshot(path: &Path) -> Result<WorkspaceState, String> {
    let file =
        File::open(path).map_err(|_| "Could not read the saved project workspace.".to_string())?;
    let mut bytes = Vec::new();
    file.take(WORKSPACE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the saved project workspace.".to_string())?;
    if bytes.len() > WORKSPACE_LIMIT {
        return Err("The project workspace exceeds the 32 MiB storage limit.".into());
    }
    let workspace = serde_json::from_slice(&bytes)
        .map_err(|_| "The saved project workspace is invalid.".to_string())?;
    prepare_workspace(workspace)
}

fn imported_project_name(name: &str, names: &mut BTreeSet<String>) -> String {
    if names.insert(name.to_lowercase()) {
        return name.to_string();
    }
    for number in 1.. {
        let suffix = if number == 1 {
            " (DataGrip)".to_string()
        } else {
            format!(" (DataGrip {number})")
        };
        let name = format!(
            "{}{}",
            name.chars()
                .take(120 - suffix.chars().count())
                .collect::<String>(),
            suffix
        );
        if names.insert(name.to_lowercase()) {
            return name;
        }
    }
    unreachable!()
}

fn merge_staged_projects(
    mut workspace: WorkspaceState,
    projects: Vec<ProjectWorkspace>,
) -> Result<WorkspaceState, String> {
    let mut ids = workspace
        .projects
        .iter()
        .map(|project| project.id.clone())
        .collect::<BTreeSet<_>>();
    let mut names = workspace
        .projects
        .iter()
        .map(|project| project.name.to_lowercase())
        .collect::<BTreeSet<_>>();
    for mut project in projects {
        if ids.insert(project.id.clone()) {
            project.name = imported_project_name(&project.name, &mut names);
            workspace.projects.push(project);
        }
    }
    prepare_workspace(workspace)
}

fn pending_imports(path: &Path) -> Result<Option<WorkspaceState>, String> {
    match File::open(path) {
        Ok(_) => read_workspace_snapshot(path).map(Some).map_err(|error| {
            format!("The pending DataGrip project import could not be read: {error}")
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("The pending DataGrip project import could not be read.".into()),
    }
}

pub fn stage_datagrip_projects(
    path: &Path,
    incoming: Vec<ProjectWorkspace>,
) -> Result<Vec<String>, String> {
    let workspace = read_workspace_snapshot(path)?;
    let pending_path = path.with_file_name("datagrip-imports.json");
    let pending = pending_imports(&pending_path)?;
    let mut queued = pending.map(|pending| pending.projects).unwrap_or_default();
    let existing = workspace
        .projects
        .iter()
        .map(|project| project.id.clone())
        .collect::<BTreeSet<_>>();
    queued.retain(|project| !existing.contains(&project.id));
    let mut ids = queued
        .iter()
        .map(|project| project.id.clone())
        .collect::<BTreeSet<_>>();
    let mut names = workspace
        .projects
        .iter()
        .chain(queued.iter())
        .map(|project| project.name.to_lowercase())
        .collect::<BTreeSet<_>>();
    let mut accepted = Vec::new();
    for mut project in incoming {
        if existing.contains(&project.id) {
            continue;
        }
        if !accepted.contains(&project.id) {
            accepted.push(project.id.clone());
        }
        if ids.insert(project.id.clone()) {
            project.name = imported_project_name(&project.name, &mut names);
            queued.push(project);
        }
    }
    if !queued.is_empty() {
        merge_staged_projects(workspace, queued.clone())?;
        let active_project_id = queued[0].id.clone();
        save_workspace(
            &pending_path,
            WorkspaceState {
                version: 1,
                active_project_id,
                projects: queued,
            },
        )?;
    }
    Ok(accepted)
}

pub fn load_workspace(path: &Path, legacy_path: &Path) -> Result<WorkspaceState, String> {
    match File::open(path) {
        Ok(_) => read_workspace_snapshot(path),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            save_workspace(path, default_workspace(load_profiles(legacy_path)?))
        }
        Err(_) => Err("Could not read the saved project workspace.".into()),
    }
}

pub fn activate_staged_projects(path: &Path, legacy_path: &Path) -> Result<WorkspaceState, String> {
    let workspace = load_workspace(path, legacy_path)?;
    if path.file_name().and_then(|name| name.to_str()) != Some("projects.json") {
        return Ok(workspace);
    }
    let pending_path = path.with_file_name("datagrip-imports.json");
    let Some(pending) = pending_imports(&pending_path)? else {
        return Ok(workspace);
    };
    let workspace = merge_staged_projects(workspace, pending.projects)?;
    let workspace = save_workspace(path, workspace)?;
    fs::remove_file(&pending_path).map_err(|_| "The DataGrip projects were imported, but their pending import could not be cleared. Restart to retry.".to_string())?;
    Ok(workspace)
}

pub fn save_workspace(path: &Path, workspace: WorkspaceState) -> Result<WorkspaceState, String> {
    let workspace = prepare_workspace(workspace)?;
    let bytes = serde_json::to_vec_pretty(&workspace)
        .map_err(|_| "Could not serialize the project workspace.".to_string())?;
    if bytes.len() > WORKSPACE_LIMIT {
        return Err("The project workspace exceeds the 32 MiB storage limit.".into());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "Project workspace storage requires a parent directory.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|_| "Could not create the project workspace directory.".to_string())?;
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Could not prepare the project workspace save.".to_string())?
        .as_nanos();
    let temporary = parent.join(format!(".projects-{}-{unique}.tmp", std::process::id()));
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
            .map_err(|_| "Could not create a temporary project workspace file.".to_string())?;
        file.write_all(&bytes)
            .and_then(|()| file.sync_all())
            .map_err(|_| "Could not save the project workspace.".to_string())?;
        fs::rename(&temporary, path)
            .map_err(|_| "Could not replace the saved project workspace.".to_string())?;
        Ok(workspace)
    })();
    if outcome.is_err() {
        let _ = fs::remove_file(temporary);
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn profile(id: &str) -> ImportedSource {
        serde_json::from_value(json!({
            "id": id,
            "config": {
                "name": "Development", "host": "localhost", "port": 5432,
                "database": "development", "user": "developer", "password": "db-secret",
                "tls": "prefer",
                "ssh": {
                    "enabled": true, "host": "bastion.invalid", "port": 22,
                    "user": "developer", "auth": "key", "privateKey": "/test/key",
                    "password": "ssh-secret", "passphrase": "key-secret",
                    "agentSocketPath": "/test/agent", "hostKeyFingerprint": "SHA256:test"
                }
            },
            "sourcePath": "/test/.idea/dataSources.xml", "sourceId": "source-uuid",
            "warnings": [], "requiresPassword": false
        }))
        .unwrap()
    }

    fn imported_project(id: &str, name: &str) -> ProjectWorkspace {
        let mut project = default_workspace(vec![profile("imported-source")])
            .projects
            .remove(0);
        project.id = id.into();
        project.name = name.into();
        project.tabs.clear();
        project.active_tab_id.clear();
        project
    }

    fn result_recipe() -> PinnedResultRecipe {
        serde_json::from_value(json!({
            "id":"owned-pin", "sourceId":"restore-source", "sourceTarget":null,
            "schemaName":"public", "title":"Saved birds", "caption":"public.restore_me",
            "restoreReason":null, "sql":"SELECT id,note FROM restore_me WHERE id > 4",
            "spec": {
                "sql":"SELECT id,note FROM restore_me WHERE id > 4",
                "boundSql":"SELECT id,note FROM \"public\".\"restore_me\" WHERE id > 4",
                "searchPath":"\"pg_catalog\", \"public\"", "offset":200, "limit":100,
                "sort":[{"column":"note","direction":"desc"},{"column":"id","direction":"asc"}]
            },
            "rows":[["private fetched cell"]], "token":"obsolete-edit-token"
        }))
        .unwrap()
    }

    #[test]
    fn recovered_row_edits_round_trip_without_live_capabilities() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let mut workspace = default_workspace(Vec::new());
        let edit = json!({"id":"result-1", "sql":"SELECT * FROM birds", "schema":"public", "table":"birds", "columns":["id","note"], "originals":{"0":["1","before"]}, "changes":[{"kind":"update","row":0,"values":[{"column":1,"value":{"kind":"value","value":"after 🦆"}}]}], "token":"expired-capability"});
        workspace.projects[0].tabs[0]
            .recovered_edits
            .push(serde_json::from_value(edit).unwrap());
        save_workspace(&path, workspace).unwrap();
        let restored = read_workspace_snapshot(&path).unwrap();
        assert_eq!(
            restored.projects[0].tabs[0].recovered_edits[0].originals[&0],
            vec![json!("1"), json!("before")]
        );
        let text = std::fs::read_to_string(path).unwrap();
        assert!(text.contains("after 🦆"));
        assert!(!text.contains("expired-capability"));
    }

    #[test]
    fn recovered_updates_require_original_rows_and_valid_columns() {
        let mut workspace = default_workspace(Vec::new());
        let edit = json!({"id":"result-1", "sql":"SELECT id FROM birds", "schema":"public", "table":"birds", "columns":["id"], "originals":{}, "changes":[{"kind":"delete","row":0}]});
        workspace.projects[0].tabs[0]
            .recovered_edits
            .push(serde_json::from_value(edit).unwrap());
        assert!(prepare_workspace(workspace.clone()).is_err());
        workspace.projects[0].tabs[0].recovered_edits[0]
            .originals
            .insert(0, vec![json!(1)]);
        assert!(prepare_workspace(workspace.clone()).is_ok());
        workspace.projects[0].tabs[0].recovered_edits[0].changes = vec![GridChange::Insert {
            values: vec![crate::grid::GridCell {
                column: 2,
                value: crate::grid::GridValue::Null,
            }],
        }];
        assert!(prepare_workspace(workspace).is_err());
    }

    #[test]
    fn editor_view_and_interrupted_transaction_round_trip_with_utf16_selections() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let mut workspace = default_workspace(Vec::new());
        let tab = &mut workspace.projects[0].tabs[0];
        tab.sql = "SELECT '🦆';\nSELECT 2;".into();
        tab.transaction_interrupted = true;
        tab.editor_view = Some(EditorViewState {
            ranges: vec![
                EditorSelectionRange {
                    anchor: 12,
                    head: 8,
                },
                EditorSelectionRange {
                    anchor: 20,
                    head: 20,
                },
            ],
            main_index: 1,
            scroll_top: 723.5,
            scroll_left: 89.0,
        });
        let expected = tab.editor_view.clone();
        save_workspace(&path, workspace).unwrap();
        let restored = read_workspace_snapshot(&path).unwrap();
        let tab = &restored.projects[0].tabs[0];
        assert_eq!(tab.editor_view, expected);
        assert!(tab.transaction_interrupted);
        assert_eq!(tab.sql, "SELECT '🦆';\nSELECT 2;");
    }

    #[test]
    fn editor_recovery_bounds_selections_and_scroll_without_discarding_sql() {
        let mut workspace = default_workspace(Vec::new());
        let tab = &mut workspace.projects[0].tabs[0];
        tab.sql = "SELECT '🦆';".into();
        tab.editor_view = Some(EditorViewState {
            ranges: vec![
                EditorSelectionRange {
                    anchor: usize::MAX,
                    head: 8
                };
                100
            ],
            main_index: usize::MAX,
            scroll_top: f64::MAX,
            scroll_left: f64::NAN,
        });
        let prepared = prepare_workspace(workspace).unwrap();
        let tab = &prepared.projects[0].tabs[0];
        let view = tab.editor_view.as_ref().unwrap();
        assert_eq!(view.ranges.len(), 64);
        assert_eq!(
            view.ranges[0],
            EditorSelectionRange {
                anchor: 12,
                head: 8
            }
        );
        assert_eq!(view.main_index, 63);
        assert_eq!(view.scroll_top, EDITOR_SCROLL_LIMIT);
        assert_eq!(view.scroll_left, 0.0);
        assert_eq!(tab.sql, "SELECT '🦆';");
    }

    #[test]
    fn malformed_optional_editor_views_and_legacy_tabs_preserve_the_workspace() {
        let workspace = default_workspace(Vec::new());
        for view in [
            json!(null),
            json!("invalid"),
            json!({"ranges":[{"anchor":-1,"head":2}]}),
            json!({"scrollTop":"invalid"}),
        ] {
            let mut document = serde_json::to_value(&workspace).unwrap();
            document["projects"][0]["tabs"][0]["editorView"] = view;
            let restored: WorkspaceState = serde_json::from_value(document).unwrap();
            let prepared = prepare_workspace(restored).unwrap();
            let tab = &prepared.projects[0].tabs[0];
            assert!(tab.editor_view.is_none());
            assert!(!tab.transaction_interrupted);
            assert_eq!(tab.sql, workspace.projects[0].tabs[0].sql);
        }
        let restored: WorkspaceState =
            serde_json::from_value(serde_json::to_value(&workspace).unwrap()).unwrap();
        assert!(restored.projects[0].tabs[0].editor_view.is_none());
        assert!(!restored.projects[0].tabs[0].transaction_interrupted);
    }

    #[test]
    fn empty_editor_selections_restore_a_valid_caret() {
        let mut workspace = default_workspace(Vec::new());
        workspace.projects[0].tabs[0].editor_view = Some(EditorViewState {
            scroll_top: -10.0,
            scroll_left: f64::INFINITY,
            ..EditorViewState::default()
        });
        let restored = prepare_workspace(workspace).unwrap();
        let view = restored.projects[0].tabs[0].editor_view.as_ref().unwrap();
        assert_eq!(
            view.ranges,
            vec![EditorSelectionRange { anchor: 0, head: 0 }]
        );
        assert_eq!(view.main_index, 0);
        assert_eq!(view.scroll_top, 0.0);
        assert_eq!(view.scroll_left, 0.0);
    }

    #[test]
    fn pinned_result_recipes_round_trip_without_fetched_rows_or_capability_tokens() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let mut workspace = default_workspace(vec![profile("restore-source")]);
        let tab = &mut workspace.projects[0].tabs[0];
        tab.pinned_result_recipes.push(result_recipe());
        tab.selected_pinned_result_id = Some("owned-pin".into());
        save_workspace(&path, workspace).unwrap();
        let restored = read_workspace_snapshot(&path).unwrap();
        let tab = &restored.projects[0].tabs[0];
        assert_eq!(tab.selected_pinned_result_id.as_deref(), Some("owned-pin"));
        let recipe = &tab.pinned_result_recipes[0];
        assert_eq!(recipe.title.as_deref(), Some("Saved birds"));
        assert_eq!(recipe.sql, "SELECT id,note FROM restore_me WHERE id > 4");
        let spec = recipe.spec.as_ref().unwrap();
        assert_eq!((spec.offset, spec.limit), (200, 100));
        assert_eq!(spec.sort[0].column, "note");
        assert_eq!(spec.sort[0].direction, crate::grid::GridDirection::Desc);
        let bytes = fs::read_to_string(path).unwrap();
        for forbidden in [
            "private fetched cell",
            "obsolete-edit-token",
            "db-secret",
            "ssh-secret",
            "key-secret",
        ] {
            assert!(!bytes.contains(forbidden));
        }
    }

    #[test]
    fn pinned_original_sql_round_trips_without_changing_native_restoration_sql() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let mut workspace = default_workspace(vec![profile("restore-source")]);
        let mut recipe = result_recipe();
        let original = "SELECT id,note FROM restore_me WHERE id > E'4';";
        recipe.original_sql = Some(original.into());
        workspace.projects[0].tabs[0]
            .pinned_result_recipes
            .push(recipe);
        save_workspace(&path, workspace).unwrap();
        let restored = read_workspace_snapshot(&path).unwrap();
        let recipe = &restored.projects[0].tabs[0].pinned_result_recipes[0];
        assert_eq!(recipe.original_sql.as_deref(), Some(original));
        assert_eq!(recipe.spec.as_ref().unwrap().sql, recipe.sql);
        assert_ne!(recipe.sql, original);
        let legacy = result_recipe();
        assert!(legacy.original_sql.is_none());
        assert!(
            serde_json::to_value(legacy)
                .unwrap()
                .get("originalSql")
                .is_none()
        );
    }

    #[test]
    fn invalid_pinned_result_settings_preserve_the_existing_workspace() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let mut workspace = default_workspace(vec![profile("restore-source")]);
        workspace.projects[0].tabs[0]
            .pinned_result_recipes
            .push(result_recipe());
        save_workspace(&path, workspace.clone()).unwrap();
        let original = fs::read(&path).unwrap();
        let mut candidates = Vec::new();
        let mut duplicate = workspace.clone();
        duplicate.projects[0].tabs[0]
            .pinned_result_recipes
            .push(result_recipe());
        candidates.push(duplicate);
        let mut unsafe_sql = workspace.clone();
        let recipe = &mut unsafe_sql.projects[0].tabs[0].pinned_result_recipes[0];
        recipe.spec.as_mut().unwrap().sql = "DELETE FROM restore_me RETURNING id,note".into();
        candidates.push(unsafe_sql);
        let mut mismatched_sql = workspace.clone();
        mismatched_sql.projects[0].tabs[0].pinned_result_recipes[0]
            .spec
            .as_mut()
            .unwrap()
            .sql = "SELECT id,note FROM restore_me WHERE id > 5".into();
        candidates.push(mismatched_sql);
        for original_sql in [
            String::new(),
            "SELECT\0 1".into(),
            "x".repeat(SQL_LIMIT + 1),
        ] {
            let mut invalid_original = workspace.clone();
            invalid_original.projects[0].tabs[0].pinned_result_recipes[0].original_sql =
                Some(original_sql);
            candidates.push(invalid_original);
        }
        let mut secret = workspace.clone();
        secret.projects[0].tabs[0].pinned_result_recipes[0].source_target =
            Some(serde_json::to_string(&profile("restore-source").config).unwrap());
        candidates.push(secret);
        let mut oversized = workspace.clone();
        oversized.projects[0].tabs[0].pinned_result_recipes[0]
            .spec
            .as_mut()
            .unwrap()
            .limit = 5001;
        candidates.push(oversized);
        let mut too_many = workspace;
        too_many.projects[0].tabs[0].pinned_result_recipes = (0..129)
            .map(|index| {
                let mut recipe = result_recipe();
                recipe.id = format!("pin-{index}");
                recipe
            })
            .collect();
        candidates.push(too_many);
        for invalid in candidates {
            assert!(save_workspace(&path, invalid).is_err());
            assert_eq!(fs::read(&path).unwrap(), original);
        }
    }

    #[test]
    fn legacy_tabs_and_removed_pin_selection_restore_without_live_handles() {
        let mut workspace = default_workspace(Vec::new());
        workspace.projects[0].tabs[0].selected_pinned_result_id = Some("closed-pin".into());
        let prepared = prepare_workspace(workspace).unwrap();
        assert!(
            prepared.projects[0].tabs[0]
                .selected_pinned_result_id
                .is_none()
        );
        let mut value = serde_json::to_value(prepared).unwrap();
        value["projects"][0]["tabs"][0]
            .as_object_mut()
            .unwrap()
            .remove("pinnedResultRecipes");
        value["projects"][0]["tabs"][0]
            .as_object_mut()
            .unwrap()
            .remove("selectedPinnedResultId");
        let restored: WorkspaceState = serde_json::from_value(value).unwrap();
        assert!(
            restored.projects[0].tabs[0]
                .pinned_result_recipes
                .is_empty()
        );
        assert!(
            restored.projects[0].tabs[0]
                .selected_pinned_result_id
                .is_none()
        );
    }

    #[test]
    fn pinned_tabs_round_trip_and_legacy_tabs_default_to_unpinned() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let mut workspace = default_workspace(Vec::new());
        workspace.projects[0].tabs[0].pinned = true;
        workspace.projects[0].tabs[0].sql = "SELECT 'unsaved pinned SQL';".into();
        save_workspace(&path, workspace).unwrap();
        let restored = read_workspace_snapshot(&path).unwrap();
        assert!(restored.projects[0].tabs[0].pinned);
        assert_eq!(
            restored.projects[0].tabs[0].sql,
            "SELECT 'unsaved pinned SQL';"
        );
        let mut old = serde_json::to_value(restored).unwrap();
        old["projects"][0]["tabs"][0]
            .as_object_mut()
            .unwrap()
            .remove("pinned");
        fs::write(&path, serde_json::to_vec(&old).unwrap()).unwrap();
        let legacy = read_workspace_snapshot(&path).unwrap();
        assert!(!legacy.projects[0].tabs[0].pinned);
        assert_eq!(
            legacy.projects[0].tabs[0].sql,
            "SELECT 'unsaved pinned SQL';"
        );
    }

    #[test]
    fn staged_imports_leave_the_live_workspace_intact_and_merge_sanitized_projects_once() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let pending_path = directory.path().join("datagrip-imports.json");
        let mut workspace = default_workspace(vec![profile("live-source")]);
        workspace.projects[0].tabs[0].sql = "SELECT 'unsaved live SQL';".into();
        workspace.projects[0].history.push(ProjectHistoryEntry {
            sql: "SELECT 'live history';".into(),
            time: "12:34".into(),
            duration: 4.0,
        });
        workspace.projects[0].sidebar_width = Some(410.0);
        let live = save_workspace(&path, workspace).unwrap();
        let before = fs::read(&path).unwrap();
        let incoming = vec![
            imported_project("datagrip-project:sample", "Sample"),
            imported_project("default", "Must not overwrite"),
            imported_project("datagrip-project:sample", "Duplicate"),
        ];
        assert_eq!(
            stage_datagrip_projects(&path, incoming.clone()).unwrap(),
            vec!["datagrip-project:sample"]
        );
        assert_eq!(fs::read(&path).unwrap(), before);
        let first_queue = fs::read(&pending_path).unwrap();
        assert_eq!(
            stage_datagrip_projects(&path, incoming).unwrap(),
            vec!["datagrip-project:sample"]
        );
        assert_eq!(fs::read(&pending_path).unwrap(), first_queue);
        let staged = read_workspace_snapshot(&pending_path).unwrap();
        assert!(staged.projects[0].profiles[0].config.password.is_empty());
        assert!(
            staged.projects[0].profiles[0]
                .config
                .ssh
                .as_ref()
                .unwrap()
                .password
                .is_empty()
        );
        assert!(
            staged.projects[0].profiles[0]
                .config
                .ssh
                .as_ref()
                .unwrap()
                .passphrase
                .is_empty()
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&pending_path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert_eq!(load_workspace(&path, &legacy).unwrap().projects.len(), 1);
        assert_eq!(fs::read(&path).unwrap(), before);
        assert!(pending_path.exists());
        let loaded = activate_staged_projects(&path, &legacy).unwrap();
        assert_eq!(loaded.active_project_id, live.active_project_id);
        assert_eq!(
            serde_json::to_value(&loaded.projects[0]).unwrap(),
            serde_json::to_value(&live.projects[0]).unwrap()
        );
        assert_eq!(loaded.projects.len(), 2);
        assert!(!pending_path.exists());
        assert_eq!(load_workspace(&path, &legacy).unwrap().projects.len(), 2);
        assert!(
            stage_datagrip_projects(
                &path,
                vec![imported_project("datagrip-project:sample", "New name")]
            )
            .unwrap()
            .is_empty()
        );
        assert!(!pending_path.exists());
    }

    #[test]
    fn staged_project_replay_preserves_existing_edits_and_resolves_late_name_collisions() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let pending_path = directory.path().join("datagrip-imports.json");
        save_workspace(&path, default_workspace(Vec::new())).unwrap();
        stage_datagrip_projects(&path, vec![imported_project("imported", "Sample")]).unwrap();
        let queue = fs::read(&pending_path).unwrap();
        let mut live = read_workspace_snapshot(&path).unwrap();
        live.projects
            .push(imported_project("manually-created", "Sample"));
        save_workspace(&path, live).unwrap();
        let mut loaded = activate_staged_projects(&path, &legacy).unwrap();
        assert_eq!(loaded.projects[1].name, "Sample");
        assert_eq!(loaded.projects[2].name, "Sample (DataGrip)");
        loaded.projects[2].name = "Edited imported project".into();
        loaded.projects[2].profiles[0].config.host = "edited.example.test".into();
        loaded.projects[2].history.push(ProjectHistoryEntry {
            sql: "SELECT 'do not replace';".into(),
            time: "15:00".into(),
            duration: 1.0,
        });
        save_workspace(&path, loaded.clone()).unwrap();
        fs::write(&pending_path, queue).unwrap();
        let replay = activate_staged_projects(&path, &legacy).unwrap();
        assert_eq!(
            serde_json::to_value(&replay).unwrap(),
            serde_json::to_value(&loaded).unwrap()
        );
        assert!(!pending_path.exists());
    }

    #[test]
    fn staging_merges_pending_projects_and_uses_unique_names_without_touching_existing_projects() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        save_workspace(&path, default_workspace(Vec::new())).unwrap();
        stage_datagrip_projects(&path, vec![imported_project("one", "Default")]).unwrap();
        stage_datagrip_projects(
            &path,
            vec![
                imported_project("two", "Default"),
                imported_project("one", "Ignored reimport"),
            ],
        )
        .unwrap();
        let pending =
            read_workspace_snapshot(&directory.path().join("datagrip-imports.json")).unwrap();
        assert_eq!(pending.projects.len(), 2);
        assert_eq!(pending.projects[0].name, "Default (DataGrip)");
        assert_eq!(pending.projects[1].name, "Default (DataGrip 2)");
        assert_eq!(read_workspace_snapshot(&path).unwrap().projects.len(), 1);
    }

    #[test]
    fn snapshots_and_non_main_workspace_loads_do_not_consume_pending_imports() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let other = directory.path().join("other.json");
        let legacy = directory.path().join("connections.json");
        save_workspace(&path, default_workspace(Vec::new())).unwrap();
        save_workspace(&other, default_workspace(Vec::new())).unwrap();
        stage_datagrip_projects(&path, vec![imported_project("one", "Sample")]).unwrap();
        assert_eq!(read_workspace_snapshot(&path).unwrap().projects.len(), 1);
        assert_eq!(load_workspace(&path, &legacy).unwrap().projects.len(), 1);
        assert_eq!(load_workspace(&other, &legacy).unwrap().projects.len(), 1);
        assert_eq!(
            activate_staged_projects(&other, &legacy)
                .unwrap()
                .projects
                .len(),
            1
        );
        assert!(directory.path().join("datagrip-imports.json").exists());
    }

    #[test]
    fn malformed_or_invalid_pending_imports_leave_main_workspace_and_queue_intact() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let pending_path = directory.path().join("datagrip-imports.json");
        save_workspace(&path, default_workspace(Vec::new())).unwrap();
        let before = fs::read(&path).unwrap();
        for invalid in [
            b"not JSON".to_vec(),
            br#"{"version":1,"activeProjectId":"missing","projects":[]}"#.to_vec(),
        ] {
            fs::write(&pending_path, &invalid).unwrap();
            assert_eq!(load_workspace(&path, &legacy).unwrap().projects.len(), 1);
            assert!(activate_staged_projects(&path, &legacy).is_err());
            assert!(
                stage_datagrip_projects(&path, vec![imported_project("one", "Sample")]).is_err()
            );
            assert_eq!(fs::read(&path).unwrap(), before);
            assert_eq!(fs::read(&pending_path).unwrap(), invalid);
        }
    }

    #[cfg(unix)]
    #[test]
    fn failed_pending_merge_save_retains_workspace_and_queue_for_retry() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let pending_path = directory.path().join("datagrip-imports.json");
        save_workspace(&path, default_workspace(Vec::new())).unwrap();
        stage_datagrip_projects(&path, vec![imported_project("one", "Sample")]).unwrap();
        let before = fs::read(&path).unwrap();
        let queue = fs::read(&pending_path).unwrap();
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o500)).unwrap();
        let result = activate_staged_projects(&path, &legacy);
        let staged = stage_datagrip_projects(&path, vec![imported_project("two", "Mindnet")]);
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
        assert!(result.is_err());
        assert!(staged.is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(fs::read(&pending_path).unwrap(), queue);
        assert_eq!(
            activate_staged_projects(&path, &legacy)
                .unwrap()
                .projects
                .len(),
            2
        );
        assert!(!pending_path.exists());
    }

    #[test]
    fn legacy_profiles_migrate_once_without_changing_the_legacy_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let original = serde_json::to_vec(&vec![profile("legacy")]).unwrap();
        fs::write(&legacy, &original).unwrap();
        let workspace = load_workspace(&path, &legacy).unwrap();
        assert_eq!(workspace.active_project_id, "default");
        assert_eq!(workspace.projects[0].name, "Default");
        assert_eq!(workspace.projects[0].profiles[0].id, "legacy");
        assert!(workspace.projects[0].profiles[0].config.password.is_empty());
        assert_eq!(fs::read(&legacy).unwrap(), original);
        assert!(path.exists());
        fs::write(&legacy, b"not valid JSON").unwrap();
        assert_eq!(load_workspace(&path, &legacy).unwrap().projects.len(), 1);
    }

    #[test]
    fn project_profiles_tabs_and_history_remain_isolated_across_relaunch() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let mut workspace = default_workspace(vec![profile("same-id")]);
        workspace.projects[0].tabs[0].sql = "SELECT 'unsaved work';".into();
        workspace.projects[0].tabs[0].path = Some("/test/query.sql".into());
        workspace.projects[0].history.push(ProjectHistoryEntry {
            sql: "SELECT 1;".into(),
            time: "14:35".into(),
            duration: 2.5,
        });
        workspace.projects[0].sidebar_width = Some(330.0);
        let mut second = default_workspace(vec![profile("same-id")])
            .projects
            .remove(0);
        second.id = "analytics".into();
        second.name = "Analytics".into();
        second.profiles[0].config.database = "analytics".into();
        second.tabs[0].sql = "SELECT 'analytics';".into();
        workspace.projects.push(second);
        workspace.active_project_id = "analytics".into();
        save_workspace(&path, workspace).unwrap();
        let loaded = load_workspace(&path, &legacy).unwrap();
        assert_eq!(loaded.active_project_id, "analytics");
        assert_eq!(
            loaded.projects[0].profiles[0].config.database,
            "development"
        );
        assert_eq!(loaded.projects[1].profiles[0].config.database, "analytics");
        assert_eq!(loaded.projects[0].tabs[0].sql, "SELECT 'unsaved work';");
        assert_ne!(
            loaded.projects[0].tabs[0].sql,
            loaded.projects[0].tabs[0].saved_sql
        );
        assert_eq!(
            loaded.projects[0].tabs[0].path.as_deref(),
            Some("/test/query.sql")
        );
        assert_eq!(loaded.projects[1].tabs[0].sql, "SELECT 'analytics';");
        assert_eq!(loaded.projects[0].history[0].duration, 2.5);
        assert!(loaded.projects[1].history.is_empty());
        assert_eq!(loaded.projects[0].sidebar_width, Some(330.0));
    }

    #[test]
    fn every_projects_database_and_ssh_secrets_are_stripped_before_storage() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let mut workspace = default_workspace(vec![profile("one")]);
        let mut second = default_workspace(vec![profile("two")]).projects.remove(0);
        second.id = "second".into();
        workspace.projects.push(second);
        let saved = save_workspace(&path, workspace).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        for secret in ["db-secret", "ssh-secret", "key-secret"] {
            assert!(!raw.contains(secret));
        }
        for project in saved.projects {
            let source = &project.profiles[0];
            assert!(source.config.password.is_empty());
            assert!(source.requires_password);
            let ssh = source.config.ssh.as_ref().unwrap();
            assert!(ssh.password.is_empty());
            assert!(ssh.passphrase.is_empty());
            assert_eq!(ssh.agent_socket_path.as_deref(), Some("/test/agent"));
            assert_eq!(ssh.host_key_fingerprint.as_deref(), Some("SHA256:test"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn console_data_sources_and_schemas_remain_isolated_across_relaunch() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let mut workspace = default_workspace(vec![profile("shared-id"), profile("reporting")]);
        workspace.projects[0].tabs[0].data_source_id = Some("shared-id".into());
        workspace.projects[0].tabs[0].schema_name = Some("Customer Data".into());
        let mut another_tab = workspace.projects[0].tabs[0].clone();
        another_tab.id = "reporting-query".into();
        another_tab.data_source_id = Some("reporting".into());
        another_tab.schema_name = Some("reporting".into());
        workspace.projects[0].tabs.push(another_tab);
        let mut second = default_workspace(vec![profile("shared-id")])
            .projects
            .remove(0);
        second.id = "analytics".into();
        second.profiles[0].config.database = "analytics".into();
        second.tabs[0].data_source_id = Some("shared-id".into());
        second.tabs[0].schema_name = Some("analytics".into());
        workspace.projects.push(second);
        save_workspace(&path, workspace).unwrap();

        let loaded = load_workspace(&path, &legacy).unwrap();
        assert_eq!(
            loaded.projects[0].tabs[0].data_source_id.as_deref(),
            Some("shared-id")
        );
        assert_eq!(
            loaded.projects[0].tabs[0].schema_name.as_deref(),
            Some("Customer Data")
        );
        assert_eq!(
            loaded.projects[0].tabs[1].data_source_id.as_deref(),
            Some("reporting")
        );
        assert_eq!(
            loaded.projects[0].tabs[1].schema_name.as_deref(),
            Some("reporting")
        );
        assert_eq!(
            loaded.projects[1].tabs[0].data_source_id.as_deref(),
            Some("shared-id")
        );
        assert_eq!(
            loaded.projects[1].tabs[0].schema_name.as_deref(),
            Some("analytics")
        );
        assert_eq!(loaded.projects[1].profiles[0].config.database, "analytics");
        let stored: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            stored["projects"][0]["tabs"][0]["dataSourceId"],
            "shared-id"
        );
        assert_eq!(
            stored["projects"][0]["tabs"][0]["schemaName"],
            "Customer Data"
        );
    }

    #[test]
    fn deleted_and_foreign_project_data_sources_detach_only_their_consoles() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let mut workspace = default_workspace(vec![profile("kept"), profile("removed")]);
        workspace.projects[0].tabs[0].data_source_id = Some("kept".into());
        workspace.projects[0].tabs[0].schema_name = Some("public".into());
        for source in ["removed", "foreign"] {
            let mut tab = workspace.projects[0].tabs[0].clone();
            tab.id = format!("{source}-query");
            tab.data_source_id = Some(source.into());
            tab.schema_name = Some("old_schema".into());
            workspace.projects[0].tabs.push(tab);
        }
        let mut second = default_workspace(vec![profile("foreign")])
            .projects
            .remove(0);
        second.id = "second".into();
        workspace.projects.push(second);
        save_workspace(&path, workspace.clone()).unwrap();
        workspace.projects[0]
            .profiles
            .retain(|source| source.id != "removed");
        save_workspace(&path, workspace).unwrap();

        let loaded = load_workspace(&path, &legacy).unwrap();
        assert_eq!(
            loaded.projects[0].tabs[0].data_source_id.as_deref(),
            Some("kept")
        );
        assert_eq!(
            loaded.projects[0].tabs[0].schema_name.as_deref(),
            Some("public")
        );
        for tab in &loaded.projects[0].tabs[1..] {
            assert!(tab.data_source_id.is_none());
            assert!(tab.schema_name.is_none());
            assert_eq!(tab.sql, "SELECT current_database(), current_user;\n");
        }
        assert_eq!(loaded.projects[1].profiles[0].id, "foreign");
    }

    #[test]
    fn legacy_console_documents_load_without_binding_fields() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let mut document =
            serde_json::to_value(default_workspace(vec![profile("legacy")])).unwrap();
        let tab = document["projects"][0]["tabs"][0].as_object_mut().unwrap();
        tab.remove("dataSourceId");
        tab.remove("schemaName");
        fs::write(&path, serde_json::to_vec(&document).unwrap()).unwrap();

        let loaded = load_workspace(&path, &legacy).unwrap();
        assert!(loaded.projects[0].tabs[0].data_source_id.is_none());
        assert!(loaded.projects[0].tabs[0].schema_name.is_none());
        assert_eq!(loaded.projects[0].active_tab_id, "default-query");
        assert_eq!(loaded.projects[0].profiles[0].id, "legacy");
    }

    #[test]
    fn invalid_console_schemas_leave_the_saved_workspace_intact() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let mut workspace = default_workspace(vec![profile("source")]);
        workspace.projects[0].tabs[0].data_source_id = Some("source".into());
        workspace.projects[0].tabs[0].schema_name = Some("valid_schema".into());
        save_workspace(&path, workspace.clone()).unwrap();
        let original = fs::read(&path).unwrap();
        for invalid in [
            "x".repeat(513),
            "public\nother".into(),
            "public\0other".into(),
        ] {
            let mut candidate = workspace.clone();
            candidate.projects[0].tabs[0].schema_name = Some(invalid);
            assert!(save_workspace(&path, candidate).is_err());
            assert_eq!(fs::read(&path).unwrap(), original);
        }
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    fn metadata(target: &str, table: &str) -> ProjectSchemaCache {
        serde_json::from_value(json!({
            "target": target,
            "schema": {
                "schemas": ["public"], "searchPath": ["public"],
                "tables": [{
                    "schema": "public", "name": table, "kind": "table",
                    "columns": [{
                        "name": "id", "dataType": "bigint", "nullable": false,
                        "primaryKey": true
                    }]
                }],
                "routines": [{
                    "schema": "public", "name": "lookup", "arguments": "id bigint",
                    "returnType": "text"
                }],
                "foreignKeys": [{
                    "schema": "public", "table": table, "columns": ["id"],
                    "referencedSchema": "public", "referencedTable": "customers", "referencedColumns": ["id"]
                }],
                "types": [{"schema": "public", "name": "status", "kind": "enum", "values": ["new", "complete"]}]
            }
        }))
        .unwrap()
    }

    #[test]
    fn cached_metadata_remains_isolated_between_projects_across_relaunch() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let mut workspace = default_workspace(vec![profile("same-id")]);
        workspace.projects[0].schema_cache.insert(
            "same-id".into(),
            metadata("development-target", "customers"),
        );
        let mut second = default_workspace(vec![profile("same-id")])
            .projects
            .remove(0);
        second.id = "analytics".into();
        second.profiles[0].config.database = "analytics".into();
        second.schema_cache.insert(
            "same-id".into(),
            metadata("analytics-target", "daily_totals"),
        );
        workspace.projects.push(second);
        save_workspace(&path, workspace).unwrap();

        let loaded = load_workspace(&path, &legacy).unwrap();
        let first = &loaded.projects[0].schema_cache["same-id"];
        let second = &loaded.projects[1].schema_cache["same-id"];
        assert_eq!(first.target, "development-target");
        assert_eq!(first.schema.tables[0].name, "customers");
        assert_eq!(second.target, "analytics-target");
        assert_eq!(second.schema.tables[0].name, "daily_totals");
        assert_eq!(first.schema.tables[0].columns[0].data_type, "bigint");
        assert!(first.schema.tables[0].columns[0].primary_key);
        assert_eq!(first.schema.routines[0].arguments, "id bigint");
        assert_eq!(first.schema.search_path, ["public"]);
        assert_eq!(first.schema.foreign_keys[0].columns, ["id"]);
        assert_eq!(second.schema.foreign_keys[0].table, "daily_totals");
        assert_eq!(first.schema.types[0].values, ["new", "complete"]);
    }

    #[test]
    fn legacy_projects_load_without_metadata_and_empty_cache_is_omitted() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let document = serde_json::to_value(default_workspace(vec![profile("legacy")])).unwrap();
        assert!(document["projects"][0].get("schemaCache").is_none());
        fs::write(&path, serde_json::to_vec(&document).unwrap()).unwrap();
        let loaded = load_workspace(&path, &legacy).unwrap();
        assert!(loaded.projects[0].schema_cache.is_empty());
        assert_eq!(loaded.projects[0].profiles[0].id, "legacy");
    }

    #[test]
    fn removed_and_foreign_sources_lose_only_their_cached_metadata() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        let mut workspace = default_workspace(vec![profile("kept"), profile("removed")]);
        for id in ["kept", "removed", "foreign"] {
            workspace.projects[0]
                .schema_cache
                .insert(id.into(), metadata(id, id));
        }
        let mut second = default_workspace(vec![profile("foreign")])
            .projects
            .remove(0);
        second.id = "second".into();
        second
            .schema_cache
            .insert("foreign".into(), metadata("foreign", "other_project"));
        workspace.projects.push(second);
        save_workspace(&path, workspace.clone()).unwrap();
        workspace.projects[0]
            .profiles
            .retain(|source| source.id != "removed");
        save_workspace(&path, workspace).unwrap();

        let loaded = load_workspace(&path, &legacy).unwrap();
        assert_eq!(loaded.projects[0].schema_cache.len(), 1);
        assert_eq!(
            loaded.projects[0].schema_cache["kept"].schema.tables[0].name,
            "kept"
        );
        assert_eq!(loaded.projects[1].schema_cache.len(), 1);
        assert_eq!(
            loaded.projects[1].schema_cache["foreign"].schema.tables[0].name,
            "other_project"
        );
    }

    #[test]
    fn metadata_storage_keeps_only_catalog_fields_and_no_row_or_connection_payloads() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let mut document =
            serde_json::to_value(default_workspace(vec![profile("source")])).unwrap();
        let mut cache = serde_json::to_value(metadata("nonsecret-target", "customers")).unwrap();
        cache["password"] = json!("unexpected-password");
        cache["config"] = json!({"password": "unexpected-config-password"});
        cache["schema"]["rows"] = json!([["private-row-value"]]);
        cache["schema"]["tables"][0]["rows"] = json!([["private-table-row-value"]]);
        document["projects"][0]["schemaCache"] = json!({"source": cache});
        let workspace = serde_json::from_value(document).unwrap();
        save_workspace(&path, workspace).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        for value in [
            "unexpected-password",
            "unexpected-config-password",
            "private-row-value",
            "private-table-row-value",
            "db-secret",
            "ssh-secret",
            "key-secret",
        ] {
            assert!(!raw.contains(value));
        }
        assert!(raw.contains("customers"));
        assert!(raw.contains("schemaCache"));
    }

    #[test]
    fn invalid_metadata_leaves_saved_workspace_intact() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let mut workspace = default_workspace(vec![profile("source")]);
        workspace.projects[0]
            .schema_cache
            .insert("source".into(), metadata("target", "customers"));
        save_workspace(&path, workspace.clone()).unwrap();
        let original = fs::read(&path).unwrap();
        let mut invalid = Vec::new();
        let mut cache = metadata("", "customers");
        invalid.push(cache.clone());
        cache.target = "x".repeat(16 * 1024 + 1);
        invalid.push(cache);
        let mut cache = metadata("target", "customers");
        cache.schema.tables[0].columns[0].name = "column\0name".into();
        invalid.push(cache);
        let mut cache = metadata("target", "customers");
        cache.schema.tables[0].kind = "invalid".into();
        invalid.push(cache);
        let mut cache = metadata("target", "customers");
        cache.schema.schemas = vec!["public".into(); 10_001];
        invalid.push(cache);
        let mut cache = metadata("target", "customers");
        cache.schema.routines[0].arguments = "x".repeat(32 * 1024 + 1);
        invalid.push(cache);
        let mut cache = metadata("target", "customers");
        cache.schema.foreign_keys = vec![serde_json::from_value(json!({
            "schema": "public", "table": "orders", "columns": ["customer_id"],
            "referencedSchema": "public", "referencedTable": "customers", "referencedColumns": []
        })).unwrap()];
        invalid.push(cache.clone());
        cache.schema.foreign_keys[0].referenced_columns = vec!["id\0invalid".into()];
        invalid.push(cache);
        let mut cache = metadata("target", "customers");
        cache.schema.tables[0].columns = vec![cache.schema.tables[0].columns[0].clone(); 200_001];
        invalid.push(cache);
        let mut cache = metadata("target", "customers");
        cache.schema.routines = vec![cache.schema.routines[0].clone(); 20_000];
        for routine in &mut cache.schema.routines {
            routine.arguments = "x".repeat(1024);
        }
        invalid.push(cache);
        for cache in invalid {
            let mut candidate = workspace.clone();
            candidate.projects[0]
                .schema_cache
                .insert("source".into(), cache);
            assert!(save_workspace(&path, candidate).is_err());
            assert_eq!(fs::read(&path).unwrap(), original);
        }
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn invalid_project_updates_leave_the_previous_workspace_intact() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let workspace = default_workspace(vec![]);
        save_workspace(&path, workspace.clone()).unwrap();
        let original = fs::read(&path).unwrap();
        let mut invalid = Vec::new();
        let mut candidate = workspace.clone();
        candidate.active_project_id = "missing".into();
        invalid.push(candidate);
        let mut candidate = workspace.clone();
        candidate.projects.push(candidate.projects[0].clone());
        invalid.push(candidate);
        let mut candidate = workspace.clone();
        let duplicate_tab = candidate.projects[0].tabs[0].clone();
        candidate.projects[0].tabs.push(duplicate_tab);
        invalid.push(candidate);
        let mut candidate = workspace.clone();
        candidate.projects[0].active_tab_id = "missing".into();
        invalid.push(candidate);
        let mut candidate = workspace.clone();
        candidate.projects[0].name = " ".into();
        invalid.push(candidate);
        let mut candidate = workspace.clone();
        candidate.projects[0].tabs[0].sql = "x".repeat(SQL_LIMIT + 1);
        invalid.push(candidate);
        let mut candidate = workspace.clone();
        candidate.projects[0].sidebar_width = Some(20.0);
        invalid.push(candidate);
        let mut candidate = workspace.clone();
        candidate.projects[0].tabs[0].path = Some("relative/query.sql".into());
        invalid.push(candidate);
        let mut candidate = workspace;
        candidate.version = 2;
        invalid.push(candidate);
        for candidate in invalid {
            assert!(save_workspace(&path, candidate).is_err());
            assert_eq!(fs::read(&path).unwrap(), original);
        }
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn corrupt_existing_projects_are_reported_without_remigration_or_overwrite() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("projects.json");
        let legacy = directory.path().join("connections.json");
        fs::write(
            &legacy,
            serde_json::to_vec(&vec![profile("legacy")]).unwrap(),
        )
        .unwrap();
        fs::write(&path, b"corrupt projects").unwrap();
        assert!(load_workspace(&path, &legacy).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"corrupt projects");
    }
}
