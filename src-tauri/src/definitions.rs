use crate::database::AppError;
use serde::{Deserialize, Serialize};
use tokio_postgres::Client;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ObjectKind {
    Table,
    Column,
    Routine,
    Type,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ObjectDefinitionTarget {
    pub kind: ObjectKind,
    pub schema: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arguments: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routine_kind: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct DefinitionRange {
    pub from: usize,
    pub to: usize,
}
#[derive(Clone, Debug, Serialize)]
pub struct ObjectDefinitionDeclaration {
    pub target: ObjectDefinitionTarget,
    pub from: usize,
    pub to: usize,
}
#[derive(Clone, Debug, Serialize)]
pub struct ObjectDefinition {
    pub target: ObjectDefinitionTarget,
    pub title: String,
    pub sql: String,
    pub origin: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub range: Option<DefinitionRange>,
    pub declarations: Vec<ObjectDefinitionDeclaration>,
    pub warnings: Vec<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct ObjectUsage {
    pub target: ObjectDefinitionTarget,
    pub label: String,
    pub kind: String,
    pub description: String,
}
#[derive(Clone, Debug, Serialize)]
pub struct ObjectUsages {
    pub target: ObjectDefinitionTarget,
    pub entries: Vec<ObjectUsage>,
    pub warnings: Vec<String>,
}
fn error(code: &str, message: &str) -> AppError {
    let mut error = AppError::message(message);
    error.code = Some(code.into());
    error
}
fn missing() -> AppError {
    error(
        "OBJECT_NOT_FOUND",
        "The selected database object no longer exists or is not accessible.",
    )
}
fn unsupported(message: &str) -> AppError {
    error("DEFINITION_UNSUPPORTED", message)
}
fn quote(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}
fn literal(value: &str) -> String {
    format!("E'{}'", value.replace('\\', "\\\\").replace('\'', "''"))
}
fn qualified(schema: &str, name: &str) -> String {
    format!("{}.{}", quote(schema), quote(name))
}
impl ObjectDefinitionTarget {
    fn object(kind: ObjectKind, schema: &str, name: &str) -> Self {
        Self {
            kind,
            schema: schema.into(),
            name: name.into(),
            table: None,
            arguments: None,
            routine_kind: None,
        }
    }
    fn column(schema: &str, table: &str, name: &str) -> Self {
        Self {
            table: Some(table.into()),
            ..Self::object(ObjectKind::Column, schema, name)
        }
    }
    pub fn validate(&self) -> Result<(), AppError> {
        if [&self.schema, &self.name]
            .iter()
            .any(|value| value.is_empty() || value.len() > 512 || value.contains('\0'))
            || self
                .table
                .as_ref()
                .is_some_and(|value| value.is_empty() || value.len() > 512 || value.contains('\0'))
            || self
                .arguments
                .as_ref()
                .is_some_and(|value| value.len() > 65_536 || value.contains('\0'))
            || self.kind == ObjectKind::Column && self.table.is_none()
            || self.kind == ObjectKind::Routine && self.arguments.is_none()
            || self.routine_kind.as_ref().is_some_and(|kind| {
                !["function", "procedure", "aggregate", "window"].contains(&kind.as_str())
            })
        {
            return Err(error(
                "INVALID_OBJECT",
                "Select a valid exact database object identity.",
            ));
        }
        Ok(())
    }
}
#[derive(Default)]
struct Source {
    sql: String,
    declarations: Vec<ObjectDefinitionDeclaration>,
}
impl Source {
    fn push(&mut self, text: &str) {
        self.sql.push_str(text);
    }
    fn declaration(&mut self, target: ObjectDefinitionTarget) {
        let from = self.sql.encode_utf16().count();
        self.push(&quote(&target.name));
        let to = self.sql.encode_utf16().count();
        self.declarations
            .push(ObjectDefinitionDeclaration { target, from, to });
    }
    fn object(&mut self, target: ObjectDefinitionTarget) {
        self.push(&quote(&target.schema));
        self.push(".");
        self.declaration(target);
    }
    fn comment(&mut self, class: &str, object: &str, comment: Option<String>) {
        if let Some(comment) = comment {
            self.push(&format!(
                "\nCOMMENT ON {class} {object} IS {};\n",
                literal(&comment)
            ));
        }
    }
    fn finish(
        self,
        target: ObjectDefinitionTarget,
        title: String,
        origin: &str,
        warnings: Vec<String>,
    ) -> Result<ObjectDefinition, AppError> {
        if self.sql.len() > 2_000_000 {
            return Err(error(
                "DEFINITION_TOO_LARGE",
                "The object definition exceeds the 2 MB source limit.",
            ));
        }
        let range = self
            .declarations
            .iter()
            .find(|item| {
                item.target.kind == target.kind
                    && item.target.schema == target.schema
                    && item.target.name == target.name
                    && item.target.table == target.table
            })
            .map(|item| DefinitionRange {
                from: item.from,
                to: item.to,
            });
        Ok(ObjectDefinition {
            target,
            title,
            sql: self.sql,
            origin: origin.into(),
            range,
            declarations: self.declarations,
            warnings,
        })
    }
}
async fn object_oid(
    client: &Client,
    target: &ObjectDefinitionTarget,
) -> Result<(u32, i16), AppError> {
    match target.kind {
        ObjectKind::Table | ObjectKind::Column => {
            let table = target
                .table
                .as_deref()
                .filter(|_| target.kind == ObjectKind::Column)
                .unwrap_or(&target.name);
            let row = client.query_opt("SELECT c.oid, COALESCE(a.attnum,0)::smallint FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attname::text=$3 AND a.attnum>0 AND NOT a.attisdropped WHERE n.nspname::text=$1 AND c.relname::text=$2 AND pg_catalog.has_schema_privilege(n.oid,'USAGE')", &[&target.schema, &table, &target.name]).await?.ok_or_else(missing)?;
            let attribute: i16 = row.get(1);
            if target.kind == ObjectKind::Column && attribute == 0 {
                return Err(missing());
            }
            Ok((
                row.get(0),
                if target.kind == ObjectKind::Column {
                    attribute
                } else {
                    0
                },
            ))
        }
        ObjectKind::Routine => {
            let query = "SELECT p.oid FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname::text=$1 AND p.proname::text=$2 AND pg_catalog.pg_get_function_identity_arguments(p.oid)=$3 AND pg_catalog.has_schema_privilege(n.oid,'USAGE') AND pg_catalog.has_function_privilege(p.oid,'EXECUTE') AND ($4::text IS NULL OR CASE p.prokind WHEN 'p' THEN 'procedure' WHEN 'a' THEN 'aggregate' WHEN 'w' THEN 'window' ELSE 'function' END=$4)";
            let mut row = client
                .query_opt(
                    query,
                    &[
                        &target.schema,
                        &target.name,
                        &target.arguments,
                        &target.routine_kind,
                    ],
                )
                .await?;
            if row.is_none() {
                let path: String = client
                    .query_one("SELECT pg_catalog.current_setting('search_path')", &[])
                    .await?
                    .get(0);
                client
                    .query_one(
                        "SELECT pg_catalog.set_config('search_path','pg_catalog',true)",
                        &[],
                    )
                    .await?;
                row = client
                    .query_opt(
                        query,
                        &[
                            &target.schema,
                            &target.name,
                            &target.arguments,
                            &target.routine_kind,
                        ],
                    )
                    .await?;
                client
                    .query_one(
                        "SELECT pg_catalog.set_config('search_path',$1,true)",
                        &[&path],
                    )
                    .await?;
            }
            let row = row.ok_or_else(missing)?;
            Ok((row.get(0), 0))
        }
        ObjectKind::Type => {
            let row = client.query_opt("SELECT t.oid FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname::text=$1 AND t.typname::text=$2 AND pg_catalog.has_schema_privilege(n.oid,'USAGE')", &[&target.schema,&target.name]).await?.ok_or_else(missing)?;
            Ok((row.get(0), 0))
        }
    }
}
async fn relation_definition(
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
        source.push(&format!(
            " PARTITION OF {} {}",
            qualified(parent.get(0), parent.get(1)),
            row.get::<_, String>(5)
        ));
        if kind == "p" {
            source.push(&format!(" PARTITION BY {}", row.get::<_, String>(4)));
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
                    source.push(&format!(" GENERATED ALWAYS AS ({default}) STORED"));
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
        if kind == "p" {
            source.push(&format!(" PARTITION BY {}", row.get::<_, String>(4)));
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
async fn routine_definition(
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
async fn type_definition(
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
pub async fn definition(
    client: &Client,
    target: ObjectDefinitionTarget,
) -> Result<ObjectDefinition, AppError> {
    target.validate()?;
    let (oid, _) = object_oid(client, &target).await?;
    client
        .query_one(
            "SELECT pg_catalog.set_config('search_path','pg_catalog',true)",
            &[],
        )
        .await?;
    match target.kind {
        ObjectKind::Table | ObjectKind::Column => {
            if target.kind == ObjectKind::Column && let Some(row) = client.query_opt("SELECT t.oid,t.typname::text FROM pg_catalog.pg_type t JOIN pg_catalog.pg_class c ON c.oid=t.typrelid WHERE c.oid=$1 AND c.relkind='c'", &[&oid]).await? {
                    let mut definition = type_definition(client, ObjectDefinitionTarget::object(ObjectKind::Type, &target.schema, row.get(1)), row.get(0)).await?;
                    definition.range = definition.declarations.iter().find(|item| item.target == target).map(|item| DefinitionRange { from: item.from, to: item.to });
                    definition.target = target;
                    return Ok(definition);
            }
            relation_definition(client, target, oid).await
        }
        ObjectKind::Routine => routine_definition(client, target, oid).await,
        ObjectKind::Type => type_definition(client, target, oid).await,
    }
}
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
