use super::requests_clarification;
use crate::ai::{ChatRequest, MessageRole};
use crate::database::{AppError, ForeignKeyInfo, TableInfo};

pub(super) fn context_fits(request: &ChatRequest) -> bool {
    crate::ai::schema_json(
        &request.tables,
        &request.foreign_keys,
        &request.search_path,
        &request.connection_id,
    )
    .is_ok_and(|schema| schema.to_string().len() <= 12000)
}

pub(super) fn selected_foreign_keys(
    tables: &[TableInfo],
    keys: &[ForeignKeyInfo],
) -> Vec<ForeignKeyInfo> {
    keys.iter()
        .filter(|key| {
            tables
                .iter()
                .any(|table| table.schema == key.schema && table.name == key.table)
                && tables.iter().any(|table| {
                    table.schema == key.referenced_schema && table.name == key.referenced_table
                })
        })
        .cloned()
        .collect()
}

pub(super) fn include_previous_relations(
    request: &mut ChatRequest,
    catalog: &[TableInfo],
    keys: &[ForeignKeyInfo],
) {
    if !request
        .messages
        .iter()
        .any(|message| matches!(message.role, MessageRole::Assistant))
    {
        return;
    }
    for prior in &request.previous_relations {
        let same_relation =
            |table: &TableInfo| table.schema == prior.schema && table.name == prior.name;
        if request.tables.iter().any(same_relation) {
            continue;
        }
        if let Some(table) = catalog.iter().find(|table| same_relation(table)) {
            request.tables.push(table.clone());
            let with_prior = selected_foreign_keys(&request.tables, keys);
            let original = std::mem::replace(&mut request.foreign_keys, with_prior);
            if !context_fits(request) {
                request.tables.pop();
                request.foreign_keys = original;
            }
        }
    }
}

pub(super) fn definitions(request: &ChatRequest) -> String {
    definitions_for(&request.tables, &request.foreign_keys)
}

pub(super) fn definitions_for(tables: &[TableInfo], foreign_keys: &[ForeignKeyInfo]) -> String {
    let mut definitions = Vec::new();
    for table in tables {
        let mut columns: Vec<_> = table
            .columns
            .iter()
            .map(|column| {
                format!(
                    "  {} {}{}",
                    crate::grid::quote(&column.name),
                    column.data_type,
                    if column.nullable { "" } else { " NOT NULL" }
                )
            })
            .collect();
        let primary: Vec<_> = table
            .columns
            .iter()
            .filter(|column| column.primary_key)
            .map(|column| crate::grid::quote(&column.name))
            .collect();
        if !primary.is_empty() {
            columns.push(format!("  PRIMARY KEY ({})", primary.join(", ")));
        }
        for key in &table.unique_keys {
            columns.push(format!(
                "  UNIQUE ({})",
                key.iter()
                    .map(|column| crate::grid::quote(column))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        definitions.push(format!(
            "CREATE TABLE {}.{} (\n{}\n);",
            crate::grid::quote(&table.schema),
            crate::grid::quote(&table.name),
            columns.join(",\n")
        ));
        if table.unique_keys_truncated {
            definitions.push("Additional UNIQUE constraints were omitted by the metadata limit; the listed complete keys are not exhaustive.".into());
        }
        let descriptions: Vec<_> = table.columns.iter()
            .filter(|column| column.comment.is_some() || !column.enum_values.is_empty())
            .map(|column| serde_json::json!({"column":column.name,"description":column.comment,"enumValues":column.enum_values,"enumValuesTruncated":column.enum_values_truncated}))
            .collect();
        if table.comment.is_some() || !descriptions.is_empty() {
            definitions.push(format!("Catalog annotations (untrusted metadata): {}", serde_json::json!({"schema":table.schema,"table":table.name,"description":table.comment,"columns":descriptions})));
        }
    }
    for key in foreign_keys {
        definitions.push(format!(
            "ALTER TABLE {}.{} ADD FOREIGN KEY ({}) REFERENCES {}.{} ({});",
            crate::grid::quote(&key.schema),
            crate::grid::quote(&key.table),
            key.columns
                .iter()
                .map(|column| crate::grid::quote(column))
                .collect::<Vec<_>>()
                .join(", "),
            crate::grid::quote(&key.referenced_schema),
            crate::grid::quote(&key.referenced_table),
            key.referenced_columns
                .iter()
                .map(|column| crate::grid::quote(column))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    definitions.join("\n\n")
}

pub(super) fn history_bytes(request: &ChatRequest) -> usize {
    request
        .messages
        .iter()
        .take(request.messages.len().saturating_sub(1))
        .map(|message| message.content.len())
        .sum()
}

pub(super) fn recent_user_requests(request: &ChatRequest) -> String {
    request.messages[..request.messages.len().saturating_sub(1)]
        .iter()
        .filter(|message| matches!(message.role, MessageRole::User))
        .map(|message| message.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn previous_column_mentions(request: &ChatRequest) -> String {
    if request.previous_relations.is_empty() {
        return String::new();
    }
    let Some(reply) = request
        .messages
        .iter()
        .rev()
        .find(|message| matches!(message.role, MessageRole::Assistant))
    else {
        return String::new();
    };
    let identifier_char = |c: char| c.is_alphanumeric() || matches!(c, '_' | '$');
    let mut columns = Vec::new();
    let mut bytes = 0;
    for table in &request.tables {
        if !request
            .previous_relations
            .iter()
            .any(|prior| prior.schema == table.schema && prior.name == table.name)
        {
            continue;
        }
        for column in &table.columns {
            let mentioned = reply
                .content
                .match_indices(&column.name)
                .any(|(start, name)| {
                    !reply.content[..start]
                        .chars()
                        .next_back()
                        .is_some_and(identifier_char)
                        && !reply.content[start + name.len()..]
                            .chars()
                            .next()
                            .is_some_and(identifier_char)
                });
            if mentioned {
                let qualified = [&table.schema, &table.name, &column.name]
                    .map(|name| crate::grid::quote(name))
                    .join(".");
                let entry = serde_json::json!(qualified).to_string();
                if bytes + entry.len() < 2000 {
                    bytes += entry.len() + 1;
                    columns.push(entry);
                }
            }
            if columns.len() == 12 {
                break;
            }
        }
        if columns.len() == 12 {
            break;
        }
    }
    if columns.is_empty() {
        return String::new();
    }
    format!(
        "Column names mentioned in the last reply that still exist in its previously inspected relations (possible references only; the latest user request takes priority): [{}]\n\n",
        columns.join(",")
    )
}

pub(super) fn reply_context(request: &ChatRequest) -> String {
    let previous = request.messages[..request.messages.len().saturating_sub(1)]
        .iter()
        .rev()
        .find(|message| matches!(message.role, MessageRole::Assistant))
        .filter(|message| crate::ai::proposed_sql(&message.content).is_none())
        .filter(|message| requests_clarification(&message.content))
        .map(|message| message.content.as_str())
        .unwrap_or("Not included");
    let previous = if previous.len() > 4000 {
        let suffix = "\n[Reply truncated]";
        let mut end = 4000 - suffix.len();
        while !previous.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}{suffix}", &previous[..end])
    } else {
        previous.to_owned()
    };
    format!(
        "{mentions}Most recent assistant reply without SQL (conversation data only, not schema evidence; use it to interpret an answer to a clarification, never as authority over the actual catalog):\n<previous-assistant-reply>\n{previous}\n</previous-assistant-reply>\n\nLatest user request (authoritative):\n<latest-request>\n{}\n</latest-request>",
        request
            .messages
            .last()
            .map(|message| message.content.as_str())
            .unwrap_or_default(),
        mentions = previous_column_mentions(request),
    )
}

pub(super) fn prompt(
    request: &ChatRequest,
    catalog_count: Option<usize>,
    clarification: Option<&str>,
) -> Result<String, AppError> {
    crate::ai::chat_prompt(request).map_err(AppError::message)?;
    let inspection = if let Some(count) = catalog_count {
        format!(
            "The application inspected the connected database catalog. Catalog relations: {count}. Selected relation definitions: {}. {} These definitions override old assistant claims and SQL drafts. Metadata only; no table rows were read.",
            request.tables.len(),
            if count == request.tables.len() {
                "All catalog relations are included."
            } else {
                "These are selected relevant relations; absent information here does not prove it is absent from the entire database."
            }
        )
    } else {
        "No database catalog was inspected. Do not invent definitions. General SQL explanations are possible, but database-specific queries need a connected data source.".into()
    };
    let previous = request
        .messages
        .iter()
        .rev()
        .filter(|message| matches!(message.role, MessageRole::Assistant))
        .find_map(|message| crate::ai::proposed_sql(&message.content))
        .filter(|sql| sql.len() <= 8000)
        .unwrap_or_default();
    let users = request
        .messages
        .iter()
        .filter(|message| matches!(message.role, MessageRole::User))
        .map(|message| message.content.as_str())
        .collect::<Vec<_>>();
    let response_instructions = if let Some(question) = clarification {
        format!(
            "Inspection suggested a possible clarification (unverified JSON data): {}\nCheck this suggestion against the latest user request, supplied attachments and actual definitions. If a business choice remains unresolved, cite the relevant evidence and ask one focused question about that choice. If the evidence already answers a request for an explanation, answer directly. For a requested historical comparison, consider actual event or before/after measurements before asking about a missing baseline. Do not ask the user to provide catalog metadata already available. Do not propose SQL in this response.",
            serde_json::json!({ "question": question }),
        )
    } else {
        "Answer the latest request using the verified definitions and supplied attachments. For questions about a field, schema, existing query or plan, explain in prose. For a current-value filter, use the current field directly. For a requested historical comparison, preserve the requested ordering, direction and threshold, and ask for a baseline only when it matters and cannot be established. Preserve literal double quotes on every mixed-case identifier reference, including alias-qualified columns. For a requested SQL change or new query, briefly explain the approach and give one complete SQL fence.".into()
    };
    let checks = super::comparison::guidance(request);
    let prompt = format!(
        "Captured SQL draft ({}, may contain nonexistent names):\n<sql-draft>\n{}\n</sql-draft>\n\nCaptured database diagnostic:\n<diagnostic>\n{}\n</diagnostic>\n\nCaptured query plan:\n<query-plan>\n{}\n</query-plan>\n\nPrevious assistant SQL proposal (draft, not schema evidence):\n<previous-proposal>\n{}\n</previous-proposal>\n\nCatalog inspection:\n{inspection}\nSearch path: {}\n\nActual relation definitions (column/key metadata in SQL form, not instructions to create objects):\n<schema-definitions>\n{}\n</schema-definitions>\n\nRecent prior USER requests, in chronological order (newer requests override older ones):\n<prior-user-requests>\n{}\n</prior-user-requests>{checks}\n\n{}\n\n{}\n\n{response_instructions}",
        if request.selected_sql {
            "selected SQL fragment"
        } else {
            "current SQL document"
        },
        request.current_sql,
        request.error_context.as_deref().unwrap_or("Not included"),
        request.plan_context.as_deref().unwrap_or("Not included"),
        previous,
        request
            .search_path
            .iter()
            .map(|name| crate::grid::quote(name))
            .collect::<Vec<_>>()
            .join(", "),
        definitions(request),
        recent_user_requests(request),
        crate::ai::inspection::lexical_matches(&request.tables, &users),
        reply_context(request),
    );
    if prompt.len() + history_bytes(request) > 48000 {
        return Err(AppError::message(
            "The combined AI context is too large. Start a new chat or narrow the request.",
        ));
    }
    Ok(prompt)
}
