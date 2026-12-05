use super::{ChatRequest, InlineRequest, MessageRole, cursor_token, qualified_identifier_cursor};
use crate::database::{ForeignKeyInfo, TableInfo};

fn check_text(value: &str, max: usize) -> bool {
    value.len() <= max && !value.contains('\0')
}

pub(crate) fn schema_json(
    tables: &[TableInfo],
    foreign_keys: &[ForeignKeyInfo],
    search_path: &[String],
    connection_id: &Option<String>,
) -> Result<serde_json::Value, String> {
    let name_valid = |name: &str| !name.is_empty() && check_text(name, 1024);
    if tables.iter().any(|table| {
        !name_valid(&table.schema)
            || !name_valid(&table.name)
            || !check_text(&table.kind, 64)
            || table
                .comment
                .as_ref()
                .is_some_and(|value| !check_text(value, 5000))
            || table.unique_keys.len() > 16
            || table.unique_keys.iter().any(|key| {
                key.is_empty()
                    || key.len() > 64
                    || key.iter().any(|name| {
                        !name_valid(name)
                            || !table.columns.iter().any(|column| column.name == *name)
                    })
            })
            || table.columns.iter().any(|column| {
                !name_valid(&column.name)
                    || !check_text(&column.data_type, 4096)
                    || column
                        .comment
                        .as_ref()
                        .is_some_and(|value| !check_text(value, 5000))
                    || column.enum_values.len() > 64
                    || column
                        .enum_values
                        .iter()
                        .any(|value| !check_text(value, 256))
            })
    }) || foreign_keys.iter().any(|key| {
        !name_valid(&key.schema)
            || !name_valid(&key.table)
            || !name_valid(&key.referenced_schema)
            || !name_valid(&key.referenced_table)
            || key.columns.len() > 64
            || key.referenced_columns.len() > 64
            || key
                .columns
                .iter()
                .chain(&key.referenced_columns)
                .any(|name| !name_valid(name))
    }) {
        return Err("The AI schema context contains invalid identifiers.".into());
    }
    if tables.len() > 24
        || foreign_keys.len() > 64
        || tables
            .iter()
            .map(|table| table.columns.len())
            .sum::<usize>()
            > 400
        || search_path.len() > 128
        || search_path.iter().any(|name| !check_text(name, 1024))
        || connection_id
            .as_ref()
            .is_some_and(|id| id.is_empty() || id.len() > 64)
    {
        return Err("Reduce AI context to at most 24 tables and 400 columns.".into());
    }
    let compact_tables: Vec<_> = tables
        .iter()
        .map(|table| {
            serde_json::json!([
                table.schema,
                table.name,
                table
                    .columns
                    .iter()
                    .map(|column| serde_json::json!([
                        column.name,
                        column.data_type,
                        column.nullable,
                        column.primary_key
                    ]))
                    .collect::<Vec<_>>()
            ])
        })
        .collect();
    let references: Vec<_> = foreign_keys
        .iter()
        .map(|key| {
            serde_json::json!([
                key.schema,
                key.table,
                key.columns,
                key.referenced_schema,
                key.referenced_table,
                key.referenced_columns
            ])
        })
        .collect();
    let annotations: Vec<_> = tables.iter().filter_map(|table| {
        let columns: Vec<_> = table.columns.iter().filter(|column| column.comment.is_some() || !column.enum_values.is_empty()).map(|column| serde_json::json!({"column":column.name,"description":column.comment,"enumValues":column.enum_values,"enumValuesTruncated":column.enum_values_truncated})).collect();
        (table.comment.is_some() || !columns.is_empty()).then(|| serde_json::json!({"schema":table.schema,"table":table.name,"description":table.comment,"columns":columns}))
    }).collect();
    let mut schema = serde_json::json!({"tableFormat":["schema","table",["column","type","nullable","primaryKey"]],"tables":compact_tables,"foreignKeyFormat":["schema","table","columns","referencedSchema","referencedTable","referencedColumns"],"foreignKeys":references,"searchPath":search_path});
    if !annotations.is_empty() {
        schema["annotations"] = serde_json::json!(annotations);
    }
    let unique_keys: Vec<_> = tables
        .iter()
        .filter(|table| !table.unique_keys.is_empty() || table.unique_keys_truncated)
        .map(|table| serde_json::json!({"schema":table.schema,"table":table.name,"keys":table.unique_keys,"truncated":table.unique_keys_truncated}))
        .collect();
    if !unique_keys.is_empty() {
        schema["uniqueKeys"] = serde_json::json!(unique_keys);
    }
    if !check_text(&schema.to_string(), 32000) {
        return Err("The selected schema is too large for AI context. Select fewer tables.".into());
    }
    Ok(schema)
}

pub(super) fn inline_prompt(request: &InlineRequest) -> Result<String, String> {
    if request.prefix.trim().is_empty()
        || !check_text(&request.prefix, 12000)
        || !check_text(&request.suffix, 6000)
    {
        return Err("The SQL completion context is empty or too large.".into());
    }
    let schema = schema_json(
        &request.tables,
        &request.foreign_keys,
        &request.search_path,
        &request.connection_id,
    )?;
    let cursor = if qualified_identifier_cursor(&request.prefix) {
        "The cursor is inside a qualified SQL identifier. Return only the missing identifier text. Resolve its alias from the SQL, including CTEs and subqueries. Follow the nearby query intent when choosing its column."
    } else if cursor_token(request.prefix.trim_end()).eq_ignore_ascii_case("ON") {
        "The cursor follows JOIN ON. Return a complete boolean join predicate using both sides of a declared foreign key, including the equality operator."
    } else {
        "Complete the expression at the cursor so it joins correctly to the existing suffix. Preserve the query's described intent and exact values."
    };
    let prompt = format!(
        "PostgreSQL schema (JSON data):\n{schema}\n\nSQL before cursor, preserved exactly:\n<sql-prefix>\n{}\n</sql-prefix>\n\nSQL after cursor, preserved exactly:\n<sql-suffix>\n{}\n</sql-suffix>\n\nReturn only the missing SQL text at the cursor. Follow the described query intent and do not repeat existing SQL. Do not insert a statement terminator when SQL remains after the cursor; preserve the existing statement boundary.\n{cursor}",
        request.prefix, request.suffix
    );
    if prompt.len() > 40000 {
        return Err("The SQL completion context is too large.".into());
    }
    Ok(prompt)
}

pub(crate) fn chat_prompt(request: &ChatRequest) -> Result<String, String> {
    if request.messages.is_empty()
        || request.messages.len() > 20
        || !matches!(
            request.messages.last().map(|message| &message.role),
            Some(MessageRole::User)
        )
        || request.messages.iter().any(|message| {
            message.content.trim().is_empty() || !check_text(&message.content, 16000)
        })
        || request
            .messages
            .iter()
            .map(|message| message.content.len())
            .sum::<usize>()
            > 24000
        || !check_text(&request.current_sql, 12000)
        || request
            .error_context
            .as_ref()
            .is_some_and(|value| !check_text(value, 2000))
        || request
            .plan_context
            .as_ref()
            .is_some_and(|value| !check_text(value, 8000))
    {
        return Err("Shorten the AI conversation, SQL or plan context before sending.".into());
    }
    if request.previous_relations.len() > 8
        || request.previous_relations.iter().any(|relation| {
            [&relation.schema, &relation.name]
                .iter()
                .any(|name| name.is_empty() || !check_text(name, 1024))
        })
    {
        return Err("The previous chat table references are invalid.".into());
    }
    if request.pinned_relations.len() > 120
        || request.pinned_relations.iter().any(|relation| {
            [&relation.schema, &relation.name]
                .iter()
                .any(|name| name.is_empty() || !check_text(name, 1024))
        })
    {
        return Err("The selected table references are invalid or exceed 120 tables.".into());
    }
    let schema = schema_json(
        &request.tables,
        &request.foreign_keys,
        &request.search_path,
        &request.connection_id,
    )?;
    let prompt = serde_json::json!({"conversation":request.messages,"schema":schema,"sql":request.current_sql,"selectedSql":request.selected_sql,"databaseDiagnostic":request.error_context,"queryPlan":request.plan_context}).to_string();
    if prompt.len() > 48000 {
        return Err(
            "The combined AI context is too large. Start a new chat or select fewer tables.".into(),
        );
    }
    Ok(prompt)
}
