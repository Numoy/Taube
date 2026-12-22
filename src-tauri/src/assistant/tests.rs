use super::models::digest_hex;
use sha2::{Digest, Sha256};
use std::fs;
use std::time::Duration;

use super::*;

#[test]
fn assistant_actions_require_captured_sql_and_explicit_fix_diagnostics() {
    let legacy = serde_json::json!({"automatic":false, "prompt":"query", "tables":[], "foreignKeys":[], "currentSql":null, "connectionId":null, "searchPath":[]});
    let mut request: QueryRequest = serde_json::from_value(legacy.clone()).unwrap();
    assert_eq!(request.mode, AssistantMode::Generate);
    request.mode = AssistantMode::Explain;
    assert!(request_prompt(&request).is_err());
    request.current_sql =
        Some("SELECT customer_id, count(*) FROM public.orders GROUP BY customer_id;".into());
    assert!(
        request_prompt(&request)
            .unwrap()
            .contains("Explain the supplied SQL in prose")
    );
    request.mode = AssistantMode::Fix;
    assert!(request_prompt(&request).is_err());
    request.error_context =
        Some("SQLSTATE 42703\nColumn [quoted value omitted] does not exist".into());
    assert!(request_prompt(&request).unwrap().contains("SQLSTATE 42703"));
    request.mode = AssistantMode::Modify;
    assert!(!request_prompt(&request).unwrap().contains("SQLSTATE 42703"));
    request.error_context = Some("x".repeat(2001));
    assert!(request_prompt(&request).is_err());
    let mut unknown = legacy;
    unknown["mode"] = serde_json::json!("execute");
    assert!(serde_json::from_value::<QueryRequest>(unknown).is_err());
}

#[test]
fn explanations_are_bounded_prose_not_sql_previews() {
    assert_eq!(
        clean_explanation("  This query counts orders per customer.  ").unwrap(),
        "This query counts orders per customer."
    );
    assert!(clean_explanation("").is_err());
    assert!(clean_explanation("a\0b").is_err());
    assert!(clean_explanation(&"x".repeat(32001)).is_err());
}

#[test]
fn supported_models_have_fixed_https_revisions_checksums_and_owned_filenames() {
    for model in catalog() {
        let url = url::Url::parse(&model.url).unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("huggingface.co"));
        assert!(url.path().contains("/resolve/"));
        assert!(!url.path().contains("/main/"));
        assert_eq!(Path::new(&model.filename).components().count(), 1);
        assert!(model.sha256.len() == 64 && model.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
    }
    assert!(model("../../projects.json").is_err());
}

#[test]
fn cancellation_is_scoped_and_an_early_cancel_cannot_leak_into_the_next_request() {
    let assistant = Assistant::default();
    assistant.cancel("main", "request-first");
    assert!(assistant.start("main", "request-first").is_err());
    let job = assistant.start("main", "request-second").unwrap();
    assistant.cancel("foreign", "request-second");
    assert!(!job.cancellation.stopped());
    assert!(assistant.start("other", "request-third").is_err());
    assistant.cancel("main", "request-second");
    assert!(job.cancellation.stopped());
    drop(job);
    assert!(assistant.start("other", "request-third").is_ok());
}

#[test]
fn request_context_is_bounded_and_rejects_accidental_connection_or_result_fields() {
    let mut request = QueryRequest {
        mode: AssistantMode::Generate,
        error_context: None,
        automatic: false,
        prompt: "Build a query".into(),
        tables: vec![],
        foreign_keys: vec![],
        current_sql: None,
        connection_id: None,
        search_path: vec![],
    };
    assert!(request_prompt(&request).unwrap().contains("Not included"));
    request.prompt = "x".repeat(4001);
    assert!(request_prompt(&request).is_err());
    assert!(serde_json::from_value::<QueryRequest>(serde_json::json!({"automatic":false, "prompt":"query", "tables":[], "foreignKeys":[], "currentSql":null, "connectionId":null, "searchPath":[], "password":"secret"})).is_err());
}

#[test]
fn automatic_catalog_chunks_keep_every_column_and_known_relationship() {
    let mut request = QueryRequest {
        mode: AssistantMode::Generate,
        error_context: None,
        automatic: true,
        prompt: "Find buyers".into(),
        tables: vec![TableInfo {
            schema: "sales\"data".into(),
            name: "buyers".into(),
            kind: "table".into(),
            comment: None,
            unique_keys: vec![],
            unique_keys_truncated: false,
            columns: (0..220)
                .map(|id| crate::database::ColumnInfo {
                    name: format!("column_{id}_{}", "x".repeat(48)),
                    data_type: "text".into(),
                    nullable: true,
                    primary_key: false,
                    comment: None,
                    enum_values: vec![],
                    enum_values_truncated: false,
                })
                .collect(),
            ..Default::default()
        }],
        foreign_keys: vec![ForeignKeyInfo {
            schema: "sales\"data".into(),
            table: "buyers".into(),
            columns: vec!["owner".into()],
            referenced_schema: "sales\"data".into(),
            referenced_table: "buyers".into(),
            referenced_columns: vec!["id".into()],
        }],
        current_sql: None,
        connection_id: None,
        search_path: vec![],
    };
    let batches = catalog_batches(&request).unwrap();
    assert!(batches.len() > 1);
    let mut columns = vec![];
    for batch in batches {
        assert!(batch.len() <= 8000);
        for row in batch.lines() {
            let row: serde_json::Value = serde_json::from_str(row).unwrap();
            assert_eq!(row["schema"], "sales\"data");
            assert_eq!(row["references"], serde_json::json!([0]));
            columns.extend(
                row["columns"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|value| value.as_str().unwrap().to_string()),
            );
        }
    }
    assert_eq!(
        columns,
        request.tables[0]
            .columns
            .iter()
            .map(|column| column.name.clone())
            .collect::<Vec<_>>()
    );
    request.tables = (0..100)
        .map(|id| TableInfo {
            name: format!("large_{id}"),
            ..request.tables[0].clone()
        })
        .collect();
    assert!(catalog_batches(&request).unwrap_err().contains("too large"));
}

#[test]
fn automatic_generation_supplies_only_discovered_relations_and_their_shared_keys() {
    let tables = ["orders", "buyers", "audit"].map(|name| serde_json::json!({
            "schema": "sales", "name": name, "kind": "table",
            "columns": [{"name": "id", "dataType": "integer", "nullable": false, "primaryKey": true}]
        }));
    let keys = ["buyers", "audit"].map(|target| {
        serde_json::json!({
            "schema": "sales", "table": "orders", "columns": ["id"],
            "referencedSchema": "sales", "referencedTable": target, "referencedColumns": ["id"]
        })
    });
    let request: QueryRequest = serde_json::from_value(serde_json::json!({
        "prompt": "Show orders with their buyers.", "automatic": true,
        "searchPath": ["sales"], "tables": tables, "foreignKeys": keys
    }))
    .unwrap();
    let mut calls = 0;
    let (sql, tables) = infer_request(request.clone(), |instructions, prompt| {
        calls += 1;
        if calls == 1 {
            assert_eq!(instructions, DISCOVERY_INSTRUCTIONS);
            assert!(prompt.contains("audit"));
            return Ok("[1,0,1]".into());
        }
        assert_eq!(instructions, INSTRUCTIONS);
        let schema = prompt
            .split("PostgreSQL schema (JSON data):\n")
            .nth(1)
            .unwrap()
            .lines()
            .next()
            .unwrap();
        let schema: serde_json::Value = serde_json::from_str(schema).unwrap();
        assert_eq!(schema["tables"].as_array().unwrap().len(), 2);
        assert_eq!(schema["foreignKeys"].as_array().unwrap().len(), 1);
        assert_eq!(schema["foreignKeys"][0]["referencedTable"], "buyers");
        assert!(!prompt.contains("audit"));
        Ok("```sql\nSELECT id FROM sales.orders;\n```".into())
    })
    .unwrap();
    assert_eq!(calls, 2);
    assert_eq!(sql, "SELECT id FROM sales.orders;");
    assert_eq!(
        tables
            .iter()
            .map(|table| table.name.as_str())
            .collect::<Vec<_>>(),
        ["orders", "buyers"]
    );

    let error = infer_request(request, |instructions, _| {
        assert_eq!(instructions, DISCOVERY_INSTRUCTIONS);
        Ok("[3]".into())
    })
    .unwrap_err();
    assert!(error.contains("invalid table selection"));
}

#[test]
fn automatic_selection_rejects_invented_ids_and_invalid_model_responses() {
    assert_eq!(
        discovered_ids("```json\n[1,0]\n```", 2).unwrap(),
        vec![1, 0]
    );
    assert!(discovered_ids("[]", 2).unwrap().is_empty());
    for response in [
        "[2]",
        "[-1]",
        "[0.5]",
        "[\"buyers\"]",
        "The table is buyers",
        "```json\n[1]",
    ] {
        assert!(discovered_ids(response, 2).is_err(), "{response}");
    }
}

#[test]
fn output_preserves_sql_literals_and_rejects_empty_or_unfinished_fences() {
    assert_eq!(
        clean_sql("```sql\nSELECT 'ä😀';\n```").unwrap(),
        "SELECT 'ä😀';"
    );
    assert_eq!(clean_sql("  SELECT 1;  ").unwrap(), "SELECT 1;");
    for value in ["", "```sql\nSELECT", "```sql\n```", "SELECT 1;\0"] {
        assert!(clean_sql(value).is_err());
    }
}

#[test]
fn explanations_are_not_treated_as_queries_or_discovery_results() {
    for response in [
        "-- Please provide the new user's values.",
        "/* The requested table is missing from the context. */",
        "-- First explanation\r\n/* Another /* nested */ explanation */\n; ;",
        "```sql\n-- Please clarify the request.\n```",
        "; ;",
    ] {
        assert!(clean_sql(response).is_err(), "{response}");
    }
    for response in [
        "-- explanation\nSELECT '-- keep this literal', '/* too */';",
        "/* outer /* nested */ comment */ SELECT 1;",
        "-- leading\rSELECT 1;",
        "[1, 2]",
        "[]",
    ] {
        assert_eq!(clean_sql(response).unwrap(), response);
    }
}

#[test]
fn validation_guidance_preserves_diagnostics_and_distinguishes_syntax_from_schema() {
    let mut error = AppError::message("syntax error at end of input");
    error.code = Some("42601".into());
    error.position = Some(12);
    let syntax = validation_error(error);
    assert!(syntax.message.contains("incomplete or invalid"));
    assert!(!syntax.message.contains("Refresh the schema"));
    assert_eq!(syntax.code.as_deref(), Some("42601"));
    assert_eq!(syntax.position, Some(12));
    for code in ["42P01", "42703"] {
        let mut error = AppError::message("missing identifier");
        error.code = Some(code.into());
        error.detail = Some("Server diagnostic".into());
        let schema = validation_error(error);
        assert!(schema.message.contains("Refresh the schema"));
        assert_eq!(schema.detail.as_deref(), Some("Server diagnostic"));
    }
    assert!(
        !validation_error(AppError::message("Connection closed"))
            .message
            .contains("Refresh the schema")
    );
}

#[test]
fn model_files_are_rechecked_for_tampering_truncation_and_cancellation() {
    let directory = tempfile::tempdir().unwrap();
    let mut model = catalog().remove(0);
    let bytes = b"synthetic model";
    model.bytes = bytes.len() as u64;
    let mut hash = Sha256::new();
    hash.update(bytes);
    model.sha256 = digest_hex(hash);
    let path = directory.path().join(&model.filename);
    fs::write(&path, bytes).unwrap();
    assert!(verify_model(&path, &model, || false).is_ok());
    assert!(verify_model(&path, &model, || true).is_err());
    fs::write(&path, b"synthetic wrong").unwrap();
    assert!(verify_model(&path, &model, || false).is_err());
    fs::write(&path, b"short").unwrap();
    assert!(verify_model(&path, &model, || false).is_err());
}

#[tokio::test]
async fn typing_keeps_only_latest_request_and_explicit_chat_has_priority() {
    let assistant = Assistant::default();
    let first = assistant
        .acquire("main", "inline-first", true)
        .await
        .unwrap()
        .unwrap();
    let second_state = assistant.clone();
    let second =
        tokio::spawn(async move { second_state.acquire("main", "inline-second", true).await });
    tokio::task::yield_now().await;
    let third_state = assistant.clone();
    let third =
        tokio::spawn(async move { third_state.acquire("main", "inline-third", true).await });
    tokio::task::yield_now().await;
    assert!(first.cancellation.stopped());
    drop(first);
    assert!(
        tokio::time::timeout(Duration::from_secs(1), second)
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .is_none()
    );
    let third = tokio::time::timeout(Duration::from_secs(1), third)
        .await
        .unwrap()
        .unwrap()
        .unwrap()
        .unwrap();
    let chat_state = assistant.clone();
    let chat =
        tokio::spawn(async move { chat_state.acquire("other", "explicit-chat", false).await });
    tokio::task::yield_now().await;
    assert!(third.cancellation.stopped());
    assert!(
        assistant
            .acquire("main", "inline-fourth", true)
            .await
            .unwrap()
            .is_none()
    );
    drop(third);
    let chat = tokio::time::timeout(Duration::from_secs(1), chat)
        .await
        .unwrap()
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(
        assistant
            .acquire("main", "inline-fifth", true)
            .await
            .unwrap()
            .is_none()
    );
    assistant.cancel("main", "explicit-chat");
    assert!(!chat.cancellation.stopped());
    assistant.cancel("other", "explicit-chat");
    assert!(chat.cancellation.stopped());
}

#[tokio::test]
async fn pending_requests_are_canceled_before_start_and_window_close_releases_them() {
    let assistant = Assistant::default();
    let active = assistant
        .acquire("main", "inline-first", true)
        .await
        .unwrap()
        .unwrap();
    let state = assistant.clone();
    let pending = tokio::spawn(async move { state.acquire("main", "inline-second", true).await });
    tokio::task::yield_now().await;
    assistant.cancel("main", "inline-second");
    assert!(
        tokio::time::timeout(Duration::from_secs(1), pending)
            .await
            .unwrap()
            .unwrap()
            .is_err()
    );
    let state = assistant.clone();
    let pending = tokio::spawn(async move { state.acquire("main", "inline-third", true).await });
    tokio::task::yield_now().await;
    assistant.close_window("main");
    assert!(
        tokio::time::timeout(Duration::from_secs(1), pending)
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .is_none()
    );
    assert!(active.cancellation.stopped());
    drop(active);
    assert!(
        assistant
            .acquire("other", "explicit-next", false)
            .await
            .unwrap()
            .is_some()
    );
}

#[test]
fn closing_a_window_cancels_only_its_own_worker() {
    let assistant = Assistant::default();
    let job = assistant.start("main", "request-owned").unwrap();
    assistant.close_window("other");
    assert!(!job.cancellation.stopped());
    assistant.close_window("main");
    assert!(job.cancellation.stopped());
}
