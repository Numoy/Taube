use super::{
    AppError, Connected, DatabaseTypeInfo, ForeignKeyInfo, RoutineInfo, SchemaInfo, TableInfo,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogRelation {
    pub schema: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum CatalogLoadRequest {
    Summary,
    Full,
    Details {
        tables: Vec<CatalogRelation>,
        schemas: Vec<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogState {
    pub complete: bool,
    pub loaded_tables: Vec<String>,
    pub loaded_schemas: Vec<String>,
    #[serde(default)]
    pub stale: bool,
}

impl CatalogLoadRequest {
    pub fn validate(&self) -> Result<(), AppError> {
        if let Self::Details { tables, schemas } = self {
            let valid =
                |value: &str| !value.is_empty() && value.len() <= 512 && !value.contains('\0');
            if tables.len() > 32
                || schemas.len() > 16
                || tables
                    .iter()
                    .any(|table| !valid(&table.schema) || !valid(&table.name))
                || schemas.iter().any(|schema| !valid(schema))
            {
                return Err(AppError::message(
                    "Request at most 32 catalog tables and 16 schemas with valid names.",
                ));
            }
        }
        Ok(())
    }
}

pub(super) async fn load(
    connection: &Connected,
    request: CatalogLoadRequest,
) -> Result<SchemaInfo, AppError> {
    match request {
        CatalogLoadRequest::Full => super::introspect(connection).await,
        CatalogLoadRequest::Summary => summary(connection).await,
        CatalogLoadRequest::Details { tables, schemas } => {
            details(connection, tables, schemas).await
        }
    }
}

async fn summary(connection: &Connected) -> Result<SchemaInfo, AppError> {
    let search_path = super::metadata::session_search_path(connection).await?;
    let schemas = connection.control.client.query(
        "SELECT nspname::text FROM pg_catalog.pg_namespace WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname NOT LIKE 'pg_toast%' AND nspname NOT LIKE 'pg_temp_%' AND pg_catalog.has_schema_privilege(oid, 'USAGE') ORDER BY nspname", &[],
    ).await?.iter().map(|row| row.get(0)).collect();
    let extensions = super::introspect_extensions(connection).await?;
    let tables = connection.control.client.query(
        "SELECT n.nspname::text, c.relname::text, c.relkind::text,
        NULLIF(pg_catalog.left(pg_catalog.obj_description(c.oid, 'pg_class'), 1024), '') ||
            CASE WHEN pg_catalog.length(pg_catalog.obj_description(c.oid, 'pg_class')) > 1024 THEN '…' ELSE '' END
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'v', 'm', 'f', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%' AND pg_catalog.has_schema_privilege(n.oid, 'USAGE') ORDER BY n.nspname, c.relname", &[],
    ).await?.iter().map(|row| TableInfo {
        schema: row.get(0), name: row.get(1), columns: vec![], comment: row.get(3), unique_keys: vec![], unique_keys_truncated: false,
        kind: match row.get::<_, String>(2).as_str() { "v" => "view", "m" => "materialized view", "f" => "foreign table", "p" => "partitioned table", _ => "table" }.to_owned(),
        ..Default::default()
    }).collect();
    Ok(SchemaInfo {
        schemas,
        search_path,
        tables,
        routines: vec![],
        foreign_keys: vec![],
        types: vec![],
        extensions,
        catalog: Some(CatalogState {
            complete: false,
            loaded_tables: vec![],
            loaded_schemas: vec![],
            stale: false,
        }),
        ..Default::default()
    })
}

async fn details(
    connection: &Connected,
    relations: Vec<CatalogRelation>,
    schemas: Vec<String>,
) -> Result<SchemaInfo, AppError> {
    let mut tables = Vec::new();
    for relation in &relations {
        tables.extend(
            super::introspect_relations(connection, Some((&relation.schema, &relation.name)))
                .await?,
        );
    }
    let table_schemas: Vec<&str> = relations
        .iter()
        .map(|relation| relation.schema.as_str())
        .collect();
    let table_names: Vec<&str> = relations
        .iter()
        .map(|relation| relation.name.as_str())
        .collect();
    let routines = connection.control.client.query(
        "SELECT n.nspname::text, p.proname::text, pg_catalog.pg_get_function_identity_arguments(p.oid),
        COALESCE(pg_catalog.pg_get_function_result(p.oid), 'void'), p.prokind::text FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp_%' AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
        AND pg_catalog.has_function_privilege(p.oid, 'EXECUTE')
        AND n.nspname::text = ANY($1::text[])
        AND (n.nspname <> 'pg_catalog' OR p.prokind IN ('f', 'a', 'w'))
        ORDER BY n.nspname, p.proname, p.oid", &[&schemas],
    ).await?.iter().map(|row| RoutineInfo {
        schema: row.get(0), name: row.get(1), arguments: row.get(2), return_type: row.get(3),
        kind: Some(match row.get::<_, String>(4).as_str() {
            "p" => "procedure", "a" => "aggregate", "w" => "window", _ => "function",
        }.to_owned()),
    }).collect();
    let foreign_keys = connection.control.client.query(
        "SELECT ns.nspname::text, rel.relname::text,
        pg_catalog.array_agg(src.attname::text ORDER BY keys.ordinality),
        target_ns.nspname::text, target.relname::text,
        pg_catalog.array_agg(dst.attname::text ORDER BY keys.ordinality)
        FROM pg_catalog.pg_constraint fk
        JOIN pg_catalog.pg_class rel ON rel.oid = fk.conrelid
        JOIN pg_catalog.pg_namespace ns ON ns.oid = rel.relnamespace
        JOIN pg_catalog.pg_class target ON target.oid = fk.confrelid
        JOIN pg_catalog.pg_namespace target_ns ON target_ns.oid = target.relnamespace
        CROSS JOIN LATERAL ROWS FROM (pg_catalog.unnest(fk.conkey), pg_catalog.unnest(fk.confkey)) WITH ORDINALITY AS keys(src, dst, ordinality)
        JOIN pg_catalog.pg_attribute src ON src.attrelid = rel.oid AND src.attnum = keys.src
        JOIN pg_catalog.pg_attribute dst ON dst.attrelid = target.oid AND dst.attnum = keys.dst
        WHERE fk.contype = 'f' AND EXISTS (SELECT 1 FROM ROWS FROM (pg_catalog.unnest($1::text[]), pg_catalog.unnest($2::text[])) AS requested(schema_name, table_name) WHERE requested.schema_name = ns.nspname::text AND requested.table_name = rel.relname::text)
        AND ns.nspname NOT IN ('pg_catalog', 'information_schema')
        AND ns.nspname NOT LIKE 'pg_toast%' AND ns.nspname NOT LIKE 'pg_temp_%'
        AND pg_catalog.has_schema_privilege(ns.oid, 'USAGE') AND pg_catalog.has_schema_privilege(target_ns.oid, 'USAGE')
        GROUP BY fk.oid, ns.nspname, rel.relname, target_ns.nspname, target.relname
        ORDER BY ns.nspname, rel.relname, fk.oid", &[&table_schemas, &table_names],
    ).await?.iter().map(|row| ForeignKeyInfo {
        schema: row.get(0), table: row.get(1), columns: row.get(2),
        referenced_schema: row.get(3), referenced_table: row.get(4), referenced_columns: row.get(5),
    }).collect();
    let types = connection.control.client.query(
        "SELECT n.nspname::text, t.typname::text,
        CASE t.typtype WHEN 'e' THEN 'enum' WHEN 'd' THEN 'domain' WHEN 'c' THEN 'composite'
        WHEN 'r' THEN 'range' WHEN 'm' THEN 'multirange' WHEN 'p' THEN 'pseudo' ELSE 'type' END,
        ARRAY(SELECT e.enumlabel::text FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder)
        FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
        WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp_%' AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
        AND n.nspname::text = ANY($1::text[])
        AND pg_catalog.has_type_privilege(t.oid, 'USAGE') AND t.typisdefined
        AND (t.typelem = 0 OR t.typlen <> -1) AND (t.typtype <> 'c' OR c.relkind = 'c')
        ORDER BY n.nspname, t.typname", &[&schemas],
    ).await?.iter().map(|row| DatabaseTypeInfo {
        schema: row.get(0), name: row.get(1), kind: row.get(2), values: row.get(3),
    }).collect();
    let sequences = super::metadata::introspect_sequences(connection, Some(&schemas)).await?;
    Ok(SchemaInfo {
        schemas: vec![],
        search_path: vec![],
        tables,
        routines,
        foreign_keys,
        types,
        extensions: vec![],
        sequences,
        catalog: Some(CatalogState {
            complete: false,
            loaded_tables: relations
                .iter()
                .map(|table| serde_json::json!([&table.schema, &table.name]).to_string())
                .collect(),
            loaded_schemas: schemas,
            stale: false,
        }),
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_requests_bound_work_and_reject_invalid_identifiers() {
        assert!(
            CatalogLoadRequest::Details {
                tables: vec![],
                schemas: vec!["public".into(); 17]
            }
            .validate()
            .is_err()
        );
        assert!(
            CatalogLoadRequest::Details {
                tables: vec![CatalogRelation {
                    schema: "public".into(),
                    name: "bad\0table".into()
                }],
                schemas: vec![]
            }
            .validate()
            .is_err()
        );
        assert!(
            CatalogLoadRequest::Details {
                tables: vec![CatalogRelation {
                    schema: "Mixed Schema".into(),
                    name: "Quoted \"Table".into()
                }],
                schemas: vec!["public".into()]
            }
            .validate()
            .is_ok()
        );
    }
}
