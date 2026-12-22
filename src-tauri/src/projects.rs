use crate::database::{ConnectionConfig, SchemaInfo};
use crate::datagrip::{ImportedSource, strip_profiles};
use crate::grid::{GridChange, GridRestoreSpec};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

mod imports;
mod storage;

pub use imports::{activate_staged_projects, stage_datagrip_projects};
pub use storage::{load_workspace, read_workspace_snapshot, save_workspace};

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

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectHistoryEntry {
    pub sql: String,
    pub time: String,
    pub duration: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_count: Option<u64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub failed: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub starred: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSnippet {
    pub id: String,
    pub name: String,
    pub sql: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub snippets: Vec<ProjectSnippet>,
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
        || schema.extensions.len() > 1_000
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
        || schema.extensions.iter().any(|extension| {
            extension.name.is_empty()
                || !valid_identifier(&extension.name)
                || extension.schema.is_empty()
                || !valid_identifier(&extension.schema)
                || !valid_text(&extension.version, 256)
                || extension
                    .comment
                    .as_deref()
                    .is_some_and(|comment| !valid_text(comment, 1024))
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
                    || entry
                        .source_name
                        .as_deref()
                        .is_some_and(|name| name.len() > 256 || name.contains('\0'))
                    || entry
                        .database
                        .as_deref()
                        .is_some_and(|name| name.len() > 256 || name.contains('\0'))
            })
        {
            return Err("A project contains invalid or oversized SQL history.".into());
        }
        let mut snippet_ids = BTreeSet::new();
        if project.snippets.len() > 500
            || project.snippets.iter().any(|snippet| {
                !valid_id(&snippet.id)
                    || !snippet_ids.insert(snippet.id.as_str())
                    || !valid_name(&snippet.name)
                    || snippet.sql.len() > SQL_LIMIT
                    || snippet.sql.contains('\0')
                    || snippet
                        .description
                        .as_deref()
                        .is_some_and(|desc| desc.len() > 1024 || desc.contains('\0'))
                    || snippet.tags.len() > 32
                    || snippet.tags.iter().any(|tag| {
                        tag.is_empty() || tag.len() > 64 || tag.chars().any(char::is_control)
                    })
            })
        {
            return Err("A project contains invalid or oversized SQL snippets.".into());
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
            snippets: Vec::new(),
            sidebar_width: None,
            schema_cache: BTreeMap::new(),
        }],
    }
}

#[cfg(test)]
mod tests;
