use crate::database::AppError;
use serde::Serialize;
use std::collections::HashMap;
use tokio_postgres::Client;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaColumn {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub default_expression: Option<String>,
    pub identity: String,
    pub identity_options: Option<String>,
    pub generated: String,
    pub collation: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaConstraint {
    pub name: String,
    pub kind: String,
    pub definition: String,
    pub columns: Vec<String>,
    pub referenced_schema: Option<String>,
    pub referenced_table: Option<String>,
    pub referenced_columns: Vec<String>,
    pub on_update: String,
    pub on_delete: String,
    pub r#match: String,
    pub deferrable: bool,
    pub initially_deferred: bool,
    pub validated: bool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaIndex {
    pub name: String,
    pub unique: bool,
    pub method: String,
    pub columns: Vec<String>,
    pub definition: String,
    pub predicate: Option<String>,
    pub supported: bool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaTable {
    pub schema: String,
    pub name: String,
    pub kind: String,
    pub columns: Vec<SchemaColumn>,
    pub constraints: Vec<SchemaConstraint>,
    pub indexes: Vec<SchemaIndex>,
    pub warnings: Vec<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaSnapshot {
    pub schema: String,
    pub database: String,
    pub server_version: String,
    pub captured_at: String,
    pub tables: Vec<SchemaTable>,
    pub warnings: Vec<String>,
}

pub fn validate_schema(schema: &str) -> Result<(), AppError> {
    if schema.is_empty() || schema.len() > 512 || schema.contains('\0') {
        return Err(AppError::message("Choose an exact PostgreSQL schema name."));
    }
    Ok(())
}

pub(crate) async fn comparison_rows(
    client: &Client,
    schema: &str,
    table: &str,
) -> Result<crate::database::StatementResult, AppError> {
    let exists = client.query_opt(
        "SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname::text=$1 AND c.relname::text=$2 AND c.relkind IN ('r','p')",
        &[&schema,&table],
    ).await?;
    if exists.is_none() {
        return Err(AppError::message(
            "The selected table is no longer available. Refresh the comparison.",
        ));
    }
    let sql = format!(
        "SELECT * FROM {}.{} LIMIT 5001",
        crate::grid::quote(schema),
        crate::grid::quote(table)
    );
    let result = crate::grid::read_result(client, &sql).await?;
    result.statements.into_iter().next().filter(|s| !s.truncated)
        .ok_or_else(|| AppError::message("Compare tables with up to 5,000 visible rows and 32 MiB of display data per side. No partial comparison was made."))
}

pub async fn snapshot(client: &Client, schema: String) -> Result<SchemaSnapshot, AppError> {
    validate_schema(&schema)?;
    if client.query_opt("SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname::text=$1 AND pg_catalog.has_schema_privilege(oid,'USAGE')", &[&schema]).await?.is_none() {
        return Err(AppError::message("This schema does not exist or is not accessible."));
    }
    client
        .batch_execute("SET LOCAL search_path = pg_catalog")
        .await?;
    let context = client
        .query_one(
            "SELECT pg_catalog.current_database(), pg_catalog.current_setting('server_version'), pg_catalog.clock_timestamp()::pg_catalog.text",
            &[],
        )
        .await?;
    let rows = client.query("SELECT c.oid,c.relname::pg_catalog.text,c.relkind::pg_catalog.text,c.relpersistence::pg_catalog.text,c.relispartition,c.relrowsecurity,EXISTS(SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid=c.oid),EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname::pg_catalog.text=$1 AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname LIMIT 501", &[&schema]).await?;
    if rows.len() > 500 {
        return Err(AppError::message(
            "Schema design supports up to 500 relations per snapshot. Choose a smaller schema.",
        ));
    }
    let oids: Vec<u32> = rows.iter().map(|row| row.get(0)).collect();
    let mut columns_by_table: HashMap<u32, Vec<SchemaColumn>> = HashMap::new();
    let mut constraints_by_table: HashMap<u32, Vec<SchemaConstraint>> = HashMap::new();
    let mut indexes_by_table: HashMap<u32, Vec<SchemaIndex>> = HashMap::new();
    if !oids.is_empty() {
        let column_rows = client.query("SELECT a.attrelid,a.attname::pg_catalog.text,pg_catalog.format_type(a.atttypid,a.atttypmod),NOT a.attnotnull,pg_catalog.pg_get_expr(d.adbin,d.adrelid),a.attidentity::pg_catalog.text,a.attgenerated::pg_catalog.text,CASE WHEN a.attcollation<>0 AND a.attcollation<>t.typcollation THEN pg_catalog.quote_ident(cn.nspname)||'.'||pg_catalog.quote_ident(co.collname) END,CASE WHEN a.attidentity<>'' THEN (SELECT 'START WITH '||s.seqstart||' INCREMENT BY '||s.seqincrement||' MINVALUE '||s.seqmin||' MAXVALUE '||s.seqmax||' CACHE '||s.seqcache||CASE WHEN s.seqcycle THEN ' CYCLE' ELSE ' NO CYCLE' END FROM pg_catalog.pg_depend dep JOIN pg_catalog.pg_sequence s ON s.seqrelid=dep.objid WHERE dep.refobjid=a.attrelid AND dep.refobjsubid=a.attnum AND dep.deptype='i' AND dep.classid='pg_catalog.pg_class'::pg_catalog.regclass) END FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid=a.atttypid LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum LEFT JOIN pg_catalog.pg_collation co ON co.oid=a.attcollation LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid=co.collnamespace WHERE a.attrelid=ANY($1::oid[]) AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attrelid,a.attnum", &[&oids]).await?;
        for row in column_rows {
            columns_by_table
                .entry(row.get(0))
                .or_default()
                .push(SchemaColumn {
                    name: row.get(1),
                    data_type: row.get(2),
                    nullable: row.get(3),
                    default_expression: row.get(4),
                    identity: row.get(5),
                    generated: row.get(6),
                    collation: row.get(7),
                    identity_options: row.get(8),
                });
        }
        let constraint_rows = client.query("SELECT c.conrelid,c.conname::pg_catalog.text,c.contype::pg_catalog.text,pg_catalog.pg_get_constraintdef(c.oid,true),ARRAY(SELECT a.attname::pg_catalog.text FROM pg_catalog.unnest(c.conkey) WITH ORDINALITY k(attnum,ord) JOIN pg_catalog.pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum ORDER BY ord),n.nspname::pg_catalog.text,r.relname::pg_catalog.text,ARRAY(SELECT a.attname::pg_catalog.text FROM pg_catalog.unnest(c.confkey) WITH ORDINALITY k(attnum,ord) JOIN pg_catalog.pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum ORDER BY ord),c.confupdtype::pg_catalog.text,c.confdeltype::pg_catalog.text,c.confmatchtype::pg_catalog.text,c.condeferrable,c.condeferred,c.convalidated FROM pg_catalog.pg_constraint c LEFT JOIN pg_catalog.pg_class r ON r.oid=c.confrelid LEFT JOIN pg_catalog.pg_namespace n ON n.oid=r.relnamespace WHERE c.conrelid=ANY($1::oid[]) ORDER BY c.conrelid,c.conname", &[&oids]).await?;
        for row in constraint_rows {
            constraints_by_table
                .entry(row.get(0))
                .or_default()
                .push(SchemaConstraint {
                    name: row.get(1),
                    kind: row.get(2),
                    definition: row.get(3),
                    columns: row.get(4),
                    referenced_schema: row.get(5),
                    referenced_table: row.get(6),
                    referenced_columns: row.get(7),
                    on_update: row.get(8),
                    on_delete: row.get(9),
                    r#match: row.get(10),
                    deferrable: row.get(11),
                    initially_deferred: row.get(12),
                    validated: row.get(13),
                });
        }
        let index_rows = client.query("SELECT i.indrelid,ic.relname::pg_catalog.text,i.indisunique,am.amname::pg_catalog.text,ARRAY(SELECT a.attname::pg_catalog.text FROM pg_catalog.unnest(i.indkey) WITH ORDINALITY k(attnum,ord) JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum ORDER BY ord),pg_catalog.pg_get_indexdef(i.indexrelid),pg_catalog.pg_get_expr(i.indpred,i.indrelid),i.indexprs IS NULL AND i.indpred IS NULL AND i.indnatts=i.indnkeyatts AND NOT COALESCE((pg_catalog.to_jsonb(i)->>'indnullsnotdistinct')::boolean,false) AND i.indisvalid AND ic.reloptions IS NULL AND ic.reltablespace=0 AND NOT EXISTS(SELECT 1 FROM pg_catalog.unnest(i.indoption) o WHERE o<>0) AND NOT EXISTS(SELECT 1 FROM pg_catalog.unnest(i.indclass) k JOIN pg_catalog.pg_opclass op ON op.oid=k WHERE NOT op.opcdefault) AND NOT EXISTS(SELECT 1 FROM ROWS FROM (pg_catalog.unnest(i.indkey),pg_catalog.unnest(i.indcollation)) k(attnum,collation_oid) JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum WHERE k.collation_oid<>a.attcollation) FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class ic ON ic.oid=i.indexrelid JOIN pg_catalog.pg_am am ON am.oid=ic.relam WHERE i.indrelid=ANY($1::oid[]) AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conindid=i.indexrelid) ORDER BY i.indrelid,ic.relname", &[&oids]).await?;
        for row in index_rows {
            indexes_by_table
                .entry(row.get(0))
                .or_default()
                .push(SchemaIndex {
                    name: row.get(1),
                    unique: row.get(2),
                    method: row.get(3),
                    columns: row.get(4),
                    definition: row.get(5),
                    predicate: row.get(6),
                    supported: row.get(7),
                });
        }
    }
    let mut tables = Vec::new();
    for row in rows {
        let oid: u32 = row.get(0);
        let mut warnings = Vec::new();
        let kind: String = row.get(2);
        if kind != "r" || row.get::<_, bool>(4) || row.get::<_, bool>(6) {
            warnings.push("Views, partitions, foreign tables and inheritance are shown for reference; their DDL is not generated.".into());
        }
        if row.get::<_, String>(3) != "p" {
            warnings.push("Temporary and unlogged table persistence is not generated.".into());
        }
        if row.get::<_, bool>(5) {
            warnings.push("Row security policies are not compared or generated.".into());
        }
        if row.get::<_, bool>(7) {
            warnings.push("User triggers are not compared or generated.".into());
        }
        tables.push(SchemaTable {
            schema: schema.clone(),
            name: row.get(1),
            kind,
            columns: columns_by_table.remove(&oid).unwrap_or_default(),
            constraints: constraints_by_table.remove(&oid).unwrap_or_default(),
            indexes: indexes_by_table.remove(&oid).unwrap_or_default(),
            warnings,
        });
    }
    let result = SchemaSnapshot { schema, database: context.get(0), server_version: context.get(1), captured_at: context.get(2), tables, warnings: vec!["Comparison covers table columns, ordinary indexes and constraints. It excludes privileges, ownership, comments, routines, sequences outside identity columns, policies, triggers, storage settings and data. Expressions may reference dependencies outside the selected schema.".into()] };
    if serde_json::to_vec(&result)
        .map_err(|_| AppError::message("Could not encode schema structure."))?
        .len()
        > 16 * 1024 * 1024
    {
        return Err(AppError::message(
            "The schema structure exceeds the 16 MiB review limit.",
        ));
    }
    Ok(result)
}
