#[path = "ai_chat/external.rs"]
mod external;
#[path = "ai_chat/inspection.rs"]
mod inspection;
#[path = "ai_chat/review.rs"]
mod review;

#[allow(dead_code)]
mod support;

use serde_json::{Value, json};
use std::future::ready;
use std::sync::atomic::{AtomicUsize, Ordering};
use support::PostgresFixture;
use taube_lib::ai::chat::{ChatPass, ChatPhase, run};
use taube_lib::ai::{ChatMessage, ChatRequest, MessageRole};
use taube_lib::assistant::Cancellation;
use taube_lib::database::{CatalogRelation, ColumnInfo, TableInfo};

fn request(connection: &str) -> ChatRequest {
    ChatRequest {
        previous_relations: vec![],
        pinned_relations: vec![],
        messages: vec![ChatMessage {
            role: MessageRole::User,
            content: "Find users whose general rank improved by at least 10 places.".into(),
        }],
        current_sql: String::new(),
        selected_sql: false,
        error_context: None,
        plan_context: None,
        tables: vec![],
        foreign_keys: vec![],
        search_path: vec!["public".into()],
        connection_id: Some(connection.into()),
    }
}

fn inspected(intent: &str) -> String {
    json!({"action":"ready","intent":intent}).to_string()
}

fn unchanged_review(prompt: &str) -> String {
    let sql = prompt
        .split_once("<candidate-sql>\n")
        .unwrap()
        .1
        .split_once("\n</candidate-sql>")
        .unwrap()
        .0;
    format!("```sql\n{sql}\n```")
}

fn definitions(prompt: &str) -> &str {
    prompt
        .split_once("<schema-definitions>\n")
        .unwrap()
        .1
        .split_once("\n</schema-definitions>")
        .unwrap()
        .0
}

#[tokio::test]
async fn chat_refreshes_real_catalog_and_repairs_once_without_executing_or_ending_transactions() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE public.\"User\" (id integer PRIMARY KEY, \"generalRank\" integer NOT NULL); INSERT INTO public.\"User\" VALUES (1, 20);".into()).await.unwrap();
    service
        .execute("BEGIN; INSERT INTO public.\"User\" VALUES (2, 30)".into())
        .await
        .unwrap();
    let mut input = request(&connection.session_id);
    input.messages[0].content =
        "Set every user's current general rank to 1; prepare SQL only.".into();
    input.current_sql = "SELECT * FROM public.\"UserRankHistory\"".into();
    input.tables = vec![TableInfo {
        schema: "public".into(),
        name: "UserRankHistory".into(),
        kind: "table".into(),
        comment: None,
        unique_keys: vec![],
        unique_keys_truncated: false,
        columns: vec![ColumnInfo {
            name: "invented".into(),
            data_type: "integer".into(),
            nullable: false,
            primary_key: false,
            comment: None,
            enum_values: vec![],
            enum_values_truncated: false,
        }],
        ..Default::default()
    }];
    let mut passes = vec![];
    let mut phases = vec![];
    let response = run(
        input,
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, _| {
            passes.push(pass);
            assert!(prompt.contains("CREATE TABLE \"public\".\"User\""));
            assert!(prompt.contains(if pass == ChatPass::Inspect {
                "entire catalog has 1 relations"
            } else {
                "Catalog relations: 1."
            }));
            let definitions = prompt
                .split_once("<schema-definitions>\n")
                .unwrap()
                .1
                .split_once("\n</schema-definitions>")
                .unwrap()
                .0;
            assert!(!definitions.contains("UserRankHistory"));
            if pass == ChatPass::Inspect {
                return ready(Ok(inspected(
                    "Prepare an UPDATE setting public.User.generalRank to 1 for every user.",
                )));
            }
            let text = match pass {
                ChatPass::Compose | ChatPass::Review => {
                    "```sql\nSELECT * FROM public.\"UserRankHistory\"\n```"
                }
                ChatPass::Repair => {
                    let error = prompt
                        .split_once("<validation-error>\n")
                        .unwrap()
                        .1
                        .split_once("\n</validation-error>")
                        .unwrap()
                        .0;
                    assert!(error.contains("42P01") && error.contains("UserRankHistory"));
                    assert!(!definitions.contains("\\\"public\\\""));
                    "```sql\nUPDATE public.\"User\" SET \"generalRank\" = 1 RETURNING id\n```"
                }
                ChatPass::Discover | ChatPass::Generate => {
                    panic!("A connected small catalog needs inspection and composition only")
                }
                ChatPass::Inspect => unreachable!(),
            };
            ready(Ok(text.into()))
        },
        |phase, _| phases.push(phase),
    )
    .await
    .unwrap();
    assert_eq!(
        passes,
        [
            ChatPass::Inspect,
            ChatPass::Compose,
            ChatPass::Review,
            ChatPass::Repair
        ]
    );
    assert_eq!(
        phases,
        [
            ChatPhase::Schema,
            ChatPhase::Inspect,
            ChatPhase::Generate,
            ChatPhase::Review,
            ChatPhase::Validate,
            ChatPhase::Repair,
            ChatPhase::Validate
        ]
    );
    assert!(response.validated && response.schema_inspected);
    assert_eq!(response.catalog_table_count, Some(1));
    assert_eq!(response.context_tables[0].name, "User");
    assert!(response.validation_error.is_none());
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    let result = service
        .execute("SELECT id, \"generalRank\" FROM public.\"User\" ORDER BY id".into())
        .await
        .unwrap();
    assert_eq!(
        result.statements[0].rows,
        vec![vec![json!("1"), json!("20")], vec![json!("2"), json!("30")]]
    );
    service.execute("ROLLBACK".into()).await.unwrap();
}

#[tokio::test]
async fn schema_and_attached_plan_questions_can_be_answered_in_prose() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute("CREATE TABLE public.items (id integer PRIMARY KEY)".into())
        .await
        .unwrap();
    for (question, plan, answer) in [
        (
            "Which column identifies an item?",
            None,
            "The primary key is items.id.",
        ),
        (
            "Explain the attached plan.",
            Some("Seq Scan on items"),
            "PostgreSQL scans the items table sequentially.",
        ),
    ] {
        let mut input = request(&connection.session_id);
        input.messages[0].content = question.into();
        input.plan_context = plan.map(str::to_owned);
        let mut passes = vec![];
        let result = run(
            input,
            Some(&service),
            &Cancellation::default(),
            |pass, prompt, _| {
                passes.push(pass);
                assert!(definitions(&prompt).contains(r#""items""#));
                ready(Ok(match pass {
                    ChatPass::Inspect => {
                        assert!(prompt.contains(&format!(r#""queryPlan":{}"#, plan.is_some())));
                        assert!(prompt.contains("A schema or attached-plan explanation may need only those definitions or the plan."));
                        inspected("Explain the requested evidence in prose.")
                    }
                    ChatPass::Compose => {
                        assert!(prompt.contains("For questions about a field, schema, existing query or plan, explain in prose."));
                        assert!(prompt.contains(&format!("<query-plan>\n{}\n</query-plan>", plan.unwrap_or("Not included"))));
                        answer.into()
                    }
                    _ => panic!("Schema and plan explanations should require only inspection and composition"),
                }))
            },
            |_, _| {},
        ).await.unwrap();
        assert_eq!(passes, [ChatPass::Inspect, ChatPass::Compose]);
        assert_eq!(result.text, answer);
        assert!(result.sql.is_none() && result.validation_error.is_none());
    }
}

#[tokio::test]
async fn chat_uses_fresh_nonpublic_search_path_and_rejects_replaced_sessions() {
    let (fixture, service) = PostgresFixture::start().await;
    let mut config = fixture.config.clone();
    let initial = service.connect(config.clone()).await.unwrap();
    service
        .execute("CREATE SCHEMA reports; CREATE TABLE reports.members (id integer)".into())
        .await
        .unwrap();
    service.disconnect().await.unwrap();
    config.search_path = Some("reports".into());
    let connection = service.connect(config.clone()).await.unwrap();
    assert_ne!(initial.session_id, connection.session_id);
    let mut input = request(&connection.session_id);
    input.search_path.clear();
    let response = run(
        input,
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, _| {
            assert!(prompt.contains("Search path: \"reports\""));
            ready(Ok(if pass == ChatPass::Inspect {
                inspected("Select id from reports.members.")
            } else {
                "```sql\nSELECT id FROM members\n```".into()
            }))
        },
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(response.validated);
    let calls = AtomicUsize::new(0);
    let error = run(
        request(&connection.session_id),
        Some(&service),
        &Cancellation::default(),
        |_, _, _| {
            calls.fetch_add(1, Ordering::SeqCst);
            let service = &service;
            let config = config.clone();
            async move {
                service.connect(config).await.unwrap();
                Ok("```sql\nSELECT id FROM reports.members\n```".into())
            }
        },
        |_, _| {},
    )
    .await
    .err()
    .unwrap();
    assert!(error.message.contains("connection changed"));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}
