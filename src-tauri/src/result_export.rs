mod xlsx;

use crate::database::AppError;
use crate::grid;
use futures_util::{TryStreamExt, pin_mut};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tokio::io::{AsyncWriteExt, BufWriter};
use tokio::sync::Notify;
use tokio_postgres::{Client, types::ToSql};

const INPUT_LIMIT: usize = 32 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Csv,
    Json,
    Geojson,
    Ndjson,
    Sql,
    Markdown,
    Xlsx,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ExportScope {
    Selected,
    Loaded,
    All,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultExportRequest {
    pub export_id: String,
    pub format: ExportFormat,
    pub scope: ExportScope,
    pub token: Option<String>,
    pub columns: Option<Vec<String>>,
    pub rows: Option<Vec<Vec<Value>>>,
    #[serde(default)]
    pub geometry_column: Option<usize>,
    #[serde(default)]
    pub table_name: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultExportProgress {
    pub export_id: String,
    pub rows: u64,
    pub bytes: u64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultExportResult {
    pub path: String,
    pub rows: u64,
    pub bytes: u64,
}

impl ResultExportRequest {
    pub fn validate(&self) -> Result<(), AppError> {
        if self.export_id.is_empty()
            || self.export_id.len() > 128
            || !self
                .export_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err(AppError::message("The export identifier is invalid."));
        }
        if self
            .table_name
            .as_deref()
            .is_some_and(|name| name.len() > 512 || name.contains('\0'))
        {
            return Err(AppError::message("The export table name is invalid."));
        }
        if self.scope == ExportScope::All {
            if self
                .token
                .as_ref()
                .is_none_or(|token| token.is_empty() || token.len() > 128)
                || self.columns.is_some()
                || self.rows.is_some()
            {
                return Err(AppError::message(
                    "Export all requires the original live result. Execute the query again.",
                ));
            }
        } else {
            let columns = self
                .columns
                .as_ref()
                .ok_or_else(|| AppError::message("Select result columns to export."))?;
            let rows = self
                .rows
                .as_ref()
                .ok_or_else(|| AppError::message("Select result rows to export."))?;
            if columns.is_empty()
                || columns.len() > 1664
                || rows.len() > 10_000
                || columns.iter().any(|column| column.len() > 64 * 1024)
                || rows.iter().any(|row| row.len() != columns.len())
                || (self.format == ExportFormat::Geojson
                    && self
                        .geometry_column
                        .is_some_and(|index| index >= columns.len()))
                || serde_json::to_vec(&(columns, rows))
                    .map_or(true, |value| value.len() > INPUT_LIMIT)
            {
                return Err(AppError::message(
                    "The selected or loaded export exceeds the 32 MiB limit, or its columns do not match. Use All matching rows for large results.",
                ));
            }
        }
        Ok(())
    }

    pub fn extension(&self) -> &'static str {
        match self.format {
            ExportFormat::Csv => "csv",
            ExportFormat::Json => "json",
            ExportFormat::Geojson => "geojson",
            ExportFormat::Ndjson => "ndjson",
            ExportFormat::Sql => "sql",
            ExportFormat::Markdown => "md",
            ExportFormat::Xlsx => "xlsx",
        }
    }
}

#[derive(Clone)]
pub(crate) struct ExportQuery {
    pub sql: String,
    pub search_path: String,
    pub columns: Vec<String>,
    pub parameters: Vec<String>,
    pub source_sql: Option<String>,
}

impl ExportQuery {
    pub fn memory_size(&self) -> usize {
        self.sql.capacity()
            + self.source_sql.as_ref().map_or(0, String::capacity)
            + self.search_path.capacity()
            + self.columns.iter().map(String::capacity).sum::<usize>()
            + self.parameters.iter().map(String::capacity).sum::<usize>()
    }
}

#[derive(Clone)]
pub(crate) struct ExportCancellation {
    pub id: String,
    canceled: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

impl ExportCancellation {
    pub fn new(id: String) -> Self {
        Self {
            id,
            canceled: Arc::new(AtomicBool::new(false)),
            notify: Arc::new(Notify::new()),
        }
    }

    pub fn cancel(&self) {
        self.canceled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    pub async fn cancelled(&self) {
        while !self.canceled.load(Ordering::SeqCst) {
            self.notify.notified().await;
        }
    }

    pub fn check(&self) -> Result<(), AppError> {
        if self.canceled.load(Ordering::SeqCst) {
            Err(AppError::message(
                "Result export canceled. The destination was not changed.",
            ))
        } else {
            Ok(())
        }
    }
}

pub(crate) fn read_query(sql: &str) -> Option<String> {
    let mut tokens = grid::words(sql)?;
    if tokens.last().is_some_and(|token| token == ";") {
        tokens.pop();
    }
    let has_locking_clause = tokens.windows(2).any(|pair| {
        pair[0] == "FOR" && matches!(pair[1].as_str(), "UPDATE" | "NO" | "SHARE" | "KEY")
    });
    if has_locking_clause
        || !matches!(
            tokens.first().map(String::as_str),
            Some("SELECT" | "WITH" | "VALUES" | "TABLE")
        )
        || tokens.iter().any(|token| {
            matches!(
                token.as_str(),
                ";" | "INSERT"
                    | "UPDATE"
                    | "DELETE"
                    | "MERGE"
                    | "INTO"
                    | "CALL"
                    | "DO"
                    | "CREATE"
                    | "ALTER"
                    | "DROP"
                    | "TRUNCATE"
                    | "COPY"
                    | "LOCK"
            )
        })
    {
        return None;
    }
    let mut normalized = sql.to_owned();
    for (index, _) in sql.rmatch_indices(';') {
        if grid::words(&sql[index + 1..]).is_some_and(|suffix| suffix.is_empty())
            && grid::words(&sql[..index]).is_some_and(|prefix| prefix == tokens)
        {
            normalized.remove(index);
            break;
        }
    }
    Some(normalized)
}

enum ExportWriter {
    Text(BufWriter<tokio::fs::File>),
    Xlsx(Box<xlsx::XlsxWriter>),
}

pub(crate) struct ExportFile {
    temporary: tempfile::NamedTempFile,
    writer: ExportWriter,
    destination: PathBuf,
    format: ExportFormat,
    columns: Vec<String>,
    unique_keys: Vec<String>,
    sql_table: String,
    geometry_column: usize,
    progress: ResultExportProgress,
    last_progress: Instant,
}

impl ExportFile {
    pub async fn create(
        path: &Path,
        request: &ResultExportRequest,
        columns: &[String],
    ) -> Result<Self, AppError> {
        if !path.is_absolute() || path.file_name().is_none() {
            return Err(AppError::message(
                "Choose an absolute result export destination.",
            ));
        }
        let geometry_column = request.geometry_column.unwrap_or(0);
        if request.format == ExportFormat::Geojson && geometry_column >= columns.len() {
            return Err(AppError::message(
                "Select a valid geometry column for GeoJSON export.",
            ));
        }
        let temporary =
            tempfile::Builder::new()
                .prefix(".taube-result-")
                .tempfile_in(path.parent().ok_or_else(|| {
                    AppError::message("The export destination has no parent folder.")
                })?)
                .map_err(io_error)?;
        let reopened = temporary.reopen().map_err(io_error)?;
        let writer = if request.format == ExportFormat::Xlsx {
            ExportWriter::Xlsx(Box::new(xlsx::XlsxWriter::create(reopened, columns)?))
        } else {
            ExportWriter::Text(BufWriter::with_capacity(
                64 * 1024,
                tokio::fs::File::from_std(reopened),
            ))
        };
        let unique_keys = unique_column_keys(columns);
        let sql_table = format_sql_table_name(request.table_name.as_deref());
        let mut output = Self {
            temporary,
            writer,
            destination: path.to_owned(),
            format: request.format.clone(),
            columns: columns.to_vec(),
            unique_keys,
            sql_table,
            geometry_column,
            progress: ResultExportProgress {
                export_id: request.export_id.clone(),
                rows: 0,
                bytes: 0,
            },
            last_progress: Instant::now(),
        };
        match request.format {
            ExportFormat::Csv => {
                output
                    .write(&csv_record(
                        columns.iter().map(|value| Some(value.as_str())),
                    ))
                    .await?
            }
            ExportFormat::Json => {
                output
                    .write(&format!(
                        "{{\"columns\":{},\"rows\":[",
                        serde_json::to_string(columns).map_err(|_| AppError::message(
                            "Export column names could not be encoded."
                        ))?
                    ))
                    .await?
            }
            ExportFormat::Geojson => {
                output
                    .write("{\"type\":\"FeatureCollection\",\"features\":[")
                    .await?
            }
            ExportFormat::Markdown => {
                let header = markdown_record(columns.iter().map(|value| Some(value.as_str())));
                let divider = format!(
                    "| {} |\n",
                    columns
                        .iter()
                        .map(|_| "---")
                        .collect::<Vec<_>>()
                        .join(" | ")
                );
                output.write(&format!("{header}{divider}")).await?;
            }
            ExportFormat::Ndjson | ExportFormat::Sql | ExportFormat::Xlsx => {}
        }
        Ok(output)
    }

    async fn write(&mut self, text: &str) -> Result<(), AppError> {
        if text.len() > INPUT_LIMIT {
            return Err(AppError::message(
                "A result row exceeds the 32 MiB export limit. Export fewer or smaller columns.",
            ));
        }
        if let ExportWriter::Text(file) = &mut self.writer {
            file.write_all(text.as_bytes()).await.map_err(io_error)?;
            self.progress.bytes += text.len() as u64;
        }
        Ok(())
    }

    pub async fn row(
        &mut self,
        row: &[Value],
        cancellation: &ExportCancellation,
        progress: &impl Fn(ResultExportProgress),
    ) -> Result<(), AppError> {
        cancellation.check()?;
        if let ExportWriter::Xlsx(writer) = &mut self.writer {
            self.progress.bytes = writer.write_row(row)?;
            self.progress.rows += 1;
            if self.progress.rows.is_multiple_of(128)
                || self.last_progress.elapsed() >= Duration::from_millis(150)
            {
                progress(self.progress.clone());
                self.last_progress = Instant::now();
            }
            return Ok(());
        }
        let text = match self.format {
            ExportFormat::Csv => {
                let cells = row_cells(row);
                csv_record(cells.iter().map(Option::as_deref))
            }
            ExportFormat::Json => format!(
                "{}{}",
                if self.progress.rows == 0 { "" } else { "," },
                serde_json::to_string(row)
                    .map_err(|_| AppError::message("A result row could not be encoded."))?
            ),
            ExportFormat::Geojson => {
                let feature = crate::extensions::postgis::geojson_feature(
                    &self.columns,
                    row,
                    self.geometry_column,
                )
                .map_err(|mut error| {
                    error.message =
                        format!("GeoJSON row {}. {}", self.progress.rows + 1, error.message);
                    error
                })?;
                format!(
                    "{}{}",
                    if self.progress.rows == 0 { "" } else { "," },
                    serde_json::to_string(&feature).map_err(|_| AppError::message(
                        "A GeoJSON feature could not be encoded."
                    ))?
                )
            }
            ExportFormat::Ndjson => {
                let mut object = serde_json::Map::with_capacity(self.unique_keys.len());
                for (key, value) in self.unique_keys.iter().zip(row.iter()) {
                    object.insert(key.clone(), value.clone());
                }
                let mut line = serde_json::to_string(&Value::Object(object))
                    .map_err(|_| AppError::message("A result row could not be encoded."))?;
                line.push('\n');
                line
            }
            ExportFormat::Sql => sql_insert_record(&self.sql_table, &self.columns, row),
            ExportFormat::Markdown => {
                let cells = row_cells(row);
                markdown_record(cells.iter().map(Option::as_deref))
            }
            ExportFormat::Xlsx => unreachable!(),
        };
        self.write(&text).await?;
        self.progress.rows += 1;
        if self.progress.rows.is_multiple_of(128)
            || self.last_progress.elapsed() >= Duration::from_millis(150)
        {
            progress(self.progress.clone());
            self.last_progress = Instant::now();
        }
        Ok(())
    }

    pub async fn finish(
        mut self,
        cancellation: &ExportCancellation,
        progress: &impl Fn(ResultExportProgress),
    ) -> Result<ResultExportResult, AppError> {
        if matches!(self.format, ExportFormat::Json | ExportFormat::Geojson) {
            self.write("]}\n").await?;
        }
        match self.writer {
            ExportWriter::Text(mut file) => {
                file.flush().await.map_err(io_error)?;
                file.get_ref().sync_all().await.map_err(io_error)?;
            }
            ExportWriter::Xlsx(writer) => {
                self.progress.bytes = writer.finish()?;
            }
        }
        progress(self.progress.clone());
        cancellation.check()?;
        self.temporary
            .persist(&self.destination)
            .map_err(|error| io_error(error.error))?;
        Ok(ResultExportResult {
            path: self.destination.to_string_lossy().into_owned(),
            rows: self.progress.rows,
            bytes: self.progress.bytes,
        })
    }
}

fn row_cells(row: &[Value]) -> Vec<Option<String>> {
    row.iter()
        .map(|value| match value {
            Value::Null => None,
            Value::String(value) => Some(value.clone()),
            other => Some(other.to_string()),
        })
        .collect()
}

fn unique_column_keys(columns: &[String]) -> Vec<String> {
    let mut counts = std::collections::HashMap::<String, usize>::new();
    let mut keys = Vec::with_capacity(columns.len());
    for name in columns {
        let entry = counts.entry(name.clone()).or_insert(0);
        *entry += 1;
        if *entry == 1 {
            keys.push(name.clone());
        } else {
            keys.push(format!("{name}_{}", *entry));
        }
    }
    keys
}

fn format_sql_table_name(raw: Option<&str>) -> String {
    let trimmed = raw.map(str::trim).filter(|value| !value.is_empty());
    let Some(name) = trimmed else {
        return grid::quote("exported_rows");
    };
    if let Some((schema, table)) = name.split_once('.')
        && !schema.is_empty()
        && !table.is_empty()
    {
        return format!("{}.{}", grid::quote(schema), grid::quote(table));
    }
    grid::quote(name)
}

fn sql_literal(value: &Value) -> String {
    match value {
        Value::Null => "NULL".to_owned(),
        Value::Bool(flag) => if *flag { "TRUE" } else { "FALSE" }.to_owned(),
        Value::Number(number) => number.to_string(),
        Value::String(text) => {
            if text.contains('\\') || text.contains('\n') || text.contains('\r') {
                let escaped = text
                    .replace('\\', "\\\\")
                    .replace('\'', "''")
                    .replace('\n', "\\n")
                    .replace('\r', "\\r");
                format!("E'{escaped}'")
            } else {
                format!("'{}'", text.replace('\'', "''"))
            }
        }
        other => {
            let text = other.to_string();
            format!("'{}'", text.replace('\'', "''"))
        }
    }
}

fn sql_insert_record(table: &str, columns: &[String], row: &[Value]) -> String {
    let cols = columns
        .iter()
        .map(|col| grid::quote(col))
        .collect::<Vec<_>>()
        .join(", ");
    let vals = row.iter().map(sql_literal).collect::<Vec<_>>().join(", ");
    format!("INSERT INTO {table} ({cols}) VALUES ({vals});\n")
}

fn markdown_record<'a>(cells: impl Iterator<Item = Option<&'a str>>) -> String {
    let rendered = cells
        .map(|cell| match cell {
            None => "*NULL*".to_owned(),
            Some(text) => text
                .replace('|', "\\|")
                .replace("\r\n", "<br>")
                .replace(['\n', '\r'], "<br>"),
        })
        .collect::<Vec<_>>()
        .join(" | ");
    format!("| {rendered} |\n")
}

fn io_error(error: std::io::Error) -> AppError {
    AppError::message(format!(
        "The result export file could not be written: {error}"
    ))
}

fn csv_record<'a>(cells: impl Iterator<Item = Option<&'a str>>) -> String {
    let mut record = String::new();
    for (index, cell) in cells.enumerate() {
        if index > 0 {
            record.push(',');
        }
        if let Some(cell) = cell {
            if cell.is_empty() || cell.contains([',', '"', '\r', '\n']) {
                record.push('"');
                record.push_str(&cell.replace('"', "\"\""));
                record.push('"');
            } else {
                record.push_str(cell);
            }
        }
    }
    record.push_str("\r\n");
    record
}

pub(crate) async fn stream_query(
    client: &Client,
    query: &ExportQuery,
    output: &mut ExportFile,
    cancellation: &ExportCancellation,
    progress: &impl Fn(ResultExportProgress),
) -> Result<(), AppError> {
    client
        .query_one(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            &[&query.search_path],
        )
        .await?;
    let sql = if let Some(original) = &query.source_sql {
        let prepared = client.prepare(original).await?;
        if prepared
            .columns()
            .iter()
            .map(|column| column.name())
            .ne(query.columns.iter().map(String::as_str))
        {
            return Err(AppError::message(
                "The original query now returns different columns. Execute it again before exporting.",
            ));
        }
        let original = original.trim().trim_end_matches(';');
        let names = (0..query.columns.len())
            .map(|index| grid::quote(&format!("__taube_{index}")))
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "SELECT {} FROM ({original}\n) AS taube_source({names})",
            grid::text_projection(query.columns.len())
        )
    } else {
        query.sql.clone()
    };
    let sql = if output.format == ExportFormat::Geojson {
        crate::extensions::postgis::geojson_query(
            client,
            sql,
            query.columns.len(),
            output.geometry_column,
        )
        .await?
    } else {
        sql
    };
    let parameters = query
        .parameters
        .iter()
        .map(|value| value as &(dyn ToSql + Sync))
        .collect::<Vec<_>>();
    client
        .execute(
            &format!("DECLARE taube_result_export NO SCROLL CURSOR FOR {sql}"),
            &parameters,
        )
        .await?;
    loop {
        cancellation.check()?;
        let stream = client
            .query_raw(
                "FETCH FORWARD 128 FROM taube_result_export",
                std::iter::empty::<&(dyn ToSql + Sync)>(),
            )
            .await?;
        pin_mut!(stream);
        let mut received = 0;
        while let Some(row) = stream.try_next().await? {
            let values = (0..query.columns.len())
                .map(|index| {
                    row.get::<_, Option<String>>(index)
                        .map(Value::String)
                        .unwrap_or(Value::Null)
                })
                .collect::<Vec<_>>();
            output.row(&values, cancellation, progress).await?;
            received += 1;
        }
        if received < 128 {
            break;
        }
    }
    client.batch_execute("CLOSE taube_result_export").await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_distinguishes_empty_strings_and_nulls_and_quotes_line_breaks() {
        assert_eq!(
            csv_record([None, Some(""), Some("a,b"), Some("say \"hi\"\n")].into_iter()),
            ",\"\",\"a,b\",\"say \"\"hi\"\"\n\"\r\n"
        );
    }

    #[test]
    fn complete_export_never_registers_mutations_or_scripts() {
        for sql in [
            "UPDATE t SET n=1 RETURNING *",
            "WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x",
            "SELECT * INTO copy FROM t",
            "SELECT 1; DELETE FROM t",
            "SELECT * FROM t FOR UPDATE",
            "SELECT * FROM t FOR SHARE",
            "SELECT * FROM t FOR NO KEY UPDATE",
            "SELECT * FROM t FOR KEY SHARE",
        ] {
            assert!(read_query(sql).is_none(), "{sql}");
        }
        for sql in [
            "WITH x AS (SELECT 1) SELECT * FROM x",
            "SELECT a.id, b.name FROM a JOIN b USING(id)",
            "SELECT SUBSTRING(a FROM 1 FOR 3) FROM t",
            "SELECT '; DELETE'",
            "VALUES(1)",
        ] {
            assert!(read_query(sql).is_some(), "{sql}");
        }
    }

    #[tokio::test]
    async fn geojson_export_reports_extension_and_rejects_out_of_range_geometry_column() {
        let request = ResultExportRequest {
            export_id: "export-1".into(),
            format: ExportFormat::Geojson,
            scope: ExportScope::All,
            token: Some("tok".into()),
            columns: None,
            rows: None,
            geometry_column: Some(3),
            table_name: None,
        };
        assert_eq!(request.extension(), "geojson");
        let temp = tempfile::tempdir().unwrap();
        let err = ExportFile::create(&temp.path().join("out.geojson"), &request, &["id".into()])
            .await
            .err()
            .unwrap();
        assert!(err.message.contains("geometry column"));
    }

    #[tokio::test]
    async fn ndjson_sql_markdown_and_xlsx_exports_stream_and_persist() {
        let temp = tempfile::tempdir().unwrap();
        let columns = vec!["id".into(), "label".into(), "id".into()];
        let rows = vec![
            vec![
                Value::String("1".into()),
                Value::String("O'Hare\nLine".into()),
                Value::Null,
            ],
            vec![
                Value::String("2".into()),
                Value::String("a|b".into()),
                Value::Bool(true),
            ],
        ];
        let cancel = ExportCancellation::new("export-2".into());
        for (format, ext) in [
            (ExportFormat::Ndjson, "ndjson"),
            (ExportFormat::Sql, "sql"),
            (ExportFormat::Markdown, "md"),
            (ExportFormat::Xlsx, "xlsx"),
        ] {
            let request = ResultExportRequest {
                export_id: "export-2".into(),
                format,
                scope: ExportScope::Selected,
                token: None,
                columns: Some(columns.clone()),
                rows: Some(rows.clone()),
                geometry_column: None,
                table_name: Some("public.items".into()),
            };
            assert_eq!(request.extension(), ext);
            request.validate().unwrap();
            let path = temp.path().join(format!("out.{ext}"));
            let mut file = ExportFile::create(&path, &request, &columns).await.unwrap();
            for row in &rows {
                file.row(row, &cancel, &|_| {}).await.unwrap();
            }
            let summary = file.finish(&cancel, &|_| {}).await.unwrap();
            assert_eq!(summary.rows, 2);
            assert!(summary.bytes > 0);
        }
        let ndjson = std::fs::read_to_string(temp.path().join("out.ndjson")).unwrap();
        assert_eq!(ndjson.lines().count(), 2);
        assert!(ndjson.contains("\"id_2\":null"));
        let sql = std::fs::read_to_string(temp.path().join("out.sql")).unwrap();
        assert!(sql.contains(r#"INSERT INTO "public"."items""#));
        assert!(sql.contains("E'O''Hare\\nLine'"));
        let md = std::fs::read_to_string(temp.path().join("out.md")).unwrap();
        assert!(md.contains("a\\|b"));
        assert!(md.contains("*NULL*"));
        let archive =
            zip::ZipArchive::new(std::fs::File::open(temp.path().join("out.xlsx")).unwrap())
                .unwrap();
        assert!(archive.len() >= 6);
        assert_eq!(sql_literal(&serde_json::json!(42)), "42");
        assert_eq!(sql_literal(&serde_json::json!([1, 2])), "'[1,2]'");
        assert_eq!(sql_literal(&serde_json::json!(false)), "FALSE");
        assert_eq!(format_sql_table_name(None), "\"exported_rows\"");
        assert_eq!(
            format_sql_table_name(Some("plain_table")),
            "\"plain_table\""
        );
        let bad_table = ResultExportRequest {
            export_id: "export-3".into(),
            format: ExportFormat::Sql,
            scope: ExportScope::Selected,
            token: None,
            columns: Some(vec!["id".into()]),
            rows: Some(vec![]),
            geometry_column: None,
            table_name: Some("x".repeat(600)),
        };
        assert!(bad_table.validate().is_err());
    }
}
