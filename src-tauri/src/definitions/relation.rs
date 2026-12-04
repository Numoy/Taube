use super::{
    AppError, ObjectDefinition, ObjectDefinitionTarget, ObjectKind, Source, missing, qualified,
    quote, unsupported,
};
use tokio_postgres::Client;

pub(super) async fn relation_definition(
    client: &Client,
    target: ObjectDefinitionTarget,
    oid: u32,
) -> Result<ObjectDefinition, AppError> {
    let row = client.query_one("SELECT c.relkind::text,c.relname::text,c.relpersistence::text,c.relispartition,pg_catalog.pg_get_partkeydef(c.oid),pg_catalog.pg_get_expr(c.relpartbound,c.oid),pg_catalog.obj_description(c.oid,'pg_class') FROM pg_catalog.pg_class c WHERE c.oid=$1", &[&oid]).await?;
    let kind: String = row.get(0);
    let name: String = row.get(1);
    let persistence: String = row.get(2);
    let partition: bool = row.get(3);
    if !["r", "p", "v", "m"].contains(&kind.as_str()) {
        return Err(unsupported(
            "Definition source supports ordinary and partitioned tables, views and materialized views. Foreign tables require their server and options and are not reconstructed.",
        ));
    }
    let object = ObjectDefinitionTarget::object(ObjectKind::Table, &target.schema, &name);
    let full = qualified(&target.schema, &name);
    let columns=client.query("SELECT a.attname::text,pg_catalog.format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attidentity::text,a.attgenerated::text,pg_catalog.pg_get_expr(d.adbin,d.adrelid),pg_catalog.col_description(a.attrelid,a.attnum),a.attnum,a.attislocal, CASE WHEN a.attcollation<>0 AND a.attcollation<>t.typcollation THEN pg_catalog.quote_ident(n.nspname)||'.'||pg_catalog.quote_ident(c.collname) END FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid=a.atttypid LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum LEFT JOIN pg_catalog.pg_collation c ON c.oid=a.attcollation LEFT JOIN pg_catalog.pg_namespace n ON n.oid=c.collnamespace WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum", &[&oid]).await?;
    let parents=client.query("SELECT n.nspname::text,c.relname::text FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class c ON c.oid=i.inhparent JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE i.inhrelid=$1 ORDER BY i.inhseqno", &[&oid]).await?;
    let mut source = Source::default();
    source.push(if kind == "v" {
        "CREATE VIEW "
    } else if kind == "m" {
        "CREATE MATERIALIZED VIEW "
    } else if persistence == "t" {
        "CREATE TEMP TABLE "
    } else if persistence == "u" {
        "CREATE UNLOGGED TABLE "
    } else {
        "CREATE TABLE "
    });
    source.object(object.clone());
    if kind == "v" || kind == "m" {
        source.push(" (\n");
        for (at, column) in columns.iter().enumerate() {
            if at > 0 {
                source.push(",\n");
            }
            source.push("    ");
            source.declaration(ObjectDefinitionTarget::column(
                &target.schema,
                &name,
                column.get::<_, &str>(0),
            ));
        }
        source.push("\n) AS\n");
        let definition: String = client
            .query_one("SELECT pg_catalog.pg_get_viewdef($1::oid,true)", &[&oid])
            .await?
            .get(0);
        source.push(definition.trim_end_matches(';'));
        source.push(if kind == "m" {
            "\nWITH NO DATA;\n"
        } else {
            ";\n"
        });
    } else if partition {
        let parent = parents.first().ok_or_else(missing)?;
        let bound = row.get::<_, Option<String>>(5).ok_or_else(missing)?;
        source.push(&format!(
            " PARTITION OF {} {}",
            qualified(parent.get(0), parent.get(1)),
            bound
        ));
        if kind == "p"
            && let Some(partkey) = row.get::<_, Option<String>>(4)
        {
            source.push(&format!(" PARTITION BY {partkey}"));
        }
        source.push(";\n");
    } else {
        source.push(" (\n");
        let mut count = 0;
        for column in &columns {
            if !parents.is_empty() && !column.get::<_, bool>(8) {
                continue;
            }
            if count > 0 {
                source.push(",\n");
            }
            count += 1;
            source.push("    ");
            let column_name: String = column.get(0);
            source.declaration(ObjectDefinitionTarget::column(
                &target.schema,
                &name,
                &column_name,
            ));
            source.push(&format!(" {}", column.get::<_, String>(1)));
            if let Some(collation) = column.get::<_, Option<String>>(9) {
                source.push(&format!(" COLLATE {collation}"));
            }
            let identity: String = column.get(3);
            let generated: String = column.get(4);
            let default: Option<String> = column.get(5);
            if !identity.is_empty() {
                source.push(if identity == "a" {
                    " GENERATED ALWAYS AS IDENTITY"
                } else {
                    " GENERATED BY DEFAULT AS IDENTITY"
                });
                if let Some(sequence)=client.query_opt("SELECT s.seqstart,s.seqincrement,s.seqmin,s.seqmax,s.seqcache,s.seqcycle FROM pg_catalog.pg_sequence s JOIN pg_catalog.pg_depend d ON d.classid='pg_catalog.pg_class'::regclass AND d.objid=s.seqrelid AND d.refclassid='pg_catalog.pg_class'::regclass WHERE d.refobjid=$1 AND d.refobjsubid=$2 AND d.deptype='i'", &[&oid,&i32::from(column.get::<_,i16>(7))]).await? { source.push(&format!(" (START WITH {} INCREMENT BY {} MINVALUE {} MAXVALUE {} CACHE {} {})",sequence.get::<_,i64>(0),sequence.get::<_,i64>(1),sequence.get::<_,i64>(2),sequence.get::<_,i64>(3),sequence.get::<_,i64>(4),if sequence.get::<_,bool>(5) {"CYCLE"}else{"NO CYCLE"})); }
            } else if !generated.is_empty() {
                if let Some(default) = default {
                    let mode = if generated == "v" {
                        "VIRTUAL"
                    } else {
                        "STORED"
                    };
                    source.push(&format!(" GENERATED ALWAYS AS ({default}) {mode}"));
                }
            } else if let Some(default) = default {
                source.push(&format!(" DEFAULT {default}"));
            }
            if column.get::<_, bool>(2) {
                source.push(" NOT NULL");
            }
        }
        let constraints=client.query("SELECT conname::text,pg_catalog.pg_get_constraintdef(oid,true) FROM pg_catalog.pg_constraint WHERE conrelid=$1 AND conislocal ORDER BY conname", &[&oid]).await?;
        for constraint in constraints {
            if count > 0 {
                source.push(",\n");
            }
            count += 1;
            source.push(&format!(
                "    CONSTRAINT {} {}",
                quote(constraint.get(0)),
                constraint.get::<_, String>(1)
            ));
        }
        source.push("\n)");
        if !parents.is_empty() {
            source.push(&format!(
                " INHERITS ({})",
                parents
                    .iter()
                    .map(|parent| qualified(parent.get(0), parent.get(1)))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        if kind == "p"
            && let Some(partkey) = row.get::<_, Option<String>>(4)
        {
            source.push(&format!(" PARTITION BY {partkey}"));
        }
        source.push(";\n");
    }
    let indexes=client.query("SELECT i.indexrelid,pg_catalog.pg_get_indexdef(i.indexrelid),n.nspname::text,c.relname::text,pg_catalog.obj_description(i.indexrelid,'pg_class') FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE i.indrelid=$1 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conindid=i.indexrelid AND k.conrelid=$1) ORDER BY c.relname", &[&oid]).await?;
    for index in indexes {
        source.push(&format!("\n{};\n", index.get::<_, String>(1)));
        source.comment(
            "INDEX",
            &qualified(index.get(2), index.get(3)),
            index.get(4),
        );
    }
    source.comment(
        if kind == "v" {
            "VIEW"
        } else if kind == "m" {
            "MATERIALIZED VIEW"
        } else {
            "TABLE"
        },
        &full,
        row.get(6),
    );
    for column in columns {
        source.comment(
            "COLUMN",
            &format!("{full}.{}", quote(column.get(0))),
            column.get(6),
        );
    }
    let mut warnings=vec!["Catalog-generated definition source omits ownership, grants, triggers, row-security policies, relation/storage options and dependent objects; it is not a database backup.".into()];
    if !parents.is_empty() {
        warnings.push("Inherited column declarations belong to their parent definition.".into());
    }
    source.finish(
        target,
        full,
        if kind == "v" || kind == "m" {
            "server"
        } else {
            "catalog"
        },
        warnings,
    )
}
