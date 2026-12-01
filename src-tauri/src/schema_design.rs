use crate::database::AppError;
use serde::Serialize;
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
            "SELECT current_database(), current_setting('server_version'), clock_timestamp()::text",
            &[],
        )
        .await?;
    let rows = client.query("SELECT c.oid,c.relname::text,c.relkind::text,c.relpersistence::text,c.relispartition,c.relrowsecurity,EXISTS(SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid=c.oid),EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname::text=$1 AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname LIMIT 501", &[&schema]).await?;
    if rows.len() > 500 {
        return Err(AppError::message(
            "Schema design supports up to 500 relations per snapshot. Choose a smaller schema.",
        ));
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
        let column_rows = client.query("SELECT a.attname::text,pg_catalog.format_type(a.atttypid,a.atttypmod),NOT a.attnotnull,pg_catalog.pg_get_expr(d.adbin,d.adrelid),a.attidentity::text,a.attgenerated::text,CASE WHEN a.attcollation<>0 AND a.attcollation<>t.typcollation THEN pg_catalog.quote_ident(cn.nspname)||'.'||pg_catalog.quote_ident(co.collname) END,CASE WHEN a.attidentity<>'' THEN (SELECT 'START WITH '||s.seqstart||' INCREMENT BY '||s.seqincrement||' MINVALUE '||s.seqmin||' MAXVALUE '||s.seqmax||' CACHE '||s.seqcache||CASE WHEN s.seqcycle THEN ' CYCLE' ELSE ' NO CYCLE' END FROM pg_catalog.pg_depend dep JOIN pg_catalog.pg_sequence s ON s.seqrelid=dep.objid WHERE dep.refobjid=a.attrelid AND dep.refobjsubid=a.attnum AND dep.deptype='i' AND dep.classid='pg_class'::regclass) END FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid=a.atttypid LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum LEFT JOIN pg_catalog.pg_collation co ON co.oid=a.attcollation LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid=co.collnamespace WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum", &[&oid]).await?;
        let columns = column_rows
            .into_iter()
            .map(|row| SchemaColumn {
                name: row.get(0),
                data_type: row.get(1),
                nullable: row.get(2),
                default_expression: row.get(3),
                identity: row.get(4),
                generated: row.get(5),
                collation: row.get(6),
                identity_options: row.get(7),
            })
            .collect();
        let constraint_rows = client.query("SELECT c.conname::text,c.contype::text,pg_catalog.pg_get_constraintdef(c.oid,true),ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(attnum,ord) JOIN pg_catalog.pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum ORDER BY ord),n.nspname::text,r.relname::text,ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(attnum,ord) JOIN pg_catalog.pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum ORDER BY ord),c.confupdtype::text,c.confdeltype::text,c.confmatchtype::text,c.condeferrable,c.condeferred,c.convalidated FROM pg_catalog.pg_constraint c LEFT JOIN pg_catalog.pg_class r ON r.oid=c.confrelid LEFT JOIN pg_catalog.pg_namespace n ON n.oid=r.relnamespace WHERE c.conrelid=$1 ORDER BY c.conname", &[&oid]).await?;
        let constraints = constraint_rows
            .into_iter()
            .map(|row| SchemaConstraint {
                name: row.get(0),
                kind: row.get(1),
                definition: row.get(2),
                columns: row.get(3),
                referenced_schema: row.get(4),
                referenced_table: row.get(5),
                referenced_columns: row.get(6),
                on_update: row.get(7),
                on_delete: row.get(8),
                r#match: row.get(9),
                deferrable: row.get(10),
                initially_deferred: row.get(11),
                validated: row.get(12),
            })
            .collect();
        let index_rows = client.query("SELECT ic.relname::text,i.indisunique,am.amname::text,ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(attnum,ord) JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum ORDER BY ord),pg_catalog.pg_get_indexdef(i.indexrelid),pg_catalog.pg_get_expr(i.indpred,i.indrelid),i.indexprs IS NULL AND i.indpred IS NULL AND i.indnatts=i.indnkeyatts AND NOT COALESCE((to_jsonb(i)->>'indnullsnotdistinct')::boolean,false) AND i.indisvalid AND ic.reloptions IS NULL AND ic.reltablespace=0 AND NOT EXISTS(SELECT 1 FROM unnest(i.indoption) o WHERE o<>0) AND NOT EXISTS(SELECT 1 FROM unnest(i.indclass) k JOIN pg_catalog.pg_opclass op ON op.oid=k WHERE NOT op.opcdefault) AND NOT EXISTS(SELECT 1 FROM unnest(i.indkey,i.indcollation) k(attnum,collation_oid) JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum WHERE k.collation_oid<>a.attcollation) FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class ic ON ic.oid=i.indexrelid JOIN pg_catalog.pg_am am ON am.oid=ic.relam WHERE i.indrelid=$1 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conindid=i.indexrelid) ORDER BY ic.relname", &[&oid]).await?;
        let indexes = index_rows
            .into_iter()
            .map(|row| SchemaIndex {
                name: row.get(0),
                unique: row.get(1),
                method: row.get(2),
                columns: row.get(3),
                definition: row.get(4),
                predicate: row.get(5),
                supported: row.get(6),
            })
            .collect();
        tables.push(SchemaTable {
            schema: schema.clone(),
            name: row.get(1),
            kind,
            columns,
            constraints,
            indexes,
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
