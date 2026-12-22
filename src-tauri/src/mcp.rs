mod transport;
use crate::database::ConnectionConfig;
use crate::datagrip::ImportedSource;
use crate::projects::{self, ProjectTab, ProjectWorkspace, WorkspaceState};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
pub use transport::{listen, serve_stdio};

const CONNECTION_KEYS: [&str; 9] = [
    "name",
    "host",
    "port",
    "database",
    "user",
    "tls",
    "readOnly",
    "environment",
    "searchPath",
];
const SSH_KEYS: [&str; 4] = ["enabled", "host", "port", "user"];
const CREDENTIAL_DESTINATION_KEYS: [&str; 3] = ["host", "port", "ssh"];
const MCP_ACCESS_KEYS: [&str; 5] = ["host", "port", "database", "user", "ssh"];
pub const DATABASE_TOOLS: [&str; 5] = [
    "list_tables",
    "describe_table",
    "run_query",
    "explain_query",
    "server_activity",
];
const DATABASE_TOOLS_NEED_APPLICATION: &str =
    "Database tools run only through the running Taube application. Open Taube and retry.";
const LIST_TABLES_SQL: &str = "SELECT n.nspname AS schema, c.relname AS name, CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'partitioned table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' ELSE 'foreign table' END AS kind, obj_description(c.oid, 'pg_class') AS comment FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%' ORDER BY 1, 2";
const DESCRIBE_TABLE_SQL: &str = "SELECT a.attname AS column, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable, pg_get_expr(d.adbin, d.adrelid) AS default, (SELECT string_agg(pg_get_constraintdef(c.oid), '; ') FROM pg_constraint c WHERE c.conrelid = a.attrelid AND a.attnum = ANY (c.conkey)) AS constraints, col_description(a.attrelid, a.attnum) AS comment FROM pg_attribute a JOIN pg_class r ON r.oid = a.attrelid JOIN pg_namespace n ON n.oid = r.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE n.nspname = $1 AND r.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum";

fn new_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_nanos());
    format!(
        "mcp-{time:x}-{:x}-{:x}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

fn text<'a>(arguments: &'a Value, key: &str) -> Result<&'a str, String> {
    arguments
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("“{key}” is required."))
}

fn copy_keys(target: &mut Value, source: &Value, keys: &[&str]) {
    for key in keys {
        if let Some(value) = source.get(*key) {
            target[*key] = value.clone();
        }
    }
}

fn project_index(workspace: &WorkspaceState, reference: &str) -> Result<usize, String> {
    let name = reference.to_lowercase();
    workspace
        .projects
        .iter()
        .position(|project| project.id == reference)
        .or_else(|| {
            workspace
                .projects
                .iter()
                .position(|project| project.name.to_lowercase() == name)
        })
        .ok_or_else(|| format!("No project matches “{reference}”. Call list_projects."))
}

fn closed_project<'a>(
    workspace: &'a mut WorkspaceState,
    open: &BTreeSet<String>,
    arguments: &Value,
) -> Result<&'a mut ProjectWorkspace, String> {
    let index = project_index(workspace, text(arguments, "project")?)?;
    let project = &mut workspace.projects[index];
    let live_sync = arguments
        .get("liveSync")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if open.contains(&project.id) && !live_sync {
        return Err(format!(
            "“{}” is open in a Taube window, which would overwrite this change. Switch that window to another project, close it, or pass liveSync: true to merge into the open window.",
            project.name
        ));
    }
    Ok(project)
}

fn require_free_name(
    workspace: &WorkspaceState,
    name: &str,
    renamed: Option<usize>,
) -> Result<(), String> {
    let lowered = name.to_lowercase();
    if workspace
        .projects
        .iter()
        .enumerate()
        .any(|(index, project)| Some(index) != renamed && project.name.to_lowercase() == lowered)
    {
        return Err("A project with this name already exists.".into());
    }
    Ok(())
}

fn connection_index(project: &ProjectWorkspace, reference: &str) -> Result<usize, String> {
    if let Some(index) = project
        .profiles
        .iter()
        .position(|source| source.id == reference)
    {
        return Ok(index);
    }
    let name = reference.to_lowercase();
    let mut named = project
        .profiles
        .iter()
        .enumerate()
        .filter(|(_, source)| source.config.name.to_lowercase() == name);
    match (named.next(), named.next()) {
        (Some((index, _)), None) => Ok(index),
        (Some(_), Some(_)) => Err(format!(
            "Several connections are named “{reference}”. Use the connection id."
        )),
        _ => Err(format!("No connection matches “{reference}”.")),
    }
}

fn tab_index(project: &ProjectWorkspace, id: &str) -> Result<usize, String> {
    project
        .tabs
        .iter()
        .position(|tab| tab.id == id)
        .ok_or_else(|| format!("No SQL tab has the id “{id}”. Call get_project."))
}

fn save_connection(project: &mut ProjectWorkspace, arguments: &Value) -> Result<String, String> {
    let index = match arguments.get("connection").and_then(Value::as_str) {
        Some(reference) => Some(connection_index(project, reference)?),
        None => None,
    };
    let original = match index {
        Some(index) => serde_json::to_value(&project.profiles[index].config)
            .map_err(|_| "The saved connection could not be read.".to_string())?,
        None => json!({ "port": 5432, "password": "", "tls": "prefer" }),
    };
    let mut config = original.clone();
    copy_keys(&mut config, arguments, &CONNECTION_KEYS);
    match arguments.get("ssh") {
        Some(Value::Null) => config["ssh"] = Value::Null,
        Some(ssh) => {
            if config["ssh"].is_null() {
                config["ssh"] = json!({ "enabled": true, "port": 22, "auth": "agent" });
            }
            copy_keys(&mut config["ssh"], ssh, &SSH_KEYS);
        }
        None => {}
    }
    if config["name"].is_null() {
        config["name"] = config["database"].clone();
    }
    if index.is_some() {
        if original["tls"] != config["tls"]
            || (original["readOnly"] == true && config["readOnly"] != true)
            || (original["environment"] == "production" && config["environment"] != "production")
        {
            return Err("Change the TLS mode of an existing connection, or lift its read-only or production marking, in Taube.".into());
        }
        if original["mcpAccess"] == true
            && MCP_ACCESS_KEYS
                .iter()
                .any(|key| original[*key] != config[*key])
        {
            return Err("MCP clients may read this connection's database. Change its host, port, database, user or SSH tunnel in Taube.".into());
        }
        if !original["credentialSources"].is_null()
            && CREDENTIAL_DESTINATION_KEYS
                .iter()
                .any(|key| original[*key] != config[*key])
        {
            return Err("This connection reads its credentials from a password manager or environment variable. Change its host, port or SSH tunnel in Taube.".into());
        }
    }
    let config: ConnectionConfig = serde_json::from_value(config)
        .map_err(|error| format!("The connection is incomplete or invalid: {error}"))?;
    Ok(match index {
        Some(index) => {
            project.profiles[index].config = config;
            project.profiles[index].id.clone()
        }
        None => {
            let id = format!("local:{}", new_id());
            project.profiles.push(ImportedSource {
                id: id.clone(),
                config,
                source_path: None,
                source_id: None,
                warnings: Vec::new(),
                requires_password: true,
                ssh_import_state: None,
                ssh_credential_reference: None,
            });
            id
        }
    })
}

fn save_tab(project: &mut ProjectWorkspace, arguments: &Value) -> Result<String, String> {
    let connection = match arguments.get("connection") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(reference) => {
            let reference = reference
                .as_str()
                .ok_or_else(|| "“connection” must be a connection id or name.".to_string())?;
            Some(Some(
                project.profiles[connection_index(project, reference)?]
                    .id
                    .clone(),
            ))
        }
    };
    let index = match arguments.get("tab").and_then(Value::as_str) {
        Some(id) => tab_index(project, id)?,
        None => {
            let tab: ProjectTab = serde_json::from_value(json!({
                "id": new_id(), "name": "Query", "sql": "", "savedSql": "", "path": null
            }))
            .map_err(|_| "The SQL tab could not be created.".to_string())?;
            if project.tabs.is_empty() {
                project.active_tab_id.clone_from(&tab.id);
            }
            project.tabs.push(tab);
            project.tabs.len() - 1
        }
    };
    let tab = &mut project.tabs[index];
    if let Some(name) = arguments.get("name").and_then(Value::as_str) {
        tab.name = name.into();
    }
    if let Some(sql) = arguments.get("sql").and_then(Value::as_str) {
        let unmodified_draft = tab.path.is_none() && tab.sql == tab.saved_sql;
        tab.sql = sql.into();
        if unmodified_draft {
            tab.saved_sql.clone_from(&tab.sql);
        }
    }
    if let Some(connection) = connection {
        tab.data_source_id = connection;
    }
    if let Some(schema) = arguments.get("schema") {
        tab.schema_name = schema.as_str().map(Into::into);
    }
    Ok(tab.id.clone())
}

fn remove_tab(project: &mut ProjectWorkspace, id: &str) -> Result<(), String> {
    let index = tab_index(project, id)?;
    if !project.tabs[index].recovered_edits.is_empty()
        || project.tabs[index].transaction_interrupted
    {
        return Err(
            "This tab holds recovered unsent row edits. Review and close it in Taube.".into(),
        );
    }
    project.tabs.remove(index);
    if project.active_tab_id == id {
        project.active_tab_id = project
            .tabs
            .first()
            .map(|tab| tab.id.clone())
            .unwrap_or_default();
    }
    Ok(())
}

fn connection_view(source: &ImportedSource) -> Value {
    let config = serde_json::to_value(&source.config).unwrap_or_default();
    let mut view = json!({ "id": source.id, "requiresPassword": source.requires_password });
    copy_keys(&mut view, &config, &CONNECTION_KEYS);
    view["mcpAccess"] = json!(source.config.mcp_access);
    if !config["ssh"].is_null() {
        view["ssh"] = json!({});
        copy_keys(&mut view["ssh"], &config["ssh"], &SSH_KEYS);
    }
    view
}

fn project_summary(project: &ProjectWorkspace, open: &BTreeSet<String>) -> Value {
    json!({
        "id": project.id,
        "name": project.name,
        "openInWindow": open.contains(&project.id),
        "connections": project.profiles.len(),
        "tabs": project.tabs.len(),
    })
}

fn project_view(project: &ProjectWorkspace, open: &BTreeSet<String>) -> Value {
    let mut view = project_summary(project, open);
    view["connections"] = project.profiles.iter().map(connection_view).collect();
    view["tabs"] = project
        .tabs
        .iter()
        .map(|tab| {
            json!({
                "id": tab.id,
                "name": tab.name,
                "sql": tab.sql,
                "connectionId": tab.data_source_id,
                "schema": tab.schema_name,
            })
        })
        .collect();
    view
}

pub fn call(
    workspace: &mut WorkspaceState,
    open: &BTreeSet<String>,
    tool: &str,
    arguments: &Value,
) -> Result<(Value, bool), String> {
    match tool {
        "list_projects" => Ok((
            workspace
                .projects
                .iter()
                .map(|project| project_summary(project, open))
                .collect(),
            false,
        )),
        "get_project" => {
            let index = project_index(workspace, text(arguments, "project")?)?;
            Ok((project_view(&workspace.projects[index], open), false))
        }
        "create_project" => {
            let name = text(arguments, "name")?.trim();
            require_free_name(workspace, name, None)?;
            let mut project = ProjectWorkspace {
                id: new_id(),
                name: name.into(),
                profiles: Vec::new(),
                tabs: Vec::new(),
                active_tab_id: String::new(),
                history: Vec::new(),
                snippets: Vec::new(),
                sidebar_width: None,
                schema_cache: BTreeMap::new(),
            };
            for connection in arguments["connections"].as_array().into_iter().flatten() {
                save_connection(&mut project, connection)?;
            }
            for tab in arguments["tabs"].as_array().into_iter().flatten() {
                save_tab(&mut project, tab)?;
            }
            let view = project_view(&project, open);
            workspace.projects.push(project);
            Ok((view, true))
        }
        "rename_project" => {
            let index = project_index(workspace, text(arguments, "project")?)?;
            let name = text(arguments, "name")?.trim();
            require_free_name(workspace, name, Some(index))?;
            let project = closed_project(workspace, open, arguments)?;
            project.name = name.into();
            Ok((json!({ "projectId": project.id }), true))
        }
        "save_connection" => {
            let project = closed_project(workspace, open, arguments)?;
            let id = save_connection(project, arguments)?;
            Ok((json!({ "projectId": project.id, "connectionId": id }), true))
        }
        "save_tab" => {
            let project = closed_project(workspace, open, arguments)?;
            let id = save_tab(project, arguments)?;
            Ok((json!({ "projectId": project.id, "tabId": id }), true))
        }
        "remove_tab" => {
            let project = closed_project(workspace, open, arguments)?;
            remove_tab(project, text(arguments, "tab")?)?;
            Ok((json!({ "projectId": project.id }), true))
        }
        tool if DATABASE_TOOLS.contains(&tool) => Err(DATABASE_TOOLS_NEED_APPLICATION.into()),
        _ => Err(format!("Unknown tool “{tool}”.")),
    }
}

pub fn shared_database(
    workspace: &WorkspaceState,
    arguments: &Value,
) -> Result<(String, ImportedSource), String> {
    let project = &workspace.projects[project_index(workspace, text(arguments, "project")?)?];
    let source = &project.profiles[connection_index(project, text(arguments, "connection")?)?];
    if !source.config.mcp_access {
        return Err(format!(
            "“{}” is not shared with MCP clients. In Taube, open Data Sources and enable “Allow MCP clients to read this database” for it.",
            source.config.name
        ));
    }
    Ok((project.id.clone(), source.clone()))
}

pub async fn read_database(
    config: ConnectionConfig,
    tool: &str,
    arguments: &Value,
) -> Result<Value, String> {
    use crate::database::{DatabaseService, READ_ONLY_ROW_LIMIT};
    if tool == "server_activity" {
        let activity = DatabaseService::server_activity(config, None)
            .await
            .map_err(|error| error.message)?;
        return serde_json::to_value(activity)
            .map_err(|_| "The activity snapshot could not be encoded.".to_string());
    }
    if tool == "explain_query" {
        return DatabaseService::explain_query_json(config, text(arguments, "sql")?)
            .await
            .map_err(|error| error.message);
    }
    let rows = match tool {
        "list_tables" => {
            DatabaseService::read_only_rows(config, LIST_TABLES_SQL, &[], READ_ONLY_ROW_LIMIT).await
        }
        "describe_table" => {
            let table = [
                text(arguments, "schema")?.to_owned(),
                text(arguments, "table")?.to_owned(),
            ];
            DatabaseService::read_only_rows(config, DESCRIBE_TABLE_SQL, &table, READ_ONLY_ROW_LIMIT)
                .await
        }
        _ => {
            let max_rows = arguments["maxRows"].as_u64().unwrap_or(200) as usize;
            DatabaseService::read_only_rows(config, text(arguments, "sql")?, &[], max_rows).await
        }
    }
    .map_err(|error| error.message)?;
    serde_json::to_value(rows).map_err(|_| "The result could not be encoded.".to_string())
}

pub fn execute(
    directory: &Path,
    open: &BTreeSet<String>,
    tool: &str,
    arguments: &Value,
) -> Result<(Value, bool), String> {
    let path = directory.join("projects.json");
    let mut workspace = projects::load_workspace(&path, &directory.join("connections.json"))?;
    let (result, changed) = call(&mut workspace, open, tool, arguments)?;
    if changed {
        projects::save_workspace(&path, workspace)?;
    }
    Ok((result, changed))
}

fn tools() -> Value {
    let project = json!({ "type": "string", "description": "Project id or exact name." });
    let connection_fields = json!({
        "name": { "type": "string" },
        "host": { "type": "string" },
        "port": { "type": "integer" },
        "database": { "type": "string" },
        "user": { "type": "string" },
        "tls": { "enum": ["disable", "prefer", "require", "verifyca", "verify"], "description": "New connections only. Defaults to prefer." },
        "readOnly": { "type": "boolean" },
        "environment": { "enum": ["development", "staging", "production", null] },
        "searchPath": { "type": ["string", "null"] },
        "ssh": {
            "type": ["object", "null"],
            "description": "SSH tunnel endpoint. Authentication is configured in Taube.",
            "properties": {
                "enabled": { "type": "boolean" },
                "host": { "type": "string" },
                "port": { "type": "integer" },
                "user": { "type": "string" }
            }
        }
    });
    let tab_fields = json!({
        "name": { "type": "string" },
        "sql": { "type": "string" },
        "connection": { "type": ["string", "null"], "description": "Connection id or name in the same project." },
        "schema": { "type": ["string", "null"] }
    });
    let mut saved_connection = connection_fields.clone();
    saved_connection["project"] = project.clone();
    saved_connection["connection"] = json!({ "type": "string", "description": "Id or name of the connection to edit. Omit to add one; host, database and user are then required." });
    saved_connection["liveSync"] = json!({ "type": "boolean", "description": "Pass true to merge into a project currently open in Taube." });
    let mut saved_tab = tab_fields.clone();
    saved_tab["project"] = project.clone();
    saved_tab["tab"] =
        json!({ "type": "string", "description": "Id of the tab to edit. Omit to add one." });
    saved_tab["liveSync"] = json!({ "type": "boolean", "description": "Pass true to merge into a project currently open in Taube." });
    let closed = "Fails while the project is open in a Taube window unless liveSync is true.";
    let shared = "Requires Taube to be running and a connection whose mcpAccess the user enabled in Taube. Runs in a separate read-only transaction; the rows are returned to this client.";
    let database = json!({ "project": project, "connection": { "type": "string", "description": "Connection id or name." } });
    let mut described = database.clone();
    described["schema"] = json!({ "type": "string" });
    described["table"] = json!({ "type": "string" });
    let mut explained = database.clone();
    explained["sql"] = json!({ "type": "string", "description": "One SQL statement to inspect with EXPLAIN (FORMAT JSON) without executing mutations." });
    let mut queried = database.clone();
    queried["sql"] = json!({ "type": "string", "description": "One SELECT, VALUES or WITH query without parameters." });
    queried["maxRows"] = json!({ "type": "integer", "description": "1 to 1000. Defaults to 200." });
    json!([
        {
            "name": "list_tables",
            "description": format!("List the tables and views of a connection's database. {shared}"),
            "inputSchema": { "type": "object", "properties": database, "required": ["project", "connection"] }
        },
        {
            "name": "describe_table",
            "description": format!("List a table's columns with types, defaults, constraints and comments. {shared}"),
            "inputSchema": { "type": "object", "properties": described, "required": ["project", "connection", "schema", "table"] }
        },
        {
            "name": "run_query",
            "description": format!("Run one read-only query and return up to maxRows rows as text values, at most 1 MiB. {shared}"),
            "inputSchema": { "type": "object", "properties": queried, "required": ["project", "connection", "sql"] }
        },
        {
            "name": "explain_query",
            "description": format!("Return PostgreSQL EXPLAIN (FORMAT JSON) query plan without executing ANALYZE. {shared}"),
            "inputSchema": { "type": "object", "properties": explained, "required": ["project", "connection", "sql"] }
        },
        {
            "name": "server_activity",
            "description": format!("Inspect active PostgreSQL client sessions and lock waiters via pg_stat_activity. {shared}"),
            "inputSchema": { "type": "object", "properties": database, "required": ["project", "connection"] }
        },
        {
            "name": "list_projects",
            "description": "List Taube projects and whether each is open in a window.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "get_project",
            "description": "Read a project's connection settings and SQL tabs. Passwords are never included.",
            "inputSchema": { "type": "object", "properties": { "project": project }, "required": ["project"] }
        },
        {
            "name": "create_project",
            "description": "Create a project, optionally with connections and SQL tabs. Passwords cannot be set; the user enters them in Taube. Nothing is executed.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "connections": { "type": "array", "items": { "type": "object", "properties": connection_fields, "required": ["host", "database", "user"] } },
                    "tabs": { "type": "array", "items": { "type": "object", "properties": tab_fields } }
                },
                "required": ["name"]
            }
        },
        {
            "name": "rename_project",
            "description": format!("Rename a project. {closed}"),
            "inputSchema": { "type": "object", "properties": { "project": project, "name": { "type": "string" }, "liveSync": { "type": "boolean" } }, "required": ["project", "name"] }
        },
        {
            "name": "save_connection",
            "description": format!("Add a connection to a project or edit one. Only the given fields change. Passwords cannot be set. {closed}"),
            "inputSchema": { "type": "object", "properties": saved_connection, "required": ["project"] }
        },
        {
            "name": "save_tab",
            "description": format!("Add a SQL draft tab to a project or edit one. Only the given fields change. Nothing is executed. {closed}"),
            "inputSchema": { "type": "object", "properties": saved_tab, "required": ["project"] }
        },
        {
            "name": "remove_tab",
            "description": format!("Remove a SQL tab and its draft from a project. {closed}"),
            "inputSchema": { "type": "object", "properties": { "project": project, "tab": { "type": "string" } }, "required": ["project", "tab"] }
        }
    ])
}

#[cfg(test)]
mod tests;
