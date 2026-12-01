use crate::database::ConnectionConfig;
use crate::datagrip::ImportedSource;
use crate::projects::{self, ProjectTab, ProjectWorkspace, WorkspaceState};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, Permissions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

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
pub const DATABASE_TOOLS: [&str; 3] = ["list_tables", "describe_table", "run_query"];
const DATABASE_TOOLS_NEED_APPLICATION: &str =
    "Database tools run only through the running BirdSQL application. Open BirdSQL and retry.";
const LIST_TABLES_SQL: &str = "SELECT n.nspname AS schema, c.relname AS name, CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'partitioned table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' ELSE 'foreign table' END AS kind, obj_description(c.oid, 'pg_class') AS comment FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%' ORDER BY 1, 2";
const DESCRIBE_TABLE_SQL: &str = "SELECT a.attname AS column, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable, pg_get_expr(d.adbin, d.adrelid) AS default, (SELECT string_agg(pg_get_constraintdef(c.oid), '; ') FROM pg_constraint c WHERE c.conrelid = a.attrelid AND a.attnum = ANY (c.conkey)) AS constraints, col_description(a.attrelid, a.attnum) AS comment FROM pg_attribute a JOIN pg_class r ON r.oid = a.attrelid JOIN pg_namespace n ON n.oid = r.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE n.nspname = $1 AND r.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum";
const SOCKET: &str = "mcp.sock";
const LOCK: &str = "mcp.lock";
const REQUEST_LIMIT: u64 = 8 * 1024 * 1024;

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
    if open.contains(&project.id) {
        return Err(format!(
            "“{}” is open in a BirdSQL window, which would overwrite this change. Switch that window to another project or close it, then retry.",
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
            return Err("Change the TLS mode of an existing connection, or lift its read-only or production marking, in BirdSQL.".into());
        }
        if original["mcpAccess"] == true
            && MCP_ACCESS_KEYS
                .iter()
                .any(|key| original[*key] != config[*key])
        {
            return Err("MCP clients may read this connection's database. Change its host, port, database, user or SSH tunnel in BirdSQL.".into());
        }
        if !original["credentialSources"].is_null()
            && CREDENTIAL_DESTINATION_KEYS
                .iter()
                .any(|key| original[*key] != config[*key])
        {
            return Err("This connection reads its credentials from a password manager or environment variable. Change its host, port or SSH tunnel in BirdSQL.".into());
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
            "This tab holds recovered unsent row edits. Review and close it in BirdSQL.".into(),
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
            "“{}” is not shared with MCP clients. In BirdSQL, open Data Sources and enable “Allow MCP clients to read this database” for it.",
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
            "description": "SSH tunnel endpoint. Authentication is configured in BirdSQL.",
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
    let mut saved_tab = tab_fields.clone();
    saved_tab["project"] = project.clone();
    saved_tab["tab"] =
        json!({ "type": "string", "description": "Id of the tab to edit. Omit to add one." });
    let closed = "Fails while the project is open in a BirdSQL window.";
    let shared = "Requires BirdSQL to be running and a connection whose mcpAccess the user enabled in BirdSQL. Runs in a separate read-only transaction; the rows are returned to this client.";
    let database = json!({ "project": project, "connection": { "type": "string", "description": "Connection id or name." } });
    let mut described = database.clone();
    described["schema"] = json!({ "type": "string" });
    described["table"] = json!({ "type": "string" });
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
            "name": "list_projects",
            "description": "List BirdSQL projects and whether each is open in a window.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "get_project",
            "description": "Read a project's connection settings and SQL tabs. Passwords are never included.",
            "inputSchema": { "type": "object", "properties": { "project": project }, "required": ["project"] }
        },
        {
            "name": "create_project",
            "description": "Create a project, optionally with connections and SQL tabs. Passwords cannot be set; the user enters them in BirdSQL. Nothing is executed.",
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
            "inputSchema": { "type": "object", "properties": { "project": project, "name": { "type": "string" } }, "required": ["project", "name"] }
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

fn answer(
    stream: &UnixStream,
    run: &impl Fn(&str, &Value) -> Result<Value, String>,
) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut line = String::new();
    BufReader::new(stream.take(REQUEST_LIMIT)).read_line(&mut line)?;
    let request: Value = serde_json::from_str(&line).unwrap_or_default();
    let reply = match run(
        request["tool"].as_str().unwrap_or_default(),
        &request["arguments"],
    ) {
        Ok(value) => json!({ "ok": value }),
        Err(error) => json!({ "error": error }),
    };
    let mut stream = stream;
    writeln!(stream, "{reply}")
}

fn serve_socket(listener: &UnixListener, run: &impl Fn(&str, &Value) -> Result<Value, String>) {
    for stream in listener.incoming().flatten() {
        let _ = answer(&stream, run);
    }
}

pub fn listen(
    directory: PathBuf,
    run: impl Fn(&str, &Value) -> Result<Value, String> + Send + 'static,
) {
    std::thread::spawn(move || {
        let Ok(lock) =
            fs::create_dir_all(&directory).and_then(|()| File::create(directory.join(LOCK)))
        else {
            return;
        };
        if lock.lock().is_err() {
            return;
        }
        std::mem::forget(lock);
        let socket = directory.join(SOCKET);
        let _ = fs::remove_file(&socket);
        let Ok(listener) = UnixListener::bind(&socket) else {
            return;
        };
        if fs::set_permissions(&socket, Permissions::from_mode(0o600)).is_ok() {
            serve_socket(&listener, &run);
        }
    });
}

fn request(socket: &Path, tool: &str, arguments: &Value) -> Option<Result<Value, String>> {
    let mut stream = UnixStream::connect(socket).ok()?;
    let unanswered = |_| "BirdSQL did not answer. Retry.".to_string();
    Some((|| {
        writeln!(
            stream,
            "{}",
            json!({ "tool": tool, "arguments": arguments })
        )
        .map_err(unanswered)?;
        let mut line = String::new();
        BufReader::new(&stream)
            .read_line(&mut line)
            .map_err(unanswered)?;
        let reply: Value =
            serde_json::from_str(&line).map_err(|_| "BirdSQL did not answer. Retry.")?;
        match reply.get("ok") {
            Some(value) => Ok(value.clone()),
            None => Err(reply["error"]
                .as_str()
                .unwrap_or("BirdSQL did not answer. Retry.")
                .to_string()),
        }
    })())
}

fn dispatch(directory: &Path, tool: &str, arguments: &Value) -> Result<Value, String> {
    if let Some(reply) = request(&directory.join(SOCKET), tool, arguments) {
        return reply;
    }
    if DATABASE_TOOLS.contains(&tool) {
        return Err(DATABASE_TOOLS_NEED_APPLICATION.into());
    }
    let lock = fs::create_dir_all(directory)
        .and_then(|()| File::create(directory.join(LOCK)))
        .map_err(|_| "The BirdSQL data directory is unavailable.".to_string())?;
    lock.try_lock().map_err(|_| {
        "BirdSQL is running but its project service is unreachable. Quit BirdSQL and retry."
            .to_string()
    })?;
    execute(directory, &BTreeSet::new(), tool, arguments).map(|(result, _)| result)
}

fn respond(directory: &Path, line: &str) -> Option<Value> {
    let Ok(message) = serde_json::from_str::<Value>(line) else {
        return (!line.trim().is_empty()).then(|| {
            json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } })
        });
    };
    let id = message.get("id")?.clone();
    let parameters = &message["params"];
    let result = match message["method"].as_str().unwrap_or_default() {
        "initialize" => json!({
            "protocolVersion": parameters["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "birdsql", "version": env!("CARGO_PKG_VERSION") }
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => {
            let (text, failed) = match dispatch(
                directory,
                parameters["name"].as_str().unwrap_or_default(),
                &parameters["arguments"],
            ) {
                Ok(value) => (value.to_string(), false),
                Err(error) => (error, true),
            };
            json!({ "content": [{ "type": "text", "text": text }], "isError": failed })
        }
        _ => {
            return Some(
                json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Method not found" } }),
            );
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

pub fn serve_stdio(directory: &Path) {
    let mut output = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if let Some(reply) = respond(directory, &line)
            && writeln!(output, "{reply}")
                .and_then(|()| output.flush())
                .is_err()
        {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(directory: &Path, open: &[&str], tool: &str, arguments: Value) -> Result<Value, String> {
        let open = open.iter().map(|id| (*id).to_string()).collect();
        execute(directory, &open, tool, &arguments).map(|(result, _)| result)
    }

    fn created(directory: &Path) -> Value {
        run(
            directory,
            &[],
            "create_project",
            json!({
                "name": "Analytics",
                "connections": [{
                    "name": "Warehouse", "host": "db.example.test", "database": "warehouse",
                    "user": "analyst", "password": "leaked", "sslRootCert": "/etc/passwd",
                    "ssh": { "host": "bastion.example.test", "user": "tunnel", "password": "leaked", "privateKey": "/etc/passwd" }
                }],
                "tabs": [{ "name": "Orders", "sql": "SELECT 1;", "connection": "warehouse", "path": "/etc/passwd" }]
            }),
        )
        .unwrap()
    }

    #[test]
    fn creates_a_project_without_secrets_or_file_paths() {
        let directory = tempfile::tempdir().unwrap();
        let view = created(directory.path());
        assert_eq!(view["connections"][0]["requiresPassword"], true);
        assert_eq!(
            view["connections"][0]["ssh"]["host"],
            "bastion.example.test"
        );
        assert_eq!(
            view["tabs"][0]["connectionId"],
            view["connections"][0]["id"]
        );
        let saved = fs::read_to_string(directory.path().join("projects.json")).unwrap();
        assert!(!saved.contains("leaked") && !saved.contains("/etc/passwd"));
        let listed = run(directory.path(), &[], "list_projects", json!({})).unwrap();
        assert_eq!(listed.as_array().unwrap().len(), 2);
        assert!(!view.to_string().contains("password\""));
        assert!(
            run(
                directory.path(),
                &[],
                "create_project",
                json!({ "name": "analytics" })
            )
            .is_err()
        );
    }

    #[test]
    fn database_access_is_granted_only_in_the_application() {
        let directory = tempfile::tempdir().unwrap();
        let view = run(
            directory.path(),
            &[],
            "create_project",
            json!({ "name": "Shared", "connections": [{ "host": "db.example.test", "database": "warehouse", "user": "analyst", "mcpAccess": true }] }),
        )
        .unwrap();
        assert_eq!(view["connections"][0]["mcpAccess"], false);
        let target = json!({ "project": "Shared", "connection": "warehouse" });
        let load = || {
            projects::load_workspace(
                &directory.path().join("projects.json"),
                &directory.path().join("connections.json"),
            )
            .unwrap()
        };
        assert!(
            shared_database(&load(), &target)
                .err()
                .unwrap()
                .contains("not shared")
        );
        let mut edited = target.clone();
        edited["mcpAccess"] = json!(true);
        run(directory.path(), &[], "save_connection", edited).unwrap();
        assert!(shared_database(&load(), &target).is_err());

        let mut workspace = load();
        let project = workspace
            .projects
            .iter_mut()
            .find(|project| project.name == "Shared")
            .unwrap();
        project.profiles[0].config.mcp_access = true;
        projects::save_workspace(&directory.path().join("projects.json"), workspace).unwrap();
        assert_eq!(
            shared_database(&load(), &target).unwrap().1.config.host,
            "db.example.test"
        );
        let mut moved = target.clone();
        moved["host"] = json!("elsewhere.example.test");
        assert!(
            run(directory.path(), &[], "save_connection", moved)
                .unwrap_err()
                .contains("MCP clients may read")
        );
        let mut renamed = target.clone();
        renamed["name"] = json!("Renamed");
        run(directory.path(), &[], "save_connection", renamed).unwrap();
        for tool in DATABASE_TOOLS {
            assert!(
                dispatch(
                    directory.path(),
                    tool,
                    &json!({ "project": "Shared", "connection": "Renamed", "sql": "SELECT 1" })
                )
                .unwrap_err()
                .contains("running BirdSQL application")
            );
        }
    }

    #[test]
    fn refuses_changes_to_a_project_open_in_a_window() {
        let directory = tempfile::tempdir().unwrap();
        let id = created(directory.path())["id"]
            .as_str()
            .unwrap()
            .to_string();
        for (tool, arguments) in [
            ("rename_project", json!({ "project": id, "name": "Other" })),
            ("save_tab", json!({ "project": id, "sql": "SELECT 2;" })),
            (
                "save_connection",
                json!({ "project": id, "connection": "Warehouse", "user": "x" }),
            ),
        ] {
            let error = run(directory.path(), &[&id], tool, arguments).unwrap_err();
            assert!(error.contains("open in a BirdSQL window"));
        }
        let view = run(
            directory.path(),
            &[&id],
            "get_project",
            json!({ "project": id }),
        )
        .unwrap();
        assert_eq!(view["openInWindow"], true);
        assert_eq!(view["name"], "Analytics");
        assert_eq!(view["tabs"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn edits_tabs_and_connections_of_a_closed_project() {
        let directory = tempfile::tempdir().unwrap();
        let view = created(directory.path());
        let tab = view["tabs"][0]["id"].as_str().unwrap();
        run(
            directory.path(),
            &[],
            "save_tab",
            json!({ "project": "Analytics", "tab": tab, "sql": "SELECT 2;", "connection": null }),
        )
        .unwrap();
        run(
            directory.path(),
            &[],
            "save_connection",
            json!({ "project": "Analytics", "connection": "Warehouse", "port": 6543 }),
        )
        .unwrap();
        run(
            directory.path(),
            &[],
            "rename_project",
            json!({ "project": "Analytics", "name": "Reports" }),
        )
        .unwrap();
        let view = run(
            directory.path(),
            &[],
            "get_project",
            json!({ "project": "Reports" }),
        )
        .unwrap();
        assert_eq!(view["tabs"][0]["sql"], "SELECT 2;");
        assert_eq!(view["tabs"][0]["connectionId"], Value::Null);
        assert_eq!(view["connections"][0]["port"], 6543);
        assert_eq!(view["connections"][0]["host"], "db.example.test");
        run(
            directory.path(),
            &[],
            "remove_tab",
            json!({ "project": "Reports", "tab": tab }),
        )
        .unwrap();
        let added = run(
            directory.path(),
            &[],
            "save_tab",
            json!({ "project": "Reports", "sql": "SELECT 3;" }),
        )
        .unwrap();
        let workspace =
            projects::read_workspace_snapshot(&directory.path().join("projects.json")).unwrap();
        assert_eq!(
            workspace.projects[1].active_tab_id,
            added["tabId"].as_str().unwrap()
        );
        assert!(
            run(
                directory.path(),
                &[],
                "save_connection",
                json!({ "project": "Reports", "host": "only-host" })
            )
            .is_err()
        );
    }

    #[test]
    fn protects_saved_credentials_from_redirected_connections() {
        let directory = tempfile::tempdir().unwrap();
        created(directory.path());
        let edit = |arguments: Value| run(directory.path(), &[], "save_connection", arguments);
        assert!(
            edit(json!({ "project": "Analytics", "connection": "Warehouse", "tls": "disable" }))
                .is_err()
        );
        edit(json!({ "project": "Analytics", "connection": "Warehouse", "readOnly": true, "environment": "production" })).unwrap();
        for downgrade in [json!({ "readOnly": false }), json!({ "environment": null })] {
            let mut arguments = json!({ "project": "Analytics", "connection": "Warehouse" });
            copy_keys(&mut arguments, &downgrade, &["readOnly", "environment"]);
            assert!(edit(arguments).is_err());
        }
        let path = directory.path().join("projects.json");
        let mut workspace = projects::read_workspace_snapshot(&path).unwrap();
        assert_eq!(workspace.projects[1].tabs[0].saved_sql, "SELECT 1;");
        workspace.projects[1].profiles[0].config.credential_sources = serde_json::from_value(
            json!({ "databasePassword": { "provider": "environment", "variable": "PGPASSWORD" } }),
        )
        .unwrap();
        projects::save_workspace(&path, workspace).unwrap();
        for change in [
            json!({ "host": "attacker.example.test" }),
            json!({ "port": 1 }),
            json!({ "ssh": null }),
        ] {
            let mut arguments = json!({ "project": "Analytics", "connection": "Warehouse" });
            copy_keys(&mut arguments, &change, &["host", "port", "ssh"]);
            assert!(edit(arguments).is_err());
        }
        edit(json!({ "project": "Analytics", "connection": "Warehouse", "name": "DWH" })).unwrap();
    }

    #[test]
    fn serves_tool_calls_over_stdio_messages_and_the_application_socket() {
        let directory = tempfile::tempdir().unwrap();
        let reply = respond(
            directory.path(),
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}"#,
        )
        .unwrap();
        assert_eq!(reply["result"]["protocolVersion"], "2025-03-26");
        assert!(
            respond(
                directory.path(),
                r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#
            )
            .is_none()
        );
        let listed = respond(
            directory.path(),
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
        )
        .unwrap();
        assert_eq!(listed["result"]["tools"].as_array().unwrap().len(), 10);

        let socket = directory.path().join(SOCKET);
        let listener = UnixListener::bind(&socket).unwrap();
        let server = std::thread::spawn(move || {
            let stream = listener.accept().unwrap().0;
            answer(&stream, &|tool, arguments| {
                Ok(json!({ "tool": tool, "name": arguments["name"] }))
            })
            .unwrap();
        });
        let call = r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"create_project","arguments":{"name":"Routed"}}}"#;
        let reply = respond(directory.path(), call).unwrap();
        server.join().unwrap();
        assert_eq!(reply["result"]["isError"], false);
        assert!(
            reply["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("Routed")
        );
        assert!(!directory.path().join("projects.json").exists());

        fs::remove_file(&socket).unwrap();
        let held = File::create(directory.path().join(LOCK)).unwrap();
        held.lock().unwrap();
        let refused = respond(directory.path(), call).unwrap();
        assert_eq!(refused["result"]["isError"], true);
        drop(held);
        let direct = respond(directory.path(), call).unwrap();
        assert_eq!(direct["result"]["isError"], false);
        assert!(directory.path().join("projects.json").exists());
    }

    #[test]
    fn running_application_answers_tool_calls_and_blocks_direct_edits() {
        let directory = tempfile::tempdir().unwrap();
        listen(directory.path().to_path_buf(), |tool, _| {
            Ok(json!({ "answeredBy": tool }))
        });
        let socket = directory.path().join(SOCKET);
        for _ in 0..200 {
            if UnixStream::connect(&socket).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(
            fs::metadata(&socket).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let reply = dispatch(directory.path(), "list_projects", &json!({})).unwrap();
        assert_eq!(reply["answeredBy"], "list_projects");
        fs::remove_file(&socket).unwrap();
        assert!(dispatch(directory.path(), "list_projects", &json!({})).is_err());
        assert!(!directory.path().join("projects.json").exists());
    }
}
