use super::{
    AppError, DefinitionRange, ObjectDefinition, ObjectDefinitionDeclaration,
    ObjectDefinitionTarget, Source, literal, qualified, quote, unsupported,
};
use tokio_postgres::Client;

fn routine_name_range(sql: &str, prefix: &str, name: &str) -> Option<DefinitionRange> {
    let mut cursor = sql.find(prefix)? + prefix.len();
    loop {
        while sql
            .as_bytes()
            .get(cursor)
            .is_some_and(u8::is_ascii_whitespace)
        {
            cursor += 1;
        }
        let start = cursor;
        let quoted = sql.as_bytes().get(cursor) == Some(&b'"');
        if quoted {
            cursor += 1;
            loop {
                let character = *sql.as_bytes().get(cursor)?;
                cursor += 1;
                if character == b'"' {
                    if sql.as_bytes().get(cursor) == Some(&b'"') {
                        cursor += 1;
                    } else {
                        break;
                    }
                }
            }
        } else {
            while sql.as_bytes().get(cursor).is_some_and(|character| {
                !character.is_ascii_whitespace() && !b".(".contains(character)
            }) {
                cursor += 1;
            }
        }
        let end = cursor;
        while sql
            .as_bytes()
            .get(cursor)
            .is_some_and(u8::is_ascii_whitespace)
        {
            cursor += 1;
        }
        if sql.as_bytes().get(cursor) == Some(&b'.') {
            cursor += 1;
            continue;
        }
        let actual = if quoted {
            sql[start + 1..end - 1].replace("\"\"", "\"")
        } else {
            sql[start..end].into()
        };
        return (actual == name).then(|| DefinitionRange {
            from: sql[..start].encode_utf16().count(),
            to: sql[..end].encode_utf16().count(),
        });
    }
}

pub(super) async fn routine_definition(
    client: &Client,
    target: ObjectDefinitionTarget,
    oid: u32,
) -> Result<ObjectDefinition, AppError> {
    let row=client.query_one("SELECT p.prokind::text,pg_catalog.pg_get_function_identity_arguments(p.oid),pg_catalog.obj_description(p.oid,'pg_proc') FROM pg_catalog.pg_proc p WHERE p.oid=$1", &[&oid]).await?;
    let kind: String = row.get(0);
    if kind == "a" {
        return Err(unsupported(
            "PostgreSQL does not expose aggregate definitions through pg_get_functiondef. Aggregate source is not reconstructed.",
        ));
    }
    let sql: String = client
        .query_one("SELECT pg_catalog.pg_get_functiondef($1::oid)", &[&oid])
        .await?
        .get(0);
    let mut source = Source {
        sql,
        declarations: Vec::new(),
    };
    let marker = qualified(&target.schema, &target.name);
    let bare = format!("{}.{}", quote(&target.schema), quote(&target.name));
    let prefix = if kind == "p" {
        "CREATE OR REPLACE PROCEDURE "
    } else {
        "CREATE OR REPLACE FUNCTION "
    };
    if let Some(range) = routine_name_range(&source.sql, prefix, &target.name) {
        source.declarations.push(ObjectDefinitionDeclaration {
            target: target.clone(),
            from: range.from,
            to: range.to,
        });
    }

    if !source.sql.trim_end().ends_with(';') {
        source.push(";\n");
    }
    source.comment(
        if kind == "p" { "PROCEDURE" } else { "FUNCTION" },
        &format!("{bare}({})", row.get::<_, String>(1)),
        row.get(2),
    );
    source.finish(
        target,
        marker,
        "server",
        vec!["Server definition source omits ownership, grants and dependencies.".into()],
    )
}

pub(super) async fn type_definition(
    client: &Client,
    target: ObjectDefinitionTarget,
    oid: u32,
) -> Result<ObjectDefinition, AppError> {
    let row = client.query_one(
        "SELECT t.typtype::text, t.typrelid, pg_catalog.format_type(t.typbasetype, t.typtypmod),
                t.typnotnull AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.contypid = t.oid AND c.contype = 'n'),
                t.typdefault, pg_catalog.obj_description(t.oid, 'pg_type')
         FROM pg_catalog.pg_type t WHERE t.oid = $1",
        &[&oid],
    ).await?;
    let kind: String = row.get(0);
    let full = qualified(&target.schema, &target.name);
    let mut source = Source::default();
    if kind == "d" {
        source.push("CREATE DOMAIN ");
        source.object(target.clone());
        source.push(&format!(" AS {}", row.get::<_, String>(2)));
        if let Some(default) = row.get::<_, Option<String>>(4) {
            source.push(&format!(" DEFAULT {default}"));
        }
        if row.get::<_, bool>(3) {
            source.push(" NOT NULL");
        }
        for constraint in client.query("SELECT conname::text,pg_catalog.pg_get_constraintdef(oid,true) FROM pg_catalog.pg_constraint WHERE contypid=$1 ORDER BY conname", &[&oid]).await? {source.push(&format!("\n    CONSTRAINT {} {}",quote(constraint.get(0)),constraint.get::<_,String>(1)));}
        source.push(";\n");
    } else if kind == "e" {
        source.push("CREATE TYPE ");
        source.object(target.clone());
        let labels=client.query("SELECT enumlabel::text FROM pg_catalog.pg_enum WHERE enumtypid=$1 ORDER BY enumsortorder", &[&oid]).await?;
        source.push(&format!(
            " AS ENUM ({});\n",
            labels
                .iter()
                .map(|label| literal(label.get(0)))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    } else if kind == "c" {
        let relid: u32 = row.get(1);
        let relation = client
            .query_one(
                "SELECT relkind::text FROM pg_catalog.pg_class WHERE oid=$1",
                &[&relid],
            )
            .await?;
        if relation.get::<_, String>(0) != "c" {
            return Err(unsupported(
                "This row type is defined by its owning table; open that table's definition source.",
            ));
        }
        source.push("CREATE TYPE ");
        source.object(target.clone());
        source.push(" AS (\n");
        for(at,column)in client.query("SELECT attname::text,pg_catalog.format_type(atttypid,atttypmod) FROM pg_catalog.pg_attribute WHERE attrelid=$1 AND attnum>0 AND NOT attisdropped ORDER BY attnum", &[&relid]).await?.iter().enumerate(){if at>0{source.push(",\n");}source.push("    ");source.declaration(ObjectDefinitionTarget::column(&target.schema,&target.name,column.get(0)));source.push(&format!(" {}",column.get::<_,String>(1)));}
        source.push("\n);\n");
    } else if kind == "r" {
        let range=client.query_one("SELECT pg_catalog.format_type(r.rngsubtype,NULL), n.nspname::text,o.opcname::text, CASE WHEN r.rngcollation<>0 THEN pg_catalog.quote_ident(cn.nspname)||'.'||pg_catalog.quote_ident(c.collname) END,CASE WHEN r.rngcanonical<>0 THEN r.rngcanonical::regproc::text END,CASE WHEN r.rngsubdiff<>0 THEN r.rngsubdiff::regproc::text END,mt.typname::text FROM pg_catalog.pg_range r JOIN pg_catalog.pg_opclass o ON o.oid=r.rngsubopc JOIN pg_catalog.pg_namespace n ON n.oid=o.opcnamespace LEFT JOIN pg_catalog.pg_collation c ON c.oid=r.rngcollation LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid=c.collnamespace LEFT JOIN pg_catalog.pg_type mt ON mt.oid=r.rngmultitypid WHERE r.rngtypid=$1", &[&oid]).await?;
        source.push("CREATE TYPE ");
        source.object(target.clone());
        source.push(&format!(
            " AS RANGE (\n    SUBTYPE = {},\n    SUBTYPE_OPCLASS = {}",
            range.get::<_, String>(0),
            qualified(range.get(1), range.get(2))
        ));
        for (at, label) in [(3, "COLLATION"), (4, "CANONICAL"), (5, "SUBTYPE_DIFF")] {
            if let Some(value) = range.get::<_, Option<String>>(at) {
                source.push(&format!(",\n    {label} = {value}"));
            }
        }
        if let Some(value) = range.get::<_, Option<String>>(6) {
            source.push(&format!(",\n    MULTIRANGE_TYPE_NAME = {}", quote(&value)));
        }
        source.push("\n);\n");
    } else {
        return Err(unsupported(
            "Definition source is available for enum, domain, composite and range types. Built-in/base, pseudo, array and generated multirange types do not have a standalone reconstructable CREATE TYPE source.",
        ));
    }
    source.comment(
        if kind == "d" { "DOMAIN" } else { "TYPE" },
        &full,
        row.get(5),
    );
    source.finish(target,full,"catalog",vec!["Catalog-generated type source omits ownership, grants, storage details and dependent objects.".into()])
}
