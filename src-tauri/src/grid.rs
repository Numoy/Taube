use crate::database::AppError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::io::Read;
use tokio_postgres::Client;

mod cache;
mod edits;
mod inspection;
mod paging;
mod results;
mod sql;

pub(crate) use cache::GridCache;
pub(crate) use edits::{apply_changes, reload, validate_changes};
pub(crate) use inspection::{describe_result_columns, inspect};
use paging::valid_filter_value;
pub(crate) use paging::{
    export_query, initial_page, read_page, requested_page, restoration_spec, restore_page,
    text_projection,
};
pub(crate) use results::read_result;
pub(crate) use sql::{editable_select, pageable_select, quote, transaction_boundary, words};

const ROW_LIMIT: usize = 5000;

const SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub array_delimiter: Option<char>,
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

pub(crate) fn token() -> Result<String, AppError> {
    let mut bytes = [0_u8; 24];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(&mut bytes))
        .map_err(|_| AppError::message("Cannot create a secure result identifier."))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
mod tests;
