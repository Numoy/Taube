use crate::database::{AppError, QueryResult, ResultColumn, StatementResult};
use futures_util::{StreamExt, pin_mut};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::io::Read;
use std::time::Instant;
use tokio_postgres::{Client, SimpleQueryMessage, types::ToSql};

const ROW_LIMIT: usize = 5000;
const SNAPSHOT_LIMIT: usize = 8;
const SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;
const RETAINED_LIMIT: usize = 128;
const RETAINED_BYTES: usize = 128 * 1024 * 1024;
const CHANGE_LIMIT: usize = 5000;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridColumn {
    pub name: String,
    pub nullable: bool,
    pub has_default: bool,
    pub generated: bool,
    pub primary_key: bool,
    #[serde(default)]
    pub data_type: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub enum_values: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridDescriptor {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub read_only: bool,
    pub token: String,
    pub result_id: String,
    pub schema: String,
    pub table: String,
    pub columns: Vec<GridColumn>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GridDirection {
    Asc,
    Desc,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GridSort {
    pub column: usize,
    pub direction: GridDirection,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GridFilterOperator {
    Eq,
    Neq,
    Contains,
    Gt,
    Gte,
    Lt,
    Lte,
    Between,
    IsNull,
    IsNotNull,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GridFilter {
    pub column: usize,
    pub operator: GridFilterOperator,
    pub value: Option<String>,
    pub upper: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridRestoreFilter {
    pub column: String,
    pub operator: GridFilterOperator,
    pub value: Option<String>,
    pub upper: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridPage {
    pub token: String,
    pub offset: u64,
    pub limit: u32,
    pub total_rows: u64,
    pub has_next: bool,
    pub sort: Vec<GridSort>,
    #[serde(default)]
    pub filters: Vec<GridFilter>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridRestoreSort {
    pub column: String,
    pub direction: GridDirection,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridRestoreSpec {
    pub sql: String,
    pub bound_sql: String,
    pub search_path: String,
    pub offset: u64,
    pub limit: u32,
    pub sort: Vec<GridRestoreSort>,
    #[serde(default)]
    pub filters: Vec<GridRestoreFilter>,
}

impl GridRestoreSpec {
    pub(crate) fn validate(&self) -> Result<(), AppError> {
        let mut columns = BTreeSet::new();
        if self.sql.len() > 2_000_000
            || self.bound_sql.len() > 2_000_000
            || self.sql.contains('\0')
            || self.bound_sql.contains('\0')
            || !pageable_select(&self.sql)
            || !pageable_select(&self.bound_sql)
            || self.search_path.len() > 64 * 1024
            || self.search_path.contains('\0')
            || self.search_path.is_empty()
            || !(1..=ROW_LIMIT as u32).contains(&self.limit)
            || self.offset > 1_000_000_000
            || self.filters.len() > 64
            || self.filters.iter().any(|filter| {
                filter.column.is_empty()
                    || filter.column.len() > 512
                    || filter.column.contains('\0')
                    || !valid_filter_value(&filter.operator, &filter.value, &filter.upper)
            })
            || self.sort.len() > 1664
            || self.sort.iter().any(|order| {
                order.column.is_empty()
                    || order.column.len() > 512
                    || order.column.contains('\0')
                    || !columns.insert(order.column.clone())
            })
        {
            return Err(AppError::message(
                "The saved result cannot be restored safely. Run its original query again.",
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum GridValue {
    Value { value: String },
    Null,
    Default,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridCell {
    pub column: usize,
    pub value: GridValue,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum GridChange {
    Update { row: usize, values: Vec<GridCell> },
    Delete { row: usize },
    Insert { values: Vec<GridCell> },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionStatus {
    pub state: String,
    pub grid_pending: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub connection_lost: bool,
}

#[derive(Clone)]
struct Attribute {
    number: i16,
    column: GridColumn,
    sql_type: String,
    type_oid: u32,
}

#[derive(Clone)]
pub(crate) struct Snapshot {
    sql: String,
    bound_sql: Option<String>,
    search_path: String,
    relation: String,
    oid: u32,
    descriptor: GridDescriptor,
    attributes: Vec<Attribute>,
    rows: Vec<Vec<Value>>,
    page: Option<GridPage>,
    labels: Vec<String>,
}

#[derive(Default)]
pub(crate) struct GridCache {
    snapshots: VecDeque<Snapshot>,
    pages: VecDeque<Snapshot>,
    retained: BTreeSet<String>,
    pub pending: bool,
    exports: VecDeque<(String, crate::result_export::ExportQuery)>,
}

impl GridCache {
    pub fn clear(&mut self) {
        self.exports.clear();
        self.pages.clear();
        self.retained.clear();
        self.clear_edits();
    }

    pub fn remember_export(
        &mut self,
        query: crate::result_export::ExportQuery,
    ) -> Result<String, AppError> {
        let size = query.memory_size();
        if size > 16 * 1024 * 1024 {
            return Err(AppError::message(
                "The query is too large to retain an export recipe.",
            ));
        }
        let id = token()?;
        while self.exports.len() >= 128
            || self
                .exports
                .iter()
                .map(|(_, query)| query.memory_size())
                .sum::<usize>()
                + size
                > 16 * 1024 * 1024
        {
            self.exports.pop_front();
        }
        self.exports.push_back((id.clone(), query));
        Ok(id)
    }

    pub fn export_query(&self, id: &str) -> Result<crate::result_export::ExportQuery, AppError> {
        self.exports.iter().find(|(token, _)| token == id).map(|(_, query)| query.clone()).ok_or_else(|| AppError::message("This export session expired. Execute the query again before exporting all rows."))
    }

    pub fn clear_edits(&mut self) {
        self.snapshots.clear();
        self.pending = false;
    }

    pub fn page(&self, token: &str) -> Result<Snapshot, AppError> {
        self.pages
            .iter()
            .find(|snapshot| {
                snapshot
                    .page
                    .as_ref()
                    .is_some_and(|page| page.token == token)
            })
            .cloned()
            .ok_or_else(|| {
                AppError::message("This result's paging session has expired. Open the table again.")
            })
    }

    pub fn get(&self, token: &str) -> Result<Snapshot, AppError> {
        self.snapshots
            .iter()
            .find(|snapshot| snapshot.descriptor.token == token)
            .cloned()
            .ok_or_else(|| AppError::message("This result is no longer editable. Refresh the result before submitting changes."))
    }

    pub fn result(&self, id: &str) -> Result<Snapshot, AppError> {
        self.pages
            .iter()
            .find(|snapshot| snapshot.descriptor.result_id == id)
            .cloned()
            .ok_or_else(|| {
                AppError::message(
                    "This result's database session has expired. Execute its query again.",
                )
            })
    }

    pub fn manage(&mut self, retain: Vec<String>, release: Vec<String>) -> Result<(), AppError> {
        if retain.len() > RETAINED_LIMIT
            || release.len() > 4096
            || retain.iter().chain(&release).any(|id| id.len() > 128)
        {
            return Err(AppError::message(
                "Too many retained results. Close some results before continuing.",
            ));
        }
        if retain.iter().any(|id| release.contains(id)) {
            return Err(AppError::message(
                "A result cannot be retained and released in the same operation.",
            ));
        }
        let mut retained = self.retained.clone();
        for id in &release {
            retained.remove(id);
        }
        for id in retain {
            self.result(&id)?;
            retained.insert(id);
        }
        if retained.len() > RETAINED_LIMIT || self.retained_size(&retained, None) > RETAINED_BYTES {
            return Err(AppError::message(
                "Retained results exceed the 128-result or 128 MiB limit. Close a result or choose a smaller page before continuing.",
            ));
        }
        self.retained = retained;
        self.snapshots
            .retain(|snapshot| !release.contains(&snapshot.descriptor.result_id));
        self.pages
            .retain(|snapshot| !release.contains(&snapshot.descriptor.result_id));
        self.prune();
        Ok(())
    }

    fn retained_size(&self, retained: &BTreeSet<String>, excluding: Option<&str>) -> usize {
        self.snapshots
            .iter()
            .chain(&self.pages)
            .filter(|entry| {
                retained.contains(&entry.descriptor.result_id)
                    && excluding != Some(entry.descriptor.result_id.as_str())
            })
            .map(snapshot_size)
            .sum()
    }

    pub fn check_insert(&self, snapshot: &Snapshot) -> Result<(), AppError> {
        if !self.retained.contains(&snapshot.descriptor.result_id)
            && snapshot_size(snapshot) + metadata_size(snapshot) > SNAPSHOT_BYTES
        {
            return Err(AppError::message(
                "This result exceeds the 32 MiB editing-cache limit. Choose a smaller page or select fewer rows or columns.",
            ));
        }
        if self.retained.contains(&snapshot.descriptor.result_id)
            && snapshot_size(snapshot)
                + metadata_size(snapshot)
                + self.retained_size(&self.retained, Some(&snapshot.descriptor.result_id))
                > RETAINED_BYTES
        {
            return Err(AppError::message(
                "This page would exceed the 128 MiB retained-result limit. Close another retained result or choose a smaller page.",
            ));
        }
        Ok(())
    }

    pub fn insert(&mut self, snapshot: Snapshot) {
        self.pages
            .retain(|entry| entry.descriptor.result_id != snapshot.descriptor.result_id);
        self.snapshots
            .retain(|entry| entry.descriptor.result_id != snapshot.descriptor.result_id);
        let mut browse = snapshot.clone();
        browse.rows = Vec::new();
        self.pages.push_back(browse);
        self.snapshots.push_back(snapshot);
        self.prune();
    }

    fn prune(&mut self) {
        loop {
            let unretained = self
                .pages
                .iter()
                .filter(|entry| !self.retained.contains(&entry.descriptor.result_id));
            let count = unretained.clone().count();
            if count <= SNAPSHOT_LIMIT
                && (count <= 1 || unretained.map(snapshot_size).sum::<usize>() <= SNAPSHOT_BYTES)
            {
                break;
            }
            if let Some(index) = self
                .pages
                .iter()
                .position(|entry| !self.retained.contains(&entry.descriptor.result_id))
            {
                self.pages.remove(index);
            } else {
                break;
            }
        }
        while self
            .snapshots
            .iter()
            .chain(&self.pages)
            .filter(|entry| !self.retained.contains(&entry.descriptor.result_id))
            .map(snapshot_size)
            .sum::<usize>()
            > SNAPSHOT_BYTES
        {
            let id = self
                .snapshots
                .iter()
                .chain(&self.pages)
                .find(|entry| !self.retained.contains(&entry.descriptor.result_id))
                .map(|entry| entry.descriptor.result_id.clone());
            let Some(id) = id else {
                break;
            };
            self.snapshots
                .retain(|entry| entry.descriptor.result_id != id);
            self.pages.retain(|entry| entry.descriptor.result_id != id);
        }
        loop {
            let unretained = self
                .snapshots
                .iter()
                .filter(|entry| !self.retained.contains(&entry.descriptor.result_id));
            let count = unretained.clone().count();
            if count <= SNAPSHOT_LIMIT
                && (count <= 1 || unretained.map(snapshot_size).sum::<usize>() <= SNAPSHOT_BYTES)
            {
                break;
            }
            if let Some(index) = self
                .snapshots
                .iter()
                .position(|entry| !self.retained.contains(&entry.descriptor.result_id))
            {
                self.snapshots.remove(index);
            } else {
                break;
            }
        }
    }

    pub fn remove(&mut self, token: &str) {
        self.snapshots
            .retain(|snapshot| snapshot.descriptor.token != token);
    }

    pub fn remove_edit_for_page(&mut self, token: &str) {
        self.snapshots.retain(|snapshot| {
            snapshot
                .page
                .as_ref()
                .is_none_or(|page| page.token != token)
        });
    }
}

fn metadata_size(snapshot: &Snapshot) -> usize {
    std::mem::size_of::<Snapshot>()
        + snapshot.sql.capacity()
        + snapshot.bound_sql.as_ref().map_or(0, String::capacity)
        + snapshot.search_path.capacity()
        + snapshot.relation.capacity()
        + snapshot.descriptor.token.capacity()
        + snapshot.descriptor.result_id.capacity()
        + snapshot.descriptor.schema.capacity()
        + snapshot.descriptor.table.capacity()
        + snapshot.descriptor.columns.capacity() * std::mem::size_of::<GridColumn>()
        + snapshot
            .descriptor
            .columns
            .iter()
            .map(|column| {
                column.name.capacity()
                    + column.data_type.capacity()
                    + column
                        .enum_values
                        .iter()
                        .map(String::capacity)
                        .sum::<usize>()
            })
            .sum::<usize>()
        + snapshot.attributes.capacity() * std::mem::size_of::<Attribute>()
        + snapshot
            .attributes
            .iter()
            .map(|attribute| {
                attribute.column.name.capacity()
                    + attribute.sql_type.capacity()
                    + attribute.column.data_type.capacity()
                    + attribute
                        .column
                        .enum_values
                        .iter()
                        .map(String::capacity)
                        .sum::<usize>()
            })
            .sum::<usize>()
        + snapshot.labels.capacity() * std::mem::size_of::<String>()
        + snapshot.labels.iter().map(String::capacity).sum::<usize>()
        + snapshot.page.as_ref().map_or(0, |page| {
            page.token.capacity()
                + page.sort.capacity() * std::mem::size_of::<GridSort>()
                + page.filters.capacity() * std::mem::size_of::<GridFilter>()
                + page
                    .filters
                    .iter()
                    .map(|filter| {
                        filter.value.as_ref().map_or(0, String::capacity)
                            + filter.upper.as_ref().map_or(0, String::capacity)
                    })
                    .sum::<usize>()
        })
}

fn snapshot_size(snapshot: &Snapshot) -> usize {
    metadata_size(snapshot)
        + snapshot.rows.capacity() * std::mem::size_of::<Vec<Value>>()
        + snapshot
            .rows
            .iter()
            .map(|row| {
                row.capacity() * std::mem::size_of::<Value>()
                    + row
                        .iter()
                        .map(|value| match value {
                            Value::String(text) => text.capacity(),
                            _ => 0,
                        })
                        .sum::<usize>()
            })
            .sum::<usize>()
}

pub(crate) async fn transaction_state(
    control: &Client,
    backend_pid: i32,
) -> Result<String, AppError> {
    let row = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        control.query_opt(
            "SELECT state FROM pg_catalog.pg_stat_activity WHERE pid = $1",
            &[&backend_pid],
        ),
    )
    .await
    .map_err(|_| AppError::message("Reading transaction status timed out."))??
    .ok_or_else(|| AppError::message("The PostgreSQL session is no longer available."))?;
    let state: Option<String> = row.get(0);
    match state.as_deref() {
        Some("idle") => Ok("idle".into()),
        Some("idle in transaction") => Ok("transaction".into()),
        Some("idle in transaction (aborted)") => Ok("failed".into()),
        _ => Err(AppError::message(
            "The PostgreSQL session is busy. Try again when the query finishes.",
        )),
    }
}

pub(crate) async fn read_result(client: &Client, sql: &str) -> Result<QueryResult, AppError> {
    let started = Instant::now();
    let stream = client.simple_query_raw(sql).await?;
    pin_mut!(stream);
    let mut statements = Vec::new();
    let mut statement = StatementResult::default();
    let mut received = 0_u64;
    while let Some(message) = stream.next().await {
        match message {
            Err(error) => {
                if error.as_db_error().is_some() && !client.is_closed() {
                    let _ = tokio::time::timeout(std::time::Duration::from_secs(15), stream.next())
                        .await;
                }
                return Err(error.into());
            }
            Ok(SimpleQueryMessage::RowDescription(columns)) => {
                statement.columns = columns
                    .iter()
                    .map(|column| ResultColumn {
                        name: column.name().to_owned(),
                        data_type_id: 0,
                    })
                    .collect();
            }
            Ok(SimpleQueryMessage::Row(row)) => {
                received += 1;
                if statement.rows.len() < ROW_LIMIT {
                    statement.rows.push(
                        (0..row.len())
                            .map(|index| {
                                row.get(index)
                                    .map(|value| Value::String(value.to_owned()))
                                    .unwrap_or(Value::Null)
                            })
                            .collect(),
                    );
                }
            }
            Ok(SimpleQueryMessage::CommandComplete(row_count)) => {
                statement.command = "Statement".into();
                statement.row_count = row_count;
                statement.truncated = received > ROW_LIMIT as u64;
                statements.push(std::mem::take(&mut statement));
                received = 0;
            }
            _ => {}
        }
    }
    Ok(QueryResult {
        statements,
        duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        notices: Vec::new(),
    })
}

pub(crate) async fn inspect(
    client: &Client,
    sql: &str,
    result: &mut StatementResult,
) -> Result<Option<Snapshot>, AppError> {
    if result
        .rows
        .iter()
        .flatten()
        .map(|value| value.as_str().map_or(4, str::len))
        .sum::<usize>()
        > SNAPSHOT_BYTES
    {
        result.read_only_reason = Some("This result is too large to retain a safe editing snapshot. Select fewer rows or columns.".into());
        return Ok(None);
    }
    if !editable_select(sql) {
        result.read_only_reason = Some("Only a single-table SELECT with direct columns and the complete primary key can be edited. Open a table to edit its rows.".into());
        return Ok(None);
    }
    let prepared = client.prepare(sql).await?;
    let columns = prepared.columns();
    if columns.len() != result.columns.len() || columns.is_empty() {
        result.read_only_reason = Some("This result does not identify a writable table.".into());
        return Ok(None);
    }
    let oid = columns[0].table_oid().unwrap_or(0);
    if oid == 0
        || columns
            .iter()
            .any(|column| column.table_oid() != Some(oid) || column.column_id().unwrap_or(0) <= 0)
    {
        result.read_only_reason =
            Some("Computed columns and results from multiple tables are read-only.".into());
        return Ok(None);
    }
    let catalog = client.query(
        "SELECT n.nspname, c.relname, c.relkind::text, a.attnum, a.attname, NOT a.attnotnull,
         a.atthasdef OR a.attidentity <> '', a.attgenerated <> '' OR a.attidentity = 'a',
         EXISTS (SELECT 1 FROM pg_catalog.pg_constraint pk WHERE pk.conrelid = a.attrelid AND pk.contype = 'p' AND a.attnum = ANY(pk.conkey)),
         tn.nspname, t.typname, t.oid, c.relhassubclass, pg_catalog.format_type(a.atttypid, a.atttypmod), ARRAY(SELECT e.enumlabel::text FROM pg_catalog.pg_enum e WHERE e.enumtypid = COALESCE(NULLIF(t.typbasetype, 0), t.oid) ORDER BY e.enumsortorder)
         FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
         JOIN pg_catalog.pg_type t ON t.oid = a.atttypid JOIN pg_catalog.pg_namespace tn ON tn.oid = t.typnamespace
         WHERE c.oid = $1 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum", &[&oid]).await?;
    let Some(first) = catalog.first() else {
        result.read_only_reason = Some("The original table no longer exists.".into());
        return Ok(None);
    };
    let kind: String = first.get(2);
    if kind != "r" && kind != "p" {
        result.read_only_reason =
            Some("Views, foreign tables, and derived results are read-only.".into());
        return Ok(None);
    }
    if kind == "r" && first.get::<_, bool>(12) {
        result.read_only_reason = Some("Tables with ordinary inheritance children do not have a globally unique primary key. Open an individual child table to edit or page rows safely.".into());
        return Ok(None);
    }
    let schema: String = first.get(0);
    let table: String = first.get(1);
    let attributes: BTreeMap<i16, Attribute> = catalog
        .iter()
        .map(|row| {
            let number = row.get(3);
            (
                number,
                Attribute {
                    number,
                    column: GridColumn {
                        name: row.get(4),
                        nullable: row.get(5),
                        has_default: row.get(6),
                        generated: row.get(7),
                        primary_key: row.get(8),
                        data_type: row.get(13),
                        enum_values: row.get(14),
                    },
                    type_oid: row.get(11),
                    sql_type: format!(
                        "{}.{}",
                        quote(&row.get::<_, String>(9)),
                        quote(&row.get::<_, String>(10))
                    ),
                },
            )
        })
        .collect();
    let keys: BTreeSet<i16> = attributes
        .values()
        .filter(|attribute| attribute.column.primary_key)
        .map(|attribute| attribute.number)
        .collect();
    let projected: BTreeSet<i16> = columns
        .iter()
        .filter_map(|column| column.column_id())
        .collect();
    if keys.is_empty() || !keys.is_subset(&projected) || projected.len() != columns.len() {
        result.read_only_reason =
            Some("Include each primary-key column exactly once to edit this table safely.".into());
        return Ok(None);
    }
    let aligned: Vec<Attribute> = columns
        .iter()
        .filter_map(|column| attributes.get(&column.column_id()?).cloned())
        .collect();
    if aligned.len() != columns.len() || !unique_rows(&aligned, &result.rows) {
        result.read_only_reason =
            Some("The result does not have unique primary-key identities.".into());
        return Ok(None);
    }
    for (column, prepared) in result.columns.iter_mut().zip(columns) {
        column.data_type_id = prepared.type_().oid();
    }
    let result_id = token()?;
    let descriptor = GridDescriptor {
        read_only: false,
        token: result_id.clone(),
        result_id,
        schema: schema.clone(),
        table: table.clone(),
        columns: aligned
            .iter()
            .map(|attribute| attribute.column.clone())
            .collect(),
    };
    let schemas: Vec<String> = client
        .query_one("SELECT pg_catalog.current_schemas(true)", &[])
        .await?
        .get(0);
    result.edit = Some(descriptor.clone());
    result.read_only_reason = None;
    Ok(Some(Snapshot {
        sql: sql.to_owned(),
        bound_sql: Some(bind_relation(
            sql,
            &format!("{}.{}", quote(&schema), quote(&table)),
        )?),
        search_path: schemas
            .iter()
            .map(|schema| quote(schema))
            .collect::<Vec<_>>()
            .join(", "),
        relation: format!("{}.{}", quote(&schema), quote(&table)),
        oid,
        descriptor,
        attributes: aligned,
        rows: result.rows.clone(),
        page: None,
        labels: result
            .columns
            .iter()
            .map(|column| column.name.clone())
            .collect(),
    }))
}

pub(crate) fn pageable_select(sql: &str) -> bool {
    editable_select(sql)
}

fn bind_relation(sql: &str, relation: &str) -> Result<String, AppError> {
    let bytes = sql.as_bytes();
    let mut index = 0;
    let mut tokens = Vec::new();
    while index < bytes.len() {
        let start = index;
        if bytes[index].is_ascii_whitespace() {
            index += 1;
            continue;
        }
        if bytes[index..].starts_with(b"--") {
            while index < bytes.len() && bytes[index] != b'\n' {
                index += 1;
            }
            continue;
        }
        if bytes[index..].starts_with(b"/*") {
            index += 2;
            let mut depth = 1;
            while index < bytes.len() && depth > 0 {
                if bytes[index..].starts_with(b"/*") {
                    depth += 1;
                    index += 2;
                } else if bytes[index..].starts_with(b"*/") {
                    depth -= 1;
                    index += 2;
                } else {
                    index += 1;
                }
            }
            continue;
        }
        if matches!(bytes[index], b'\'' | b'"') {
            let delimiter = bytes[index];
            index += 1;
            while index < bytes.len() {
                if bytes[index] == delimiter {
                    index += 1;
                    if index < bytes.len() && bytes[index] == delimiter {
                        index += 1;
                    } else {
                        break;
                    }
                } else {
                    index += 1;
                }
            }
        } else if bytes[index].is_ascii_alphanumeric()
            || bytes[index] == b'_'
            || bytes[index] >= 128
        {
            index += 1;
            while index < bytes.len()
                && (bytes[index].is_ascii_alphanumeric()
                    || bytes[index] == b'_'
                    || bytes[index] == b'$'
                    || bytes[index] >= 128)
            {
                index += 1;
            }
        } else {
            index += 1;
        }
        tokens.push((start, index));
    }
    let from = tokens
        .iter()
        .position(|(start, end)| sql[*start..*end].eq_ignore_ascii_case("FROM"))
        .ok_or_else(|| AppError::message("This result does not have a pageable table."))?;
    let mut target = from + 1;
    if tokens
        .get(target)
        .is_some_and(|(start, end)| sql[*start..*end].eq_ignore_ascii_case("ONLY"))
    {
        target += 1;
    }
    let (start, mut end) = *tokens
        .get(target)
        .ok_or_else(|| AppError::message("The pageable table reference is missing."))?;
    if tokens
        .get(target + 1)
        .is_some_and(|(start, end)| &sql[*start..*end] == ".")
    {
        end = tokens
            .get(target + 2)
            .ok_or_else(|| AppError::message("The pageable table reference is invalid."))?
            .1;
    }
    let mut bound = format!("{}{}{}", &sql[..start], relation, &sql[end..]);
    if let Some((separator, _)) = tokens.iter().find(|(start, end)| &sql[*start..*end] == ";") {
        let separator = separator + relation.len() - (end - start);
        bound.remove(separator);
    }
    Ok(bound)
}

fn initial_sort(sql: &str, snapshot: &Snapshot) -> Option<Vec<GridSort>> {
    let tokens = words(sql)?;
    let Some(order) = tokens.iter().position(|word| word == "ORDER") else {
        return Some(Vec::new());
    };
    if tokens.get(order + 1).map(String::as_str) != Some("BY") {
        return None;
    }
    let end = tokens
        .iter()
        .enumerate()
        .skip(order + 2)
        .find(|(_, word)| matches!(word.as_str(), "LIMIT" | "OFFSET" | "FETCH" | ";"))
        .map_or(tokens.len(), |(index, _)| index);
    let mut sort = Vec::new();
    for term in tokens[order + 2..end].split(|word| word == ",") {
        let mut index = 0;
        let mut label = term.get(index)?;
        let mut qualified = false;
        while term.get(index + 1).map(String::as_str) == Some(".") {
            qualified = true;
            index += 2;
            label = term.get(index)?;
        }
        index += 1;
        let column = if let Ok(ordinal) = label.parse::<usize>() {
            ordinal
                .checked_sub(1)
                .filter(|column| *column < snapshot.attributes.len())?
        } else {
            let matches = |name: &str| {
                if label.starts_with('"') {
                    quote(name) == *label
                } else {
                    label.is_ascii() && name == label.to_ascii_lowercase()
                }
            };
            let attribute = || {
                snapshot
                    .attributes
                    .iter()
                    .position(|attribute| matches(&attribute.column.name))
            };
            if qualified {
                attribute()?
            } else {
                snapshot
                    .labels
                    .iter()
                    .position(|name| matches(name))
                    .or_else(attribute)?
            }
        };
        let direction = match term.get(index).map(String::as_str) {
            Some("ASC") => {
                index += 1;
                GridDirection::Asc
            }
            Some("DESC") => {
                index += 1;
                GridDirection::Desc
            }
            _ => GridDirection::Asc,
        };
        if index != term.len() {
            return None;
        }
        if !sort.iter().any(|entry: &GridSort| entry.column == column) {
            sort.push(GridSort { column, direction });
        }
    }
    Some(sort)
}

async fn prepare_page(
    client: &Client,
    sql: &str,
) -> Result<Option<(Snapshot, Vec<GridSort>)>, AppError> {
    if !pageable_select(sql) {
        return Ok(None);
    }
    let prepared = client.prepare(sql).await?;
    let mut statement = StatementResult {
        columns: prepared
            .columns()
            .iter()
            .map(|column| ResultColumn {
                name: column.name().into(),
                data_type_id: column.type_().oid(),
            })
            .collect(),
        ..StatementResult::default()
    };
    let Some(mut snapshot) = inspect(client, sql, &mut statement).await? else {
        return Ok(None);
    };
    let Some(sort) = initial_sort(sql, &snapshot) else {
        return Ok(None);
    };
    snapshot.bound_sql = Some(bind_relation(sql, &snapshot.relation)?);
    Ok(Some((snapshot, sort)))
}

pub(crate) async fn initial_page(
    client: &Client,
    sql: &str,
) -> Result<Option<(QueryResult, Snapshot)>, AppError> {
    let Some((snapshot, sort)) = prepare_page(client, sql).await? else {
        return Ok(None);
    };
    let page = GridPage {
        token: token()?,
        offset: 0,
        limit: 500,
        total_rows: 0,
        has_next: false,
        sort,
        filters: Vec::new(),
    };
    read_page(client, &snapshot, page).await.map(Some)
}

pub(crate) fn restoration_spec(snapshot: &Snapshot) -> Result<GridRestoreSpec, AppError> {
    let page = snapshot.page.as_ref().ok_or_else(|| {
        AppError::message("This result requires running its original query again after restart.")
    })?;
    let spec = GridRestoreSpec {
        sql: snapshot.sql.clone(),
        bound_sql: snapshot
            .bound_sql
            .clone()
            .ok_or_else(|| AppError::message("The original result query is unavailable."))?,
        search_path: snapshot.search_path.clone(),
        offset: page.offset,
        limit: page.limit,
        filters: page
            .filters
            .iter()
            .map(|filter| GridRestoreFilter {
                column: snapshot.attributes[filter.column].column.name.clone(),
                operator: filter.operator.clone(),
                value: filter.value.clone(),
                upper: filter.upper.clone(),
            })
            .collect(),
        sort: page
            .sort
            .iter()
            .map(|order| GridRestoreSort {
                column: snapshot.attributes[order.column].column.name.clone(),
                direction: order.direction.clone(),
            })
            .collect(),
    };
    spec.validate()?;
    Ok(spec)
}

pub(crate) async fn restore_page(
    client: &Client,
    spec: &GridRestoreSpec,
) -> Result<(QueryResult, Snapshot), AppError> {
    spec.validate()?;
    client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&spec.search_path],
        )
        .await?;
    let (mut snapshot, _) = prepare_page(client, &spec.bound_sql).await?.ok_or_else(|| {
        AppError::message("The saved result no longer identifies a supported table. Run its original query again.")
    })?;
    if bind_relation(&spec.sql, &snapshot.relation)? != spec.bound_sql {
        return Err(AppError::message(
            "The saved result query does not match its original table reference.",
        ));
    }
    let original = client.prepare(&spec.sql).await?;
    if original.columns().len() != snapshot.attributes.len()
        || original
            .columns()
            .iter()
            .zip(&snapshot.attributes)
            .any(|(column, attribute)| {
                column.table_oid() != Some(snapshot.oid)
                    || column.column_id() != Some(attribute.number)
            })
    {
        return Err(AppError::message(
            "The original query now resolves to a different table or column. Verify it before restoring the result.",
        ));
    }
    let sort = spec
        .sort
        .iter()
        .map(|order| {
            let column = snapshot
                .attributes
                .iter()
                .position(|attribute| attribute.column.name == order.column)
                .ok_or_else(|| {
                    AppError::message(
                        "A saved sort column no longer exists. Run the original query again.",
                    )
                })?;
            Ok(GridSort {
                column,
                direction: order.direction.clone(),
            })
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    snapshot.sql = spec.sql.clone();
    snapshot.bound_sql = Some(spec.bound_sql.clone());
    let page = GridPage {
        token: token()?,
        offset: spec.offset,
        limit: spec.limit,
        total_rows: 0,
        has_next: false,
        sort,
        filters: spec
            .filters
            .iter()
            .map(|filter| {
                let column = snapshot
                    .attributes
                    .iter()
                    .position(|attribute| attribute.column.name == filter.column)
                    .ok_or_else(|| {
                        AppError::message(
                            "A saved filter column no longer exists. Run the original query again.",
                        )
                    })?;
                Ok(GridFilter {
                    column,
                    operator: filter.operator.clone(),
                    value: filter.value.clone(),
                    upper: filter.upper.clone(),
                })
            })
            .collect::<Result<Vec<_>, AppError>>()?,
    };
    read_page(client, &snapshot, page).await
}

pub(crate) fn requested_page(
    snapshot: &Snapshot,
    offset: u64,
    limit: u32,
    sort: Vec<GridSort>,
    filters: Option<Vec<GridFilter>>,
) -> Result<GridPage, AppError> {
    if !(1..=ROW_LIMIT as u32).contains(&limit)
        || offset > 1_000_000_000
        || offset.checked_add(u64::from(limit)).is_none()
    {
        return Err(AppError::message(
            "Page size must be between 1 and 5000 rows and offset at most 1000000000.",
        ));
    }
    let mut seen = BTreeSet::new();
    if sort.len() > snapshot.attributes.len()
        || sort
            .iter()
            .any(|order| order.column >= snapshot.attributes.len() || !seen.insert(order.column))
    {
        return Err(AppError::message(
            "Choose each sort column from this result at most once.",
        ));
    }
    let mut page = snapshot
        .page
        .clone()
        .ok_or_else(|| AppError::message("This result does not support server paging."))?;
    page.offset = offset;
    page.limit = limit;
    page.sort = sort;
    if let Some(filters) = filters {
        page.filters = filters;
    }
    filter_clause(snapshot, &page.filters)?;
    Ok(page)
}

pub(crate) async fn read_page(
    client: &Client,
    snapshot: &Snapshot,
    page: GridPage,
) -> Result<(QueryResult, Snapshot), AppError> {
    let previous_path: String = client
        .query_one("SELECT pg_catalog.current_setting('search_path')", &[])
        .await?
        .get(0);
    client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&snapshot.search_path],
        )
        .await?;
    let result = read_page_inner(client, snapshot, page).await;
    let restored = client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&previous_path],
        )
        .await;
    match result {
        Ok(result) => {
            restored?;
            Ok(result)
        }
        Err(error) => Err(error),
    }
}

async fn validate_snapshot(
    client: &Client,
    snapshot: &Snapshot,
    lock: &str,
) -> Result<(), AppError> {
    client
        .batch_execute(&format!(
            "LOCK TABLE {} IN {} MODE",
            snapshot.relation, lock
        ))
        .await?;
    let row = client
        .query_one(
            "SELECT pg_catalog.to_regclass($1)::oid",
            &[&snapshot.relation],
        )
        .await?;
    if row.get::<_, Option<u32>>(0) != Some(snapshot.oid) {
        return Err(AppError::message(
            "The table was replaced. Open it again before paging.",
        ));
    }
    let relation_kind = client
        .query_one(
            "SELECT relkind::text, relhassubclass FROM pg_catalog.pg_class WHERE oid = $1",
            &[&snapshot.oid],
        )
        .await?;
    if relation_kind.get::<_, String>(0) == "r" && relation_kind.get::<_, bool>(1) {
        return Err(AppError::message(
            "The table now has inheritance children. Open an individual child table before paging.",
        ));
    }
    let attributes = client.query("SELECT a.attnum, a.attname, tn.nspname, t.typname, EXISTS (SELECT 1 FROM pg_catalog.pg_constraint pk WHERE pk.conrelid = a.attrelid AND pk.contype = 'p' AND a.attnum = ANY(pk.conkey)), t.oid FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid = a.atttypid JOIN pg_catalog.pg_namespace tn ON tn.oid = t.typnamespace WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped", &[&snapshot.oid]).await?;
    let current_keys: BTreeSet<i16> = attributes
        .iter()
        .filter(|row| row.get::<_, bool>(4))
        .map(|row| row.get(0))
        .collect();
    let original_keys: BTreeSet<i16> = snapshot
        .attributes
        .iter()
        .filter(|attribute| attribute.column.primary_key)
        .map(|attribute| attribute.number)
        .collect();
    if current_keys != original_keys {
        return Err(AppError::message(
            "The primary-key definition changed. Open the table again before paging.",
        ));
    }
    if snapshot.attributes.iter().any(|original| {
        attributes
            .iter()
            .find(|row| row.get::<_, i16>(0) == original.number)
            .is_none_or(|row| {
                row.get::<_, String>(1) != original.column.name
                    || format!(
                        "{}.{}",
                        quote(&row.get::<_, String>(2)),
                        quote(&row.get::<_, String>(3))
                    ) != original.sql_type
                    || row.get::<_, bool>(4) != original.column.primary_key
                    || row.get::<_, u32>(5) != original.type_oid
            })
    }) {
        return Err(AppError::message(
            "The table or primary-key definition changed. Open it again before paging.",
        ));
    }
    let prepared = client
        .prepare(snapshot.bound_sql.as_deref().unwrap_or(&snapshot.sql))
        .await?;
    if prepared.columns().len() != snapshot.attributes.len()
        || prepared
            .columns()
            .iter()
            .zip(&snapshot.attributes)
            .any(|(column, attribute)| {
                column.table_oid() != Some(snapshot.oid)
                    || column.column_id() != Some(attribute.number)
            })
    {
        return Err(AppError::message(
            "The result now refers to a replaced table or column definition. Refresh it before editing.",
        ));
    }
    Ok(())
}

fn valid_filter_value(
    operator: &GridFilterOperator,
    value: &Option<String>,
    upper: &Option<String>,
) -> bool {
    if value
        .iter()
        .chain(upper)
        .any(|value| value.len() > 64 * 1024 || value.contains('\0'))
    {
        return false;
    }
    match operator {
        GridFilterOperator::IsNull | GridFilterOperator::IsNotNull => {
            value.is_none() && upper.is_none()
        }
        GridFilterOperator::Between => value.is_some() && upper.is_some(),
        _ => value.is_some() && upper.is_none(),
    }
}

fn filter_clause(
    snapshot: &Snapshot,
    filters: &[GridFilter],
) -> Result<(String, Vec<String>), AppError> {
    if filters.len() > 64 {
        return Err(AppError::message("Use at most 64 column filters."));
    }
    let mut predicates = Vec::new();
    let mut values = Vec::new();
    for filter in filters {
        let attribute = snapshot
            .attributes
            .get(filter.column)
            .ok_or_else(|| AppError::message("Choose a filter column from this result."))?;
        if !valid_filter_value(&filter.operator, &filter.value, &filter.upper) {
            return Err(AppError::message(
                "Enter valid filter values (at most 64 KiB each).",
            ));
        }
        let column = format!(
            "birdsql_source.{}",
            quote(&format!("__birdsql_{}", filter.column))
        );
        let parameter = values.len() + 1;
        let typed = format!("${parameter}::text::{}", attribute.sql_type);
        if let Some(value) = &filter.value {
            values.push(value.clone());
        }
        let predicate = match filter.operator {
            GridFilterOperator::Eq => format!("{column} = {typed}"),
            GridFilterOperator::Neq => format!("{column} <> {typed}"),
            GridFilterOperator::Contains => {
                format!("pg_catalog.strpos({column}::text, ${parameter}::text) > 0")
            }
            GridFilterOperator::Gt => format!("{column} > {typed}"),
            GridFilterOperator::Gte => format!("{column} >= {typed}"),
            GridFilterOperator::Lt => format!("{column} < {typed}"),
            GridFilterOperator::Lte => format!("{column} <= {typed}"),
            GridFilterOperator::IsNull => format!("{column} IS NULL"),
            GridFilterOperator::IsNotNull => format!("{column} IS NOT NULL"),
            GridFilterOperator::Between => {
                values.push(filter.upper.clone().unwrap_or_default());
                format!(
                    "{column} BETWEEN {typed} AND ${}::text::{}",
                    parameter + 1,
                    attribute.sql_type
                )
            }
        };
        predicates.push(predicate);
    }
    let clause = if predicates.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", predicates.join(" AND "))
    };
    Ok((clause, values))
}

fn page_query(
    snapshot: &Snapshot,
    page: &GridPage,
) -> Result<(crate::result_export::ExportQuery, String), AppError> {
    let mut ordering = page.sort.clone();
    for (column, attribute) in snapshot.attributes.iter().enumerate() {
        if attribute.column.primary_key && !ordering.iter().any(|sort| sort.column == column) {
            ordering.push(GridSort {
                column,
                direction: GridDirection::Asc,
            });
        }
    }
    let order = ordering
        .iter()
        .map(|sort| {
            format!(
                "birdsql_source.{} {} NULLS {}",
                quote(&format!("__birdsql_{}", sort.column)),
                if sort.direction == GridDirection::Asc {
                    "ASC"
                } else {
                    "DESC"
                },
                if sort.direction == GridDirection::Asc {
                    "LAST"
                } else {
                    "FIRST"
                }
            )
        })
        .collect::<Vec<_>>()
        .join(", ");
    let names = (0..snapshot.attributes.len())
        .map(|index| quote(&format!("__birdsql_{index}")))
        .collect::<Vec<_>>()
        .join(", ");
    let source = format!(
        "({}\n) AS birdsql_source({names})",
        snapshot.bound_sql.as_deref().unwrap_or(&snapshot.sql)
    );
    let (predicate, parameters) = filter_clause(snapshot, &page.filters)?;
    let projection = text_projection(snapshot.attributes.len());
    let query = crate::result_export::ExportQuery {
        sql: format!("SELECT {projection} FROM {source}{predicate} ORDER BY {order}"),
        search_path: snapshot.search_path.clone(),
        columns: snapshot.labels.clone(),
        parameters,
        source_sql: None,
    };
    Ok((query, format!("SELECT count(*) FROM {source}{predicate}")))
}

pub(crate) fn text_projection(columns: usize) -> String {
    (0..columns).map(|index| {
        let column = format!("birdsql_source.{}", quote(&format!("__birdsql_{index}")));
        format!("CASE WHEN {column} IS NOT DISTINCT FROM NULL THEN NULL ELSE pg_catalog.format('%s', {column}) END")
    }).collect::<Vec<_>>().join(", ")
}

pub(crate) async fn export_query(
    client: &Client,
    snapshot: &Snapshot,
) -> Result<crate::result_export::ExportQuery, AppError> {
    client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&snapshot.search_path],
        )
        .await?;
    validate_snapshot(client, snapshot, "ACCESS SHARE").await?;
    let page = snapshot.page.as_ref().ok_or_else(|| {
        AppError::message("This result has no export recipe. Execute the query again.")
    })?;
    page_query(snapshot, page).map(|(query, _)| query)
}

async fn read_page_inner(
    client: &Client,
    snapshot: &Snapshot,
    mut page: GridPage,
) -> Result<(QueryResult, Snapshot), AppError> {
    let started = Instant::now();
    validate_snapshot(client, snapshot, "ACCESS SHARE").await?;
    let (query, count_sql) = page_query(snapshot, &page)?;
    let mut parameters: Vec<&(dyn ToSql + Sync)> = query
        .parameters
        .iter()
        .map(|value| value as &(dyn ToSql + Sync))
        .collect();
    let total: i64 = client.query_one(&count_sql, &parameters).await?.get(0);
    if page.offset >= total as u64 {
        page.offset =
            (total as u64).saturating_sub(1) / u64::from(page.limit) * u64::from(page.limit);
    }
    let limit = i64::from(page.limit);
    let offset =
        i64::try_from(page.offset).map_err(|_| AppError::message("Invalid page offset."))?;
    let first = parameters.len() + 1;
    parameters.extend([
        &limit as &(dyn ToSql + Sync),
        &offset as &(dyn ToSql + Sync),
    ]);
    let rows = client
        .query(
            &format!("{} LIMIT ${first} OFFSET ${}", query.sql, first + 1),
            &parameters,
        )
        .await?;
    let rows: Vec<Vec<Value>> = rows
        .iter()
        .map(|row| {
            (0..snapshot.attributes.len())
                .map(|index| {
                    row.get::<_, Option<String>>(index)
                        .map(Value::String)
                        .unwrap_or(Value::Null)
                })
                .collect()
        })
        .collect();
    if rows
        .iter()
        .flatten()
        .map(|value| value.as_str().map_or(4, str::len))
        .sum::<usize>()
        > SNAPSHOT_BYTES
    {
        return Err(AppError::message(
            "This page exceeds the 32 MiB safe result limit. Choose a smaller page size.",
        ));
    }
    if !unique_rows(&snapshot.attributes, &rows) {
        return Err(AppError::message(
            "This result no longer has unique primary-key identities. Open the table again.",
        ));
    }
    page.total_rows = total as u64;
    page.has_next = page.offset.saturating_add(rows.len() as u64) < page.total_rows;
    let mut refreshed = snapshot.clone();
    refreshed.descriptor.token = token()?;
    refreshed.rows = rows.clone();
    refreshed.page = Some(page.clone());
    let page_token = page.token.clone();
    let result = QueryResult {
        statements: vec![StatementResult {
            command: "SELECT".into(),
            columns: snapshot
                .labels
                .iter()
                .zip(&snapshot.attributes)
                .map(|(label, attribute)| ResultColumn {
                    name: label.clone(),
                    data_type_id: attribute.type_oid,
                })
                .collect(),
            rows,
            row_count: page.total_rows,
            truncated: page.has_next || page.offset > 0,
            edit: Some(refreshed.descriptor.clone()),
            read_only_reason: None,
            page: Some(page),
            paging_unavailable_reason: None,
            export_token: Some(page_token),
            export_unavailable_reason: None,
        }],
        duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        notices: Vec::new(),
    };
    Ok((result, refreshed))
}

fn unique_rows(attributes: &[Attribute], rows: &[Vec<Value>]) -> bool {
    let key_indices: Vec<usize> = attributes
        .iter()
        .enumerate()
        .filter(|(_, attribute)| attribute.column.primary_key)
        .map(|(index, _)| index)
        .collect();
    let mut seen = BTreeSet::new();
    rows.iter().all(|row| {
        if row.len() != attributes.len() {
            return false;
        }
        let keys: Option<Vec<String>> = key_indices
            .iter()
            .map(|index| row[*index].as_str().map(str::to_owned))
            .collect();
        keys.is_some_and(|keys| seen.insert(keys))
    })
}

pub(crate) fn validate_changes(
    snapshot: &Snapshot,
    changes: &[GridChange],
) -> Result<(), AppError> {
    if changes.is_empty() || changes.len() > CHANGE_LIMIT {
        return Err(AppError::message(
            "Submit between 1 and 5000 row changes at a time.",
        ));
    }
    let mut touched = BTreeSet::new();
    for change in changes {
        let values = match change {
            GridChange::Update { row, values } => {
                validate_row(snapshot, *row, &mut touched)?;
                if values.is_empty() {
                    return Err(AppError::message("The row update has no changed cells."));
                }
                Some(values)
            }
            GridChange::Delete { row } => {
                validate_row(snapshot, *row, &mut touched)?;
                None
            }
            GridChange::Insert { values } => Some(values),
        };
        if let Some(values) = values {
            let mut columns = BTreeSet::new();
            for cell in values {
                let attribute = snapshot.attributes.get(cell.column).ok_or_else(|| {
                    AppError::message("The changed column does not belong to this result.")
                })?;
                if !columns.insert(cell.column) {
                    return Err(AppError::message(
                        "A column cannot be changed twice in one row.",
                    ));
                }
                if attribute.column.generated && !matches!(cell.value, GridValue::Default) {
                    return Err(AppError::message(format!(
                        "{} is generated by PostgreSQL and cannot be edited.",
                        attribute.column.name
                    )));
                }
                if matches!(cell.value, GridValue::Null) && !attribute.column.nullable {
                    return Err(AppError::message(format!(
                        "{} does not allow NULL.",
                        attribute.column.name
                    )));
                }
                if let GridValue::Value { value } = &cell.value
                    && (value.len() > 2_000_000 || value.contains('\0'))
                {
                    return Err(AppError::message(
                        "A cell must be smaller than 2 MB and cannot contain a zero byte.",
                    ));
                }
            }
        }
    }
    Ok(())
}

fn validate_row(
    snapshot: &Snapshot,
    row: usize,
    touched: &mut BTreeSet<usize>,
) -> Result<(), AppError> {
    if row >= snapshot.rows.len() || !touched.insert(row) {
        return Err(AppError::message(
            "A changed row must refer to one original result row exactly once.",
        ));
    }
    Ok(())
}

pub(crate) async fn apply_changes(
    client: &Client,
    snapshot: &Snapshot,
    changes: &[GridChange],
) -> Result<(QueryResult, Snapshot), AppError> {
    let previous_path: String = client
        .query_one("SELECT pg_catalog.current_setting('search_path')", &[])
        .await?
        .get(0);
    client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&snapshot.search_path],
        )
        .await?;
    let result = apply_changes_inner(client, snapshot, changes).await;
    let restored = client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&previous_path],
        )
        .await;
    match result {
        Ok(result) => {
            restored?;
            Ok(result)
        }
        Err(error) => Err(error),
    }
}

async fn apply_changes_inner(
    client: &Client,
    snapshot: &Snapshot,
    changes: &[GridChange],
) -> Result<(QueryResult, Snapshot), AppError> {
    validate_snapshot(client, snapshot, "ROW EXCLUSIVE").await?;
    for change in changes {
        let mut parameters: Vec<Option<String>> = Vec::new();
        let sql = match change {
            GridChange::Update { row, values } => {
                let set: Vec<String> = values
                    .iter()
                    .map(|cell| {
                        let attribute = &snapshot.attributes[cell.column];
                        format!(
                            "{} = {}",
                            quote(&attribute.column.name),
                            expression(&cell.value, attribute, &mut parameters)
                        )
                    })
                    .collect();
                format!(
                    "UPDATE {} SET {} WHERE {}",
                    snapshot.relation,
                    set.join(", "),
                    predicate(snapshot, *row, &mut parameters)
                )
            }
            GridChange::Delete { row } => format!(
                "DELETE FROM {} WHERE {}",
                snapshot.relation,
                predicate(snapshot, *row, &mut parameters)
            ),
            GridChange::Insert { values } => {
                let selected: Vec<&GridCell> = values
                    .iter()
                    .filter(|cell| !matches!(cell.value, GridValue::Default))
                    .collect();
                if selected.is_empty() {
                    format!("INSERT INTO {} DEFAULT VALUES", snapshot.relation)
                } else {
                    let columns: Vec<String> = selected
                        .iter()
                        .map(|cell| quote(&snapshot.attributes[cell.column].column.name))
                        .collect();
                    let expressions: Vec<String> = selected
                        .iter()
                        .map(|cell| {
                            expression(
                                &cell.value,
                                &snapshot.attributes[cell.column],
                                &mut parameters,
                            )
                        })
                        .collect();
                    format!(
                        "INSERT INTO {} ({}) VALUES ({})",
                        snapshot.relation,
                        columns.join(", "),
                        expressions.join(", ")
                    )
                }
            }
        };
        let bound: Vec<&(dyn ToSql + Sync)> = parameters
            .iter()
            .map(|parameter| parameter as &(dyn ToSql + Sync))
            .collect();
        let changed = client.execute(&sql, &bound).await?;
        if changed != 1 {
            return Err(AppError::message(
                "This row changed or was deleted since it was loaded. No changes from this submission were applied; refresh the result and try again.",
            ));
        }
    }
    if let Some(page) = snapshot.page.clone() {
        return read_page(client, snapshot, page).await;
    }
    reload_inner(client, snapshot).await
}

pub(crate) async fn reload(
    client: &Client,
    snapshot: &Snapshot,
) -> Result<(QueryResult, Snapshot), AppError> {
    if let Some(page) = snapshot.page.clone() {
        return read_page(client, snapshot, page).await;
    }
    let previous_path: String = client
        .query_one("SELECT pg_catalog.current_setting('search_path')", &[])
        .await?
        .get(0);
    client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&snapshot.search_path],
        )
        .await?;
    let result = reload_inner(client, snapshot).await;
    let restored = client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&previous_path],
        )
        .await;
    match result {
        Ok(result) => {
            restored?;
            Ok(result)
        }
        Err(error) => Err(error),
    }
}

async fn reload_inner(
    client: &Client,
    snapshot: &Snapshot,
) -> Result<(QueryResult, Snapshot), AppError> {
    validate_snapshot(client, snapshot, "ACCESS SHARE").await?;
    let mut result = read_result(
        client,
        snapshot.bound_sql.as_deref().unwrap_or(&snapshot.sql),
    )
    .await?;
    let statement = result
        .statements
        .first_mut()
        .ok_or_else(|| AppError::message("PostgreSQL did not return the refreshed table."))?;
    let mut refreshed = snapshot.clone();
    if !unique_rows(&snapshot.attributes, &statement.rows)
        || statement
            .rows
            .iter()
            .flatten()
            .map(|value| value.as_str().map_or(4, str::len))
            .sum::<usize>()
            > SNAPSHOT_BYTES
    {
        return Err(AppError::message(
            "The refreshed result no longer has safe unique row identities or exceeds the 32 MiB limit.",
        ));
    }
    refreshed.descriptor.token = token()?;
    refreshed.rows = statement.rows.clone();
    for (column, attribute) in statement.columns.iter_mut().zip(&snapshot.attributes) {
        column.data_type_id = attribute.type_oid;
    }
    statement.edit = Some(refreshed.descriptor.clone());
    Ok((result, refreshed))
}

fn expression(
    value: &GridValue,
    attribute: &Attribute,
    parameters: &mut Vec<Option<String>>,
) -> String {
    match value {
        GridValue::Default => "DEFAULT".into(),
        GridValue::Null => {
            parameters.push(None);
            format!(
                "(${}::pg_catalog.text)::{}",
                parameters.len(),
                attribute.sql_type
            )
        }
        GridValue::Value { value } => {
            parameters.push(Some(value.clone()));
            format!(
                "(${}::pg_catalog.text)::{}",
                parameters.len(),
                attribute.sql_type
            )
        }
    }
}

fn predicate(snapshot: &Snapshot, row: usize, parameters: &mut Vec<Option<String>>) -> String {
    snapshot
        .attributes
        .iter()
        .zip(&snapshot.rows[row])
        .map(|(attribute, value)| {
            parameters.push(value.as_str().map(str::to_owned));
            format!(
                "{}::pg_catalog.text IS NOT DISTINCT FROM ((${}::pg_catalog.text)::{})::pg_catalog.text",
                quote(&attribute.column.name),
                parameters.len(),
                attribute.sql_type
            )
        })
        .collect::<Vec<_>>()
        .join(" AND ")
}

pub(crate) fn quote(identifier: &str) -> String {
    format!("\"{}\"", identifier.replace('"', "\"\""))
}

pub(crate) fn token() -> Result<String, AppError> {
    let mut bytes = [0_u8; 24];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(&mut bytes))
        .map_err(|_| AppError::message("Cannot create a secure result identifier."))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(crate) fn transaction_boundary(sql: &str) -> bool {
    words(sql).is_some_and(|tokens| {
        tokens.split(|token| token == ";").any(|statement| {
            match statement.first().map(String::as_str) {
                Some("COMMIT" | "END" | "ABORT") => true,
                Some("ROLLBACK") => {
                    let mut next = 1;
                    if statement
                        .get(next)
                        .is_some_and(|token| matches!(token.as_str(), "WORK" | "TRANSACTION"))
                    {
                        next += 1;
                    }
                    statement.get(next).map(String::as_str) != Some("TO")
                }
                _ => false,
            }
        })
    })
}

pub(crate) fn editable_select(sql: &str) -> bool {
    let Some(mut tokens) = words(sql) else {
        return false;
    };
    if tokens.last().is_some_and(|token| token == ";") {
        tokens.pop();
    }
    if tokens.first().map(String::as_str) != Some("SELECT")
        || tokens.iter().any(|token| token == ";")
    {
        return false;
    }
    if tokens.iter().filter(|token| *token == "SELECT").count() != 1
        || tokens.iter().any(|token| {
            matches!(
                token.as_str(),
                "JOIN"
                    | "GROUP"
                    | "HAVING"
                    | "DISTINCT"
                    | "UNION"
                    | "EXCEPT"
                    | "INTERSECT"
                    | "WITH"
                    | "INTO"
                    | "WINDOW"
                    | "FOR"
                    | "TABLESAMPLE"
                    | "LATERAL"
            )
        })
    {
        return false;
    }
    if tokens.windows(2).any(|pair| {
        pair[1] == "("
            && identifier(&pair[0])
            && !matches!(pair[0].as_str(), "IN" | "AND" | "OR" | "NOT" | "WHERE")
    }) {
        return false;
    }
    let Some(from) = tokens.iter().position(|token| token == "FROM") else {
        return false;
    };
    let end = tokens
        .iter()
        .enumerate()
        .skip(from + 1)
        .find(|(_, token)| {
            matches!(
                token.as_str(),
                "WHERE" | "ORDER" | "LIMIT" | "OFFSET" | "FETCH"
            )
        })
        .map(|(index, _)| index)
        .unwrap_or(tokens.len());
    let target = &tokens[from + 1..end];
    if target.is_empty()
        || target
            .iter()
            .any(|token| matches!(token.as_str(), "," | "(" | ")"))
    {
        return false;
    }
    let mut index = 0;
    if target[index] == "ONLY" {
        index += 1;
    }
    if index >= target.len() || !identifier(&target[index]) {
        return false;
    }
    index += 1;
    if target.get(index).map(String::as_str) == Some(".") {
        index += 1;
        if target.get(index).is_none_or(|token| !identifier(token)) {
            return false;
        }
        index += 1;
    }
    if target.get(index).map(String::as_str) == Some("AS") {
        index += 1;
    }
    if target.get(index).is_some_and(|token| identifier(token)) {
        index += 1;
    }
    index == target.len()
}

fn identifier(token: &str) -> bool {
    token.starts_with('"')
        || token
            .chars()
            .all(|character| character.is_alphanumeric() || character == '_' || character == '$')
}

pub(crate) fn words(sql: &str) -> Option<Vec<String>> {
    let chars: Vec<char> = sql.chars().collect();
    let mut tokens = Vec::new();
    let mut index = 0;
    while index < chars.len() {
        let current = chars[index];
        if current.is_whitespace() {
            index += 1;
            continue;
        }
        if current == '-' && chars.get(index + 1) == Some(&'-') {
            index += 2;
            while index < chars.len() && chars[index] != '\n' {
                index += 1;
            }
            continue;
        }
        if current == '/' && chars.get(index + 1) == Some(&'*') {
            index += 2;
            let mut depth = 1;
            while index < chars.len() && depth > 0 {
                if chars[index] == '/' && chars.get(index + 1) == Some(&'*') {
                    depth += 1;
                    index += 2;
                } else if chars[index] == '*' && chars.get(index + 1) == Some(&'/') {
                    depth -= 1;
                    index += 2;
                } else {
                    index += 1;
                }
            }
            if depth != 0 {
                return None;
            }
            continue;
        }
        if current == '\'' || current == '"' {
            let start = index;
            index += 1;
            loop {
                if index >= chars.len() {
                    return None;
                }
                if chars[index] == current {
                    index += 1;
                    if chars.get(index) == Some(&current) {
                        index += 1;
                    } else {
                        break;
                    }
                } else if chars[index] == '\\' && current == '\'' {
                    return None;
                } else {
                    index += 1;
                }
            }
            tokens.push(if current == '"' {
                chars[start..index].iter().collect()
            } else {
                "'literal'".into()
            });
            continue;
        }
        if current == '$' {
            return None;
        }
        if current.is_alphanumeric() || current == '_' {
            let start = index;
            index += 1;
            while index < chars.len()
                && (chars[index].is_alphanumeric() || chars[index] == '_' || chars[index] == '$')
            {
                index += 1;
            }
            tokens.push(
                chars[start..index]
                    .iter()
                    .collect::<String>()
                    .to_uppercase(),
            );
        } else {
            tokens.push(current.to_string());
            index += 1;
        }
    }
    Some(tokens)
}

#[cfg(test)]
mod tests;
