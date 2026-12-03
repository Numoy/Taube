mod relation;
mod routine_type;
mod usages;

use crate::database::AppError;
use relation::relation_definition;
use routine_type::{routine_definition, type_definition};
use serde::{Deserialize, Serialize};
use tokio_postgres::Client;
pub use usages::usages;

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
            if target.kind == ObjectKind::Column
                && let Some(row) = client
                    .query_opt(
                        "SELECT t.oid,t.typname::text FROM pg_catalog.pg_type t JOIN pg_catalog.pg_class c ON c.oid=t.typrelid WHERE c.oid=$1 AND c.relkind='c'",
                        &[&oid],
                    )
                    .await?
            {
                let mut definition = type_definition(
                    client,
                    ObjectDefinitionTarget::object(ObjectKind::Type, &target.schema, row.get(1)),
                    row.get(0),
                )
                .await?;
                definition.range = definition
                    .declarations
                    .iter()
                    .find(|item| item.target == target)
                    .map(|item| DefinitionRange {
                        from: item.from,
                        to: item.to,
                    });
                definition.target = target;
                return Ok(definition);
            }
            relation_definition(client, target, oid).await
        }
        ObjectKind::Routine => routine_definition(client, target, oid).await,
        ObjectKind::Type => type_definition(client, target, oid).await,
    }
}
