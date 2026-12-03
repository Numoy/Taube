use super::{AppError, ObjectDefinitionTarget, ObjectKind, ObjectUsage, ObjectUsages, object_oid};
use tokio_postgres::Client;

pub async fn usages(
    client: &Client,
    target: ObjectDefinitionTarget,
) -> Result<ObjectUsages, AppError> {
    target.validate()?;
    let (oid, attribute) = object_oid(client, &target).await?;
    let class = match target.kind {
        ObjectKind::Table | ObjectKind::Column => "pg_catalog.pg_class",
        ObjectKind::Routine => "pg_catalog.pg_proc",
        ObjectKind::Type => "pg_catalog.pg_type",
    };
    let rows=client.query("WITH dependencies AS (SELECT d.classid,d.objid,d.objsubid FROM pg_catalog.pg_depend d WHERE d.refclassid=$1::text::regclass AND d.refobjid=$2 AND ($3::smallint=0 OR d.refobjsubid=$3::smallint) AND d.deptype IN ('n','a')),
        objects AS (
        SELECT CASE WHEN d.objsubid>0 THEN 'column' ELSE 'table' END::text AS kind,n.nspname::text AS schema,c.relname::text AS relation,CASE WHEN d.objsubid>0 THEN a.attname ELSE c.relname END::text AS name,NULL::text AS arguments,NULL::text AS routine_kind,'Catalog relation dependency'::text AS description FROM dependencies d JOIN pg_catalog.pg_class c ON d.classid='pg_catalog.pg_class'::regclass AND c.oid=d.objid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=d.objsubid AND NOT a.attisdropped WHERE c.relkind IN ('r','p','v','m','f')
        UNION ALL SELECT 'table',n.nspname::text,c.relname::text,c.relname::text,NULL,NULL,'View query dependency' FROM dependencies d JOIN pg_catalog.pg_rewrite r ON d.classid='pg_catalog.pg_rewrite'::regclass AND r.oid=d.objid JOIN pg_catalog.pg_class c ON c.oid=r.ev_class JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('v','m')
        UNION ALL SELECT 'column',n.nspname::text,c.relname::text,a.attname::text,NULL,NULL,'Column default or generation dependency' FROM dependencies d JOIN pg_catalog.pg_attrdef adef ON d.classid='pg_catalog.pg_attrdef'::regclass AND adef.oid=d.objid JOIN pg_catalog.pg_class c ON c.oid=adef.adrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=adef.adnum AND NOT a.attisdropped
        UNION ALL SELECT 'table',n.nspname::text,c.relname::text,c.relname::text,NULL,NULL,'Constraint dependency' FROM dependencies d JOIN pg_catalog.pg_constraint k ON d.classid='pg_catalog.pg_constraint'::regclass AND k.oid=d.objid JOIN pg_catalog.pg_class c ON c.oid=k.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        UNION ALL SELECT 'routine',n.nspname::text,NULL,p.proname::text,pg_catalog.pg_get_function_identity_arguments(p.oid),CASE p.prokind WHEN 'p' THEN 'procedure' WHEN 'a' THEN 'aggregate' WHEN 'w' THEN 'window' ELSE 'function' END,'Catalog routine dependency' FROM dependencies d JOIN pg_catalog.pg_proc p ON d.classid='pg_catalog.pg_proc'::regclass AND p.oid=d.objid JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE pg_catalog.has_function_privilege(p.oid,'EXECUTE')
        UNION ALL SELECT 'type',n.nspname::text,NULL,t.typname::text,NULL,NULL,'Catalog type dependency' FROM dependencies d JOIN pg_catalog.pg_type t ON d.classid='pg_catalog.pg_type'::regclass AND t.oid=d.objid JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace WHERE t.typtype IN ('e','d','c','r') AND (t.typrelid=0 OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid=t.typrelid AND c.relkind='c')))
        SELECT DISTINCT kind,schema,relation,name,arguments,routine_kind,description FROM objects WHERE name IS NOT NULL AND pg_catalog.has_schema_privilege(schema,'USAGE') ORDER BY schema,name,kind,arguments LIMIT 1001", &[&class,&oid,&attribute]).await?;
    let mut entries: Vec<ObjectUsage> = Vec::new();
    for row in rows {
        let kind: String = row.get(0);
        let schema: String = row.get(1);
        let relation: Option<String> = row.get(2);
        let name: String = row.get(3);
        let object = ObjectDefinitionTarget {
            kind: match kind.as_str() {
                "column" => ObjectKind::Column,
                "routine" => ObjectKind::Routine,
                "type" => ObjectKind::Type,
                _ => ObjectKind::Table,
            },
            schema,
            name,
            table: if kind == "column" { relation } else { None },
            arguments: row.get(4),
            routine_kind: row.get(5),
        };
        if object.kind == target.kind
            && object.schema == target.schema
            && object.name == target.name
            && object.table == target.table
            && object.arguments == target.arguments
        {
            continue;
        }
        let label = format!(
            "{}.{}{}",
            object.schema,
            object
                .table
                .as_ref()
                .map(|table| format!("{table}."))
                .unwrap_or_default(),
            object.name
        );
        let label = if let Some(arguments) = object.arguments.as_ref() {
            format!("{label}({arguments})")
        } else {
            label
        };
        if !entries.iter().any(|entry| entry.target == object) {
            entries.push(ObjectUsage {
                target: object,
                label,
                kind,
                description: row.get(6),
            });
        }
    }
    if matches!(target.kind, ObjectKind::Table | ObjectKind::Column) {
        let foreign=client.query("SELECT n.nspname::text,c.relname::text,k.conname::text,a.attname::text FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL pg_catalog.unnest(k.conkey) WITH ORDINALITY AS keys(local_key,ordinal) JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=keys.local_key WHERE k.contype='f' AND k.confrelid=$1 AND ($2::smallint=0 OR k.confkey[keys.ordinal]=$2::smallint) AND pg_catalog.has_schema_privilege(n.oid,'USAGE') ORDER BY n.nspname,c.relname,k.conname,a.attnum LIMIT 1001", &[&oid,&attribute]).await?;
        for row in foreign {
            let schema: String = row.get(0);
            let table: String = row.get(1);
            let constraint: String = row.get(2);
            let column: String = row.get(3);
            let description = format!("Foreign key {constraint}");
            for object in [
                ObjectDefinitionTarget::object(ObjectKind::Table, &schema, &table),
                ObjectDefinitionTarget::column(&schema, &table, &column),
            ] {
                let label = format!(
                    "{schema}.{}{}",
                    object
                        .table
                        .as_ref()
                        .map(|table| format!("{table}."))
                        .unwrap_or_default(),
                    object.name
                );
                let kind = if object.kind == ObjectKind::Column {
                    "column"
                } else {
                    "table"
                }
                .into();
                if !entries.iter().any(|entry| entry.target == object) {
                    entries.push(ObjectUsage {
                        target: object,
                        label,
                        kind,
                        description: description.clone(),
                    });
                }
            }
        }
    }
    let mut warnings=vec!["Catalog dependencies are not a complete reference search. PostgreSQL does not track every string-language routine body, dynamic SQL, application query or external SQL file.".into()];
    if entries.len() > 1000 {
        entries.truncate(1000);
        warnings.push("Catalog dependencies were limited to 1000 objects.".into());
    }
    Ok(ObjectUsages {
        target,
        entries,
        warnings,
    })
}
