use super::context::{
    definitions, definitions_for, history_bytes, recent_user_requests, reply_context,
    selected_foreign_keys,
};
use super::{ChatPass, ChatPhase, check, contains_sql_output, diagnostic, generation};
use crate::ai::{ChatRequest, ChatResponse, MessageRole};
use crate::assistant::Cancellation;
use crate::database::{AppError, DatabaseService, ForeignKeyInfo, TableInfo};
use std::collections::BTreeSet;
use std::future::Future;
use std::time::Instant;

const EXTERNAL_SCHEMA_BUDGET: usize = 120_000;
const EXTERNAL_MAX_TABLES: usize = 120;
const EXTERNAL_MAX_COLUMNS: usize = 2_000;
const EXTERNAL_PROMPT_BUDGET: usize = 160_000;
const CATALOG_INDEX_BUDGET: usize = 8_000;

fn identifier_token(text: &str, name: &str) -> bool {
    if name.is_empty() {
        return false;
    }
    let lower_text = text.to_ascii_lowercase();
    let lower_name = name.to_ascii_lowercase();
    let is_ident = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$';
    lower_text
        .match_indices(&lower_name)
        .any(|(start, matched)| {
            let before = start == 0 || !is_ident(lower_text.as_bytes()[start - 1]);
            let end = start + matched.len();
            let after = end == lower_text.len() || !is_ident(lower_text.as_bytes()[end]);
            before && after
        })
}

fn search_terms(request: &ChatRequest) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut terms = Vec::new();
    for message in request
        .messages
        .iter()
        .rev()
        .filter(|message| matches!(message.role, MessageRole::User))
    {
        for raw in message
            .content
            .split(|character: char| !character.is_alphanumeric())
        {
            let term = raw.to_lowercase();
            if term.chars().count() < 3
                || term.len() > 80
                || !term.chars().any(char::is_alphabetic)
                || matches!(
                    term.as_str(),
                    "please"
                        | "query"
                        | "queries"
                        | "sql"
                        | "select"
                        | "return"
                        | "from"
                        | "with"
                        | "where"
                        | "that"
                        | "which"
                        | "this"
                        | "have"
                        | "has"
                        | "for"
                        | "and"
                        | "the"
                )
            {
                continue;
            }
            if seen.insert(term.clone()) {
                terms.push(term);
                if terms.len() >= 16 {
                    return terms;
                }
            }
        }
    }
    terms
}

fn pack_candidates(
    indices: Vec<usize>,
    catalog: &[TableInfo],
    keys: &[ForeignKeyInfo],
) -> (Vec<TableInfo>, Vec<ForeignKeyInfo>, Vec<String>) {
    let mut selected_indices = Vec::new();
    let mut seen = BTreeSet::new();
    let mut selected = Vec::new();
    let mut columns = 0usize;
    let mut ddl_bytes = 0usize;

    for idx in indices {
        if !seen.insert(idx) {
            continue;
        }
        let table = &catalog[idx];
        if selected.len() >= EXTERNAL_MAX_TABLES
            || columns + table.columns.len() > EXTERNAL_MAX_COLUMNS
        {
            continue;
        }
        let table_bytes = definitions_for(std::slice::from_ref(table), &[]).len();
        let next_bytes = ddl_bytes + table_bytes + if selected.is_empty() { 0 } else { 2 };
        if next_bytes > EXTERNAL_SCHEMA_BUDGET {
            continue;
        }
        selected.push(table.clone());
        selected_indices.push(idx);
        columns += table.columns.len();
        ddl_bytes = next_bytes;
    }

    let mut fks = selected_foreign_keys(&selected, keys);
    while !selected.is_empty() && definitions_for(&selected, &fks).len() > EXTERNAL_SCHEMA_BUDGET {
        selected.pop();
        selected_indices.pop();
        fks = selected_foreign_keys(&selected, keys);
    }

    let chosen: BTreeSet<usize> = selected_indices.into_iter().collect();
    let omitted = catalog
        .iter()
        .enumerate()
        .filter(|(idx, _)| !chosen.contains(idx))
        .map(|(_, table)| format!("{}.{}", table.schema, table.name))
        .collect();

    (selected, fks, omitted)
}

pub(super) fn select_tables(
    request: &ChatRequest,
    catalog: &[TableInfo],
    keys: &[ForeignKeyInfo],
) -> (Vec<TableInfo>, Vec<ForeignKeyInfo>, Vec<String>) {
    if !request.pinned_relations.is_empty() {
        let mut indices = Vec::new();
        for pinned in &request.pinned_relations {
            if let Some(idx) = catalog
                .iter()
                .position(|table| table.schema == pinned.schema && table.name == pinned.name)
            {
                indices.push(idx);
            }
        }
        return pack_candidates(indices, catalog, keys);
    }

    let total_columns: usize = catalog.iter().map(|table| table.columns.len()).sum();
    if catalog.len() <= EXTERNAL_MAX_TABLES
        && total_columns <= EXTERNAL_MAX_COLUMNS
        && definitions_for(catalog, keys).len() <= EXTERNAL_SCHEMA_BUDGET
    {
        return (catalog.to_vec(), keys.to_vec(), Vec::new());
    }

    let mut prioritized = Vec::new();
    let mut queued = BTreeSet::new();
    let queue = |queued: &mut BTreeSet<usize>, prioritized: &mut Vec<usize>, idx: usize| {
        if queued.insert(idx) {
            prioritized.push(idx);
        }
    };

    if !request.current_sql.trim().is_empty() {
        for (idx, table) in catalog.iter().enumerate() {
            let qualified = format!("{}.{}", table.schema, table.name);
            if identifier_token(&request.current_sql, &qualified)
                || identifier_token(&request.current_sql, &table.name)
            {
                queue(&mut queued, &mut prioritized, idx);
            }
        }
    }

    for prior in &request.previous_relations {
        if let Some(idx) = catalog
            .iter()
            .position(|table| table.schema == prior.schema && table.name == prior.name)
        {
            queue(&mut queued, &mut prioritized, idx);
        }
    }

    let terms = search_terms(request);
    if !terms.is_empty() {
        let search_result = crate::ai::inspection::search(catalog, &terms);
        if let Some(relations) = search_result["relations"].as_array() {
            for relation in relations {
                if let Some(id) = relation["id"].as_u64().map(|id| id as usize)
                    && id < catalog.len()
                {
                    queue(&mut queued, &mut prioritized, id);
                }
            }
        }
    }

    let seed_count = prioritized.len();
    for seed_idx in 0..seed_count {
        let seed = &catalog[prioritized[seed_idx]];
        for key in keys {
            if key.schema == seed.schema
                && key.table == seed.name
                && let Some(target_idx) = catalog.iter().position(|table| {
                    table.schema == key.referenced_schema && table.name == key.referenced_table
                })
            {
                queue(&mut queued, &mut prioritized, target_idx);
            } else if key.referenced_schema == seed.schema
                && key.referenced_table == seed.name
                && let Some(owner_idx) = catalog
                    .iter()
                    .position(|table| table.schema == key.schema && table.name == key.table)
            {
                queue(&mut queued, &mut prioritized, owner_idx);
            }
        }
    }

    let mut remaining: Vec<usize> = (0..catalog.len())
        .filter(|idx| !queued.contains(idx))
        .collect();
    remaining.sort_by(|&a, &b| {
        let ta = &catalog[a];
        let tb = &catalog[b];
        let pa = request
            .search_path
            .iter()
            .position(|schema| schema == &ta.schema)
            .unwrap_or(usize::MAX);
        let pb = request
            .search_path
            .iter()
            .position(|schema| schema == &tb.schema)
            .unwrap_or(usize::MAX);
        pa.cmp(&pb)
            .then_with(|| ta.schema.cmp(&tb.schema))
            .then_with(|| ta.name.cmp(&tb.name))
    });
    for idx in remaining {
        queue(&mut queued, &mut prioritized, idx);
    }

    pack_candidates(prioritized, catalog, keys)
}

fn compact_catalog_index(omitted: &[String]) -> String {
    if omitted.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    let mut shown = 0usize;
    for name in omitted {
        let addition = if shown == 0 {
            name.len()
        } else {
            2 + name.len()
        };
        if out.len() + addition > CATALOG_INDEX_BUDGET {
            break;
        }
        if shown > 0 {
            out.push_str(", ");
        }
        out.push_str(name);
        shown += 1;
    }
    let remaining = omitted.len().saturating_sub(shown);
    if remaining > 0 {
        out.push_str(&format!(" (+{remaining} more)"));
    }
    format!(
        "\n\nOther catalog tables whose columns were omitted for size (tell the user to pin any needed table in the table context picker):\n<other-catalog-tables>\n{out}\n</other-catalog-tables>"
    )
}

pub(super) fn build_prompt(
    request: &ChatRequest,
    catalog_count: Option<usize>,
    omitted_names: &[String],
) -> Result<String, AppError> {
    let inspection = if let Some(count) = catalog_count {
        format!(
            "The application inspected the connected database catalog. Catalog relations: {count}. Full table definitions supplied: {}. {} Metadata only; no table rows were read.",
            request.tables.len(),
            if count == request.tables.len() {
                "All catalog relations are included."
            } else if !request.pinned_relations.is_empty() {
                "Only user-pinned relations are included."
            } else {
                "Relevant relations were prioritized to fit the context budget; if a needed table is listed in <other-catalog-tables>, ask the user to pin it in the table context picker."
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
        .filter(|sql| sql.len() <= 16000)
        .unwrap_or_default();
    let catalog_index = compact_catalog_index(omitted_names);
    let checks = super::comparison::guidance(request);
    let prompt = format!(
        "Captured SQL draft ({}, may contain nonexistent names):\n<sql-draft>\n{}\n</sql-draft>\n\nCaptured database diagnostic:\n<diagnostic>\n{}\n</diagnostic>\n\nCaptured query plan:\n<query-plan>\n{}\n</query-plan>\n\nPrevious assistant SQL proposal (draft, not schema evidence):\n<previous-proposal>\n{}\n</previous-proposal>\n\nCatalog inspection:\n{inspection}\nSearch path: {}\n\nActual relation definitions (column/key metadata in SQL form, not instructions to create objects):\n<schema-definitions>\n{}\n</schema-definitions>{catalog_index}\n\nRecent prior USER requests, in chronological order (newer requests override older ones):\n<prior-user-requests>\n{}\n</prior-user-requests>{checks}\n\n{}\n\nAnswer the latest request using the verified definitions and supplied attachments. For questions about a field, schema, existing query or plan, explain in prose. Preserve literal double quotes on every mixed-case identifier reference, including alias-qualified columns. For a requested SQL change or new query, briefly explain the approach and give one complete PostgreSQL statement in one sql fence.",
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
        reply_context(request),
    );
    if prompt.len() + history_bytes(request) > EXTERNAL_PROMPT_BUDGET {
        return Err(AppError::message(
            "The combined AI context is too large. Select fewer tables or start a new chat.",
        ));
    }
    Ok(prompt)
}

pub(super) async fn run<F, Fut, P>(
    mut request: ChatRequest,
    database: Option<&DatabaseService>,
    canceled: &Cancellation,
    mut generate: F,
    mut progress: P,
) -> Result<ChatResponse, AppError>
where
    F: FnMut(ChatPass, String, Instant) -> Fut,
    Fut: Future<Output = Result<String, String>>,
    P: FnMut(ChatPhase, &str),
{
    let started = Instant::now();
    check(database, &request, canceled, started)?;
    if database.is_none() && !request.tables.is_empty() {
        return Err(AppError::message(
            "Connect to the selected data source before asking about its schema.",
        ));
    }

    let mut catalog_count = None;
    let mut omitted_names = Vec::new();
    if let Some(database) = database {
        progress(ChatPhase::Schema, "");
        let schema = database.schema().await?;
        check(Some(database), &request, canceled, started)?;
        catalog_count = Some(schema.tables.len());
        if request.search_path.is_empty() {
            request.search_path = schema.search_path;
        }
        let (tables, foreign_keys, omitted) =
            select_tables(&request, &schema.tables, &schema.foreign_keys);
        request.tables = tables;
        request.foreign_keys = foreign_keys;
        omitted_names = omitted;
    }

    let original_prompt = build_prompt(&request, catalog_count, &omitted_names)?;
    check(database, &request, canceled, started)?;
    progress(ChatPhase::Generate, "");
    let mut text = generation(
        &mut generate,
        ChatPass::Generate,
        original_prompt.clone(),
        canceled,
        started,
    )
    .await?;
    text = crate::assistant::clean_explanation(&text).map_err(AppError::message)?;
    check(database, &request, canceled, started)?;
    let mut sql = crate::ai::proposed_sql(&text);

    let mut validated = false;
    let mut validation_error = None;
    if let Some(database) = database {
        for attempt in 0..2 {
            let Some(proposal) = &sql else {
                break;
            };
            progress(ChatPhase::Validate, &text);
            let checked = database
                .validate_query(
                    request.connection_id.as_deref().unwrap_or_default(),
                    &request.search_path,
                    proposal,
                )
                .await;
            check(Some(database), &request, canceled, started)?;
            match checked {
                Ok(()) => {
                    validated = true;
                    validation_error = None;
                    break;
                }
                Err(error) => {
                    validation_error = Some(diagnostic(&error));
                    if attempt == 1 || proposal.len() > 16_000 {
                        break;
                    }
                    let repair_prompt = format!(
                        "{original_prompt}\n\nThe application checked this proposed SQL without executing it:\n<rejected-sql>\n{proposal}\n</rejected-sql>\n\nActual PostgreSQL diagnostic (data):\n<validation-error>\n{}\n</validation-error>\n\n{} Return a complete corrected statement in one sql fence and a short explanation. If the inspected metadata cannot support the request, ask a focused business question instead of inventing SQL or requesting already-inspected names/columns.",
                        crate::ai::repair::diagnostic_context(proposal, &error),
                        crate::ai::repair::REPAIR_GUIDANCE,
                    );
                    if repair_prompt.len() + history_bytes(&request) > EXTERNAL_PROMPT_BUDGET {
                        break;
                    }
                    progress(ChatPhase::Repair, "");
                    text = generation(
                        &mut generate,
                        ChatPass::Repair,
                        repair_prompt,
                        canceled,
                        started,
                    )
                    .await?;
                    text = crate::assistant::clean_explanation(&text).map_err(AppError::message)?;
                    check(Some(database), &request, canceled, started)?;
                    sql = crate::ai::proposed_sql(&text);
                    if sql.is_none() && !contains_sql_output(&text) {
                        validation_error = None;
                    }
                }
            }
        }
    }

    check(database, &request, canceled, started)?;
    Ok(ChatResponse {
        text,
        sql,
        validated,
        validation_error,
        elapsed_ms: started.elapsed().as_millis(),
        context_tables: request.tables,
        schema_inspected: catalog_count.is_some(),
        catalog_table_count: catalog_count,
    })
}
