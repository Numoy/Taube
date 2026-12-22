use super::{AppError, ConnectionConfig, DatabaseService};
use futures_util::SinkExt;
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufRead, BufReader, Cursor, Read};
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::time::Instant;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BulkImportFormat {
    Csv,
    Tsv,
    Ndjson,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkImportFilePreview {
    pub path: String,
    pub name: String,
    pub bytes: u64,
    pub suggested_format: BulkImportFormat,
    pub headers: Vec<String>,
    pub sample_lines: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkImportOptions {
    pub path: String,
    pub schema: String,
    pub table: String,
    pub format: BulkImportFormat,
    #[serde(default = "default_delimiter")]
    pub delimiter: String,
    #[serde(default)]
    pub has_header: bool,
    #[serde(default)]
    pub null_string: String,
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default)]
    pub dry_run: bool,
}

fn default_delimiter() -> String {
    ",".into()
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkImportResult {
    pub rows: u64,
    pub bytes: u64,
    pub duration_ms: f64,
    pub rolled_back: bool,
}

fn suggest_format(path: &Path) -> BulkImportFormat {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("tsv") => BulkImportFormat::Tsv,
        Some("ndjson" | "jsonl") => BulkImportFormat::Ndjson,
        _ => BulkImportFormat::Csv,
    }
}

fn split_delimited_headers(line: &str, delimiter: char) -> Vec<String> {
    let mut headers = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    current.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                current.push(ch);
            }
        } else if ch == '"' && current.is_empty() {
            in_quotes = true;
        } else if ch == delimiter {
            headers.push(current.trim().to_owned());
            current.clear();
        } else {
            current.push(ch);
        }
    }
    headers.push(current.trim().to_owned());
    headers
        .into_iter()
        .filter(|name| !name.is_empty() && name.len() <= 128)
        .collect()
}

pub fn inspect_import_file(path: PathBuf) -> Result<BulkImportFilePreview, AppError> {
    let metadata = std::fs::metadata(&path)
        .map_err(|error| AppError::message(format!("Cannot inspect the import file: {error}")))?;
    if !metadata.is_file() {
        return Err(AppError::message(
            "Choose a regular CSV, TSV, or NDJSON file.",
        ));
    }
    let file = File::open(&path)
        .map_err(|error| AppError::message(format!("Cannot open the import file: {error}")))?;
    let mut reader = BufReader::new(file.take(64 * 1024));
    let mut sample_lines = Vec::new();
    for _ in 0..5 {
        let mut line = String::new();
        let read = reader
            .read_line(&mut line)
            .map_err(|error| AppError::message(format!("Cannot read the import file: {error}")))?;
        if read == 0 {
            break;
        }
        let cleaned = line.trim_end_matches(&['\r', '\n'][..]).to_owned();
        if sample_lines.is_empty() && cleaned.starts_with('\u{feff}') {
            sample_lines.push(cleaned.trim_start_matches('\u{feff}').to_owned());
        } else {
            sample_lines.push(cleaned);
        }
    }
    let suggested_format = suggest_format(&path);
    let headers = match (suggested_format, sample_lines.first()) {
        (BulkImportFormat::Ndjson, Some(first)) => serde_json::from_str::<serde_json::Value>(first)
            .ok()
            .and_then(|value| value.as_object().cloned())
            .map(|object| object.keys().cloned().collect())
            .unwrap_or_default(),
        (BulkImportFormat::Tsv, Some(first)) => split_delimited_headers(first, '\t'),
        (BulkImportFormat::Csv, Some(first)) => split_delimited_headers(first, ','),
        (_, None) => Vec::new(),
    };
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("import")
        .to_owned();
    Ok(BulkImportFilePreview {
        path: path.to_string_lossy().into_owned(),
        name,
        bytes: metadata.len(),
        suggested_format,
        headers,
        sample_lines,
    })
}

fn sql_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn validate_identifier(label: &str, value: &str) -> Result<String, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || trimmed.contains('\0') {
        return Err(AppError::message(format!("Enter a valid {label}.")));
    }
    Ok(trimmed.to_owned())
}

fn csv_encode_cell(value: Option<&serde_json::Value>) -> String {
    let Some(value) = value else {
        return String::new();
    };
    if value.is_null() {
        return String::new();
    }
    let text = match value {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Bool(b) => b.to_string(),
        serde_json::Value::Number(n) => n.to_string(),
        other => other.to_string(),
    };
    format!("\"{}\"", text.replace('"', "\"\""))
}

fn build_copy_sql(
    schema: &str,
    table: &str,
    columns: &[String],
    format: BulkImportFormat,
    delimiter: char,
    has_header: bool,
    null_string: &str,
) -> String {
    let relation = format!(
        "{}.{}",
        crate::grid::quote(schema),
        crate::grid::quote(table)
    );
    let col_clause = if columns.is_empty() {
        String::new()
    } else {
        format!(
            " ({})",
            columns
                .iter()
                .map(|col| crate::grid::quote(col))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    match format {
        BulkImportFormat::Ndjson => {
            format!(
                "COPY {relation}{col_clause} FROM STDIN WITH (FORMAT csv, HEADER false, NULL '')"
            )
        }
        BulkImportFormat::Csv | BulkImportFormat::Tsv => {
            let delim = if format == BulkImportFormat::Tsv {
                "E'\\t'".to_owned()
            } else {
                sql_literal(&delimiter.to_string())
            };
            format!(
                "COPY {relation}{col_clause} FROM STDIN WITH (FORMAT csv, HEADER {}, DELIMITER {delim}, NULL {})",
                if has_header { "true" } else { "false" },
                sql_literal(null_string)
            )
        }
    }
}

impl DatabaseService {
    pub async fn bulk_import(
        config: ConnectionConfig,
        options: BulkImportOptions,
    ) -> Result<BulkImportResult, AppError> {
        if config.read_only {
            return Err(AppError::message(
                "This data source is read only. Switch to a writable data source to bulk import rows.",
            ));
        }
        let schema = validate_identifier("target schema", &options.schema)?;
        let table = validate_identifier("target table", &options.table)?;
        let mut columns = Vec::with_capacity(options.columns.len());
        for column in &options.columns {
            columns.push(validate_identifier("column name", column)?);
        }
        let delimiter = if options.format == BulkImportFormat::Tsv {
            '\t'
        } else {
            let mut chars = options.delimiter.chars();
            let first = chars.next().unwrap_or(',');
            if chars.next().is_some() || matches!(first, '"' | '\r' | '\n' | '\0') {
                return Err(AppError::message(
                    "CSV delimiter must be a single character other than quote or newline.",
                ));
            }
            first
        };
        if options.null_string.contains('\0')
            || options.null_string.contains('\r')
            || options.null_string.contains('\n')
        {
            return Err(AppError::message(
                "The NULL marker cannot contain newlines or null characters.",
            ));
        }
        let path = PathBuf::from(&options.path);
        let metadata = std::fs::metadata(&path).map_err(|error| {
            AppError::message(format!("Cannot inspect the import file: {error}"))
        })?;
        if !metadata.is_file() {
            return Err(AppError::message(
                "Choose a regular CSV, TSV, or NDJSON file.",
            ));
        }

        if options.format == BulkImportFormat::Ndjson && columns.is_empty() {
            let preview = inspect_import_file(path.clone())?;
            if preview.headers.is_empty() {
                return Err(AppError::message(
                    "NDJSON files must contain JSON objects or specify target columns.",
                ));
            }
            columns = preview.headers;
        }

        let started = Instant::now();
        let (_, connection) = Self::connect_one_shot(config, "Bulk Import").await?;
        let client = &connection.query.client;
        client.batch_execute("BEGIN").await?;

        let copy_sql = build_copy_sql(
            &schema,
            &table,
            &columns,
            options.format,
            delimiter,
            options.has_header,
            &options.null_string,
        );
        let stream_result =
            stream_file_to_copy(client, &copy_sql, &path, options.format, &columns).await;
        match stream_result {
            Ok((rows, bytes)) => {
                if options.dry_run {
                    client.batch_execute("ROLLBACK").await?;
                } else {
                    client.batch_execute("COMMIT").await?;
                }
                Ok(BulkImportResult {
                    rows,
                    bytes,
                    duration_ms: started.elapsed().as_secs_f64() * 1000.0,
                    rolled_back: options.dry_run,
                })
            }
            Err(error) => {
                let _ = client.batch_execute("ROLLBACK").await;
                Err(error)
            }
        }
    }
}

async fn stream_file_to_copy(
    client: &tokio_postgres::Client,
    copy_sql: &str,
    path: &Path,
    format: BulkImportFormat,
    columns: &[String],
) -> Result<(u64, u64), AppError> {
    let sink = client.copy_in(copy_sql).await?;
    let mut writer = pin!(sink);
    let mut total_bytes: u64 = 0;

    if format == BulkImportFormat::Ndjson {
        let file = File::open(path)
            .map_err(|error| AppError::message(format!("Cannot open the import file: {error}")))?;
        let mut reader = BufReader::new(file);
        let mut line = String::new();
        let mut batch = String::with_capacity(64 * 1024);
        let mut line_no: usize = 0;
        loop {
            line.clear();
            let read = reader.read_line(&mut line).map_err(|error| {
                AppError::message(format!("Cannot read the import file: {error}"))
            })?;
            if read == 0 {
                break;
            }
            line_no += 1;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let parsed: serde_json::Value = serde_json::from_str(trimmed).map_err(|error| {
                AppError::message(format!("Invalid JSON on line {line_no}: {error}"))
            })?;
            let Some(object) = parsed.as_object() else {
                return Err(AppError::message(format!(
                    "Line {line_no} must be a JSON object."
                )));
            };
            for (index, column) in columns.iter().enumerate() {
                if index > 0 {
                    batch.push(',');
                }
                batch.push_str(&csv_encode_cell(object.get(column)));
            }
            batch.push('\n');
            if batch.len() >= 64 * 1024 {
                total_bytes += batch.len() as u64;
                let chunk = std::mem::take(&mut batch).into_bytes();
                writer.as_mut().send(Cursor::new(chunk)).await?;
            }
        }
        if !batch.is_empty() {
            total_bytes += batch.len() as u64;
            writer
                .as_mut()
                .send(Cursor::new(batch.into_bytes()))
                .await?;
        }
    } else {
        let mut file = File::open(path)
            .map_err(|error| AppError::message(format!("Cannot open the import file: {error}")))?;
        let mut buffer = vec![0u8; 64 * 1024];
        let mut first_chunk = true;
        loop {
            let read = file.read(&mut buffer).map_err(|error| {
                AppError::message(format!("Cannot read the import file: {error}"))
            })?;
            if read == 0 {
                break;
            }
            let slice = if first_chunk && buffer[..read].starts_with(&[0xEF, 0xBB, 0xBF]) {
                &buffer[3..read]
            } else {
                &buffer[..read]
            };
            first_chunk = false;
            if !slice.is_empty() {
                total_bytes += slice.len() as u64;
                writer.as_mut().send(Cursor::new(slice.to_vec())).await?;
            }
        }
    }

    let rows = writer.as_mut().finish().await?;
    Ok((rows, total_bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_headers_encodes_cells_and_validates_import_files() {
        assert_eq!(
            split_delimited_headers("\"a,1\",\"b\"\"2\",c,", ','),
            vec!["a,1", "b\"2", "c"]
        );
        assert_eq!(csv_encode_cell(None), "");
        assert_eq!(csv_encode_cell(Some(&serde_json::Value::Null)), "");
        assert_eq!(csv_encode_cell(Some(&serde_json::json!(true))), "\"true\"");
        assert_eq!(csv_encode_cell(Some(&serde_json::json!(42))), "\"42\"");
        assert_eq!(
            csv_encode_cell(Some(&serde_json::json!({"k": 1}))),
            "\"{\"\"k\"\":1}\""
        );
        assert_eq!(default_delimiter(), ",");

        let dir = tempfile::tempdir().unwrap();
        assert!(inspect_import_file(dir.path().to_path_buf()).is_err());
        assert!(inspect_import_file(dir.path().join("missing.csv")).is_err());

        let empty = dir.path().join("empty.csv");
        std::fs::write(&empty, "").unwrap();
        let preview = inspect_import_file(empty).unwrap();
        assert!(preview.headers.is_empty());

        let ndjson = dir.path().join("items.jsonl");
        std::fs::write(&ndjson, "{\"id\":1,\"name\":\"x\"}\n").unwrap();
        let preview = inspect_import_file(ndjson).unwrap();
        assert_eq!(preview.suggested_format, BulkImportFormat::Ndjson);
        assert_eq!(preview.headers.len(), 2);

        let sql = build_copy_sql(
            "public",
            "items",
            &[],
            BulkImportFormat::Csv,
            ',',
            false,
            "",
        );
        assert!(sql.contains("COPY \"public\".\"items\" FROM STDIN"));
    }
}
