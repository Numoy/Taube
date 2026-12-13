use super::{ROW_LIMIT, SNAPSHOT_BYTES};
use crate::database::{AppError, QueryResult, ResultColumn, StatementResult};
use futures_util::{StreamExt, pin_mut};
use serde_json::Value;
use std::mem::size_of;
use std::time::{Duration, Instant};
use tokio_postgres::{Client, SimpleQueryMessage, types::ToSql};

const SIZE_REASON: &str = "The 32 MiB result display limit was reached. Only the first loaded rows are shown. Select fewer rows or columns, or smaller values.";
const SUMMARY_BYTES: usize = 4 * size_of::<StatementResult>() + 256;

struct Budget {
    remaining: usize,
}

impl Budget {
    fn take(&mut self, bytes: usize) -> bool {
        if bytes > self.remaining {
            return false;
        }
        self.remaining -= bytes;
        true
    }

    fn statement<'a>(&mut self, columns: impl Iterator<Item = &'a str>) -> bool {
        self.take(columns.fold(
            4 * size_of::<StatementResult>() + SIZE_REASON.len(),
            |bytes, name| bytes.saturating_add(2 * size_of::<ResultColumn>() + name.len()),
        ))
    }

    fn row<'a>(&mut self, values: impl Iterator<Item = Option<&'a str>>) -> bool {
        self.take(values.fold(4 * size_of::<Vec<Value>>(), |bytes, value| {
            bytes.saturating_add(size_of::<Value>() + value.map_or(0, str::len))
        }))
    }
}

pub(crate) async fn read_result(client: &Client, sql: &str) -> Result<QueryResult, AppError> {
    read_result_with_limit(client, sql, SNAPSHOT_BYTES).await
}

pub(super) async fn read_result_with_limit(
    client: &Client,
    sql: &str,
    limit: usize,
) -> Result<QueryResult, AppError> {
    let started = Instant::now();
    let stream = client.simple_query_raw(sql).await?;
    pin_mut!(stream);
    let mut budget = Budget {
        remaining: limit.saturating_sub(SUMMARY_BYTES),
    };
    let mut statements = Vec::new();
    let mut statement = StatementResult::default();
    let mut received = 0_u64;
    let mut described = false;
    let mut metadata_overflow = false;
    let mut omitted_statements = 0_u64;
    let mut omitted_rows = 0_u64;
    while let Some(message) = stream.next().await {
        match message {
            Err(error) => {
                if error.as_db_error().is_some() && !client.is_closed() {
                    let _ = tokio::time::timeout(Duration::from_secs(15), stream.next()).await;
                }
                return Err(error.into());
            }
            Ok(SimpleQueryMessage::RowDescription(columns)) => {
                described = true;
                if !metadata_overflow {
                    if budget.statement(columns.iter().map(|column| column.name())) {
                        statement.columns = columns
                            .iter()
                            .map(|column| ResultColumn {
                                name: column.name().to_owned(),
                                data_type_id: 0,
                                data_type: None,
                            })
                            .collect();
                    } else {
                        metadata_overflow = true;
                    }
                }
            }
            Ok(SimpleQueryMessage::Row(row)) => {
                received = received.saturating_add(1);
                if !metadata_overflow
                    && statement.read_only_reason.is_none()
                    && statement.rows.len() < ROW_LIMIT
                {
                    if budget.row((0..row.len()).map(|index| row.get(index))) {
                        statement.rows.push(
                            (0..row.len())
                                .map(|index| {
                                    row.get(index)
                                        .map(|value| Value::String(value.to_owned()))
                                        .unwrap_or(Value::Null)
                                })
                                .collect(),
                        );
                    } else {
                        statement.read_only_reason = Some(SIZE_REASON.into());
                    }
                }
            }
            Ok(SimpleQueryMessage::CommandComplete(row_count)) => {
                if !metadata_overflow && !described && !budget.statement(std::iter::empty()) {
                    metadata_overflow = true;
                }
                if !metadata_overflow {
                    statement.command = "Statement".into();
                    statement.row_count = row_count;
                    statement.truncated = received > statement.rows.len() as u64;
                    statements.push(std::mem::take(&mut statement));
                } else {
                    omitted_statements = omitted_statements.saturating_add(1);
                    omitted_rows = omitted_rows.saturating_add(row_count);
                }
                received = 0;
                described = false;
            }
            _ => {}
        }
    }
    if metadata_overflow {
        statements.push(StatementResult {
            command: format!(
                "{omitted_statements} additional statement results omitted (32 MiB display limit)"
            ),
            row_count: omitted_rows,
            truncated: true,
            ..StatementResult::default()
        });
    }
    Ok(QueryResult {
        statements,
        duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        notices: Vec::new(),
    })
}

pub(super) async fn read_page_rows(
    client: &Client,
    sql: &str,
    parameters: &[&(dyn ToSql + Sync)],
    metadata_bytes: usize,
) -> Result<Vec<Vec<Value>>, AppError> {
    let stream = client.query_raw(sql, parameters.iter().copied()).await?;
    pin_mut!(stream);
    let mut budget = Budget {
        remaining: SNAPSHOT_BYTES,
    };
    let mut oversized = !budget.take(metadata_bytes);
    let mut rows = Vec::new();
    while let Some(row) = stream.next().await {
        let row = row?;
        if !oversized {
            oversized = !budget.row((0..row.len()).map(|index| row.get::<_, Option<&str>>(index)));
            if !oversized {
                rows.push(
                    (0..row.len())
                        .map(|index| {
                            row.get::<_, Option<String>>(index)
                                .map(Value::String)
                                .unwrap_or(Value::Null)
                        })
                        .collect(),
                );
            }
        }
    }
    if oversized {
        return Err(AppError::message(
            "This page exceeds the 32 MiB safe result limit. Choose a smaller page size.",
        ));
    }
    Ok(rows)
}
