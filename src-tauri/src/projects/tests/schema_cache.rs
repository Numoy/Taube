use super::*;
use std::fs;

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
            "types": [{"schema": "public", "name": "status", "kind": "enum", "values": ["new", "complete"]}],
            "extensions": [{"name": "postgis", "schema": "public", "version": "3.4.2", "comment": "PostGIS geometry and geography spatial types and functions"}]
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
    assert_eq!(first.schema.extensions.len(), 1);
    assert_eq!(first.schema.extensions[0].name, "postgis");
    assert_eq!(first.schema.extensions[0].version, "3.4.2");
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
    let mut document = serde_json::to_value(default_workspace(vec![profile("source")])).unwrap();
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
    cache.schema.foreign_keys =
        vec![serde_json::from_value(json!({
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
    let mut cache = metadata("target", "customers");
    cache.schema.extensions[0].name = "bad\0ext".into();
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
