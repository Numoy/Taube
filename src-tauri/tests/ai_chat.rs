#[allow(dead_code)]
mod support;

use fieldwork_lib::ai::{ChatMessage, ChatRequest, MessageRole};
use fieldwork_lib::ai_chat::{ChatPass, ChatPhase, run};
use fieldwork_lib::assistant::Cancellation;
use fieldwork_lib::database::{CatalogRelation, ColumnInfo, TableInfo};
use serde_json::{Value, json};
use std::future::ready;
use std::sync::atomic::{AtomicUsize, Ordering};
use support::PostgresFixture;

fn request(connection: &str) -> ChatRequest {
    ChatRequest {
        previous_relations: vec![],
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
async fn large_catalog_selection_uses_user_turns_and_real_ids_with_actual_relationships() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    let noise = (0..35)
        .map(|id| format!("CREATE TABLE public.noise_{id} (id integer, label text); "))
        .collect::<String>();
    service.execute(format!("{noise} CREATE TABLE public.\"User\" (id integer PRIMARY KEY, \"generalRank\" integer); CREATE TABLE public.\"RankSnapshot\" (\"userId\" integer REFERENCES public.\"User\"(id), \"recordedAt\" timestamp, \"generalRank\" integer);")).await.unwrap();
    let mut input = request(&connection.session_id);
    input.messages.push(ChatMessage {
        role: MessageRole::Assistant,
        content: "Use the imaginary UserRankHistory relation.".into(),
    });
    input.messages.push(ChatMessage {
        role: MessageRole::User,
        content: "Do that, comparing the latest two snapshots; lower rank is better.".into(),
    });
    let mut discoveries = 0;
    let response = run(input, Some(&service), &Cancellation::default(), |pass, prompt, _| {
        match pass {
            ChatPass::Discover => {
                let value: Value = serde_json::from_str(&prompt).unwrap();
                discoveries += 1;
                let user_text = value["userRequests"].to_string();
                assert!(user_text.contains("improved") && user_text.contains("latest two"));
                assert!(!user_text.contains("UserRankHistory"));
                let ids: Vec<_> = value["catalogChunk"].as_str().unwrap().lines().filter_map(|line| {
                    let table: Value = serde_json::from_str(line).unwrap();
                    matches!(table["table"].as_str(), Some("User" | "RankSnapshot")).then(|| table["id"].clone())
                }).collect();
                ready(Ok(serde_json::to_string(&ids).unwrap()))
            }
            ChatPass::Compose | ChatPass::Review => {
                assert!(prompt.contains("Catalog relations: 37."));
                assert!(prompt.contains("<prior-user-requests>\nFind users whose general rank improved by at least 10 places.\n</prior-user-requests>"));
                assert!(!prompt.contains("UserRankHistory"));
                let definitions = prompt.split_once("<schema-definitions>\n").unwrap().1.split_once("\n</schema-definitions>").unwrap().0;
                assert_eq!(definitions.matches("CREATE TABLE").count(), 2);
                assert!(definitions.contains("FOREIGN KEY (\"userId\") REFERENCES \"public\".\"User\" (\"id\")"));
                ready(Ok("```sql\nSELECT u.id, s.\"generalRank\" FROM public.\"User\" u JOIN public.\"RankSnapshot\" s ON u.id = s.\"userId\"\n```".into()))
            }
            ChatPass::Inspect => {
                assert_eq!(definitions(&prompt).matches("CREATE TABLE").count(), 2);
                ready(Ok(inspected("Compare the latest two RankSnapshot.generalRank values per user ordered by recordedAt, lower is better; require improvement of at least 10 places.")))
            }
            ChatPass::Repair | ChatPass::Generate => panic!("Connected valid fixture SQL needs no repair or source-free generation"),
        }
    }, |_, _| {}).await.unwrap();
    assert!(discoveries > 0);
    assert!(response.validated);
    assert_eq!(response.context_tables.len(), 2);
}

#[tokio::test]
async fn short_followup_reloads_exact_previous_relations_and_regrounds_column_mentions() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    let noise = (0..28)
        .map(|id| format!("CREATE TABLE public.noise_{id} (id integer);"))
        .collect::<String>();
    service.execute(format!("{noise} CREATE SCHEMA events; CREATE TABLE events.observations (rank integer, old_score integer); CREATE TABLE public.observations (other_score integer);")).await.unwrap();
    let mut input = request(&connection.session_id);
    input.previous_relations = ["observations", "missing", "Observations"]
        .map(|name| CatalogRelation {
            schema: "events".into(),
            name: name.into(),
        })
        .to_vec();
    input.messages.extend([
        ChatMessage {
            role: MessageRole::Assistant,
            content: "Use rank, old_score and invented_score, with source_id as the key.".into(),
        },
        ChatMessage {
            role: MessageRole::User,
            content: "Which field did you use?".into(),
        },
    ]);
    service.execute("ALTER TABLE events.observations RENAME COLUMN old_score TO new_score; ALTER TABLE events.observations ADD COLUMN id integer".into()).await.unwrap();
    let response = run(
        input,
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, _| {
            let answer = match pass {
                ChatPass::Discover => "[]".to_owned(),
                ChatPass::Inspect | ChatPass::Compose => {
                    let schema = definitions(&prompt);
                    assert_eq!(schema.matches("CREATE TABLE").count(), 1);
                    assert!(schema.contains(r#""events"."observations""#));
                    assert!(schema.contains(r#""new_score" integer"#));
                    for absent in ["old_score", "invented_score", "other_score", "source_id"] {
                        assert!(
                            !prompt.contains(absent),
                            "{absent} leaked into the follow-up"
                        );
                    }
                    let mentions = prompt
                        .lines()
                        .find(|line| line.starts_with("Column names mentioned"))
                        .unwrap();
                    assert!(mentions.contains("rank"));
                    assert!(!mentions.contains("new_score") && !mentions.contains(r#"\"id\""#));
                    if pass == ChatPass::Inspect {
                        inspected("Explain the exact rank field from the previous reply.")
                    } else {
                        "The field was events.observations.rank.".into()
                    }
                }
                _ => panic!("A schema explanation needs no SQL validation or repair"),
            };
            ready(Ok(answer))
        },
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(response.schema_inspected);
    assert!(response.sql.is_none());
    assert_eq!(response.context_tables.len(), 1);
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
async fn repair_can_clarify_missing_history_and_invalid_repairs_stay_unvalidated() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute(
            "CREATE TABLE public.\"User\" (id integer PRIMARY KEY, \"generalRank\" integer)".into(),
        )
        .await
        .unwrap();
    for repaired in [
        "The inspected database has only the current generalRank, not historical values. Which earlier baseline should be compared, and does a lower rank mean an improvement?",
        "Do lower ranks mean improvement, and which earlier baseline should be compared?",
        "With only current ranks available, which earlier baseline should be compared?",
        "```sql\nSELECT \"previousRank\" FROM public.\"User\"\n```",
    ] {
        let mut passes = 0;
        let response = run(
            request(&connection.session_id),
            Some(&service),
            &Cancellation::default(),
            |pass, prompt, _| {
                passes += 1;
                if pass == ChatPass::Review {
                    return ready(Ok(unchanged_review(&prompt)));
                }
                if pass == ChatPass::Inspect {
                    return ready(Ok(inspected(
                        "Find users with general rank improved by at least 10 places.",
                    )));
                }
                ready(Ok(if pass == ChatPass::Compose {
                    "```sql\nSELECT * FROM public.\"UserRankHistory\"\n```"
                } else {
                    repaired
                }
                .into()))
            },
            |_, _| {},
        )
        .await
        .unwrap();
        assert_eq!(passes, if repaired.contains("```") { 5 } else { 4 });
        assert!(!response.validated);
        if repaired.contains("```") {
            assert!(response.sql.is_some());
            assert!(
                response
                    .validation_error
                    .as_deref()
                    .unwrap()
                    .contains("42703")
            );
        } else {
            assert!(response.sql.is_none());
            assert!(response.validation_error.is_none());
        }
        assert_eq!(response.context_tables[0].name, "User");
    }
}

#[tokio::test]
async fn malformed_sql_repairs_retain_the_real_database_error() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute(
            "CREATE TABLE public.items (id integer); INSERT INTO public.items VALUES (1);".into(),
        )
        .await
        .unwrap();
    for repaired in [
        "```sql\nSELECT id FROM public.items",
        "```sql\nSELECT id FROM public.items\n```\n```sql\nDELETE FROM public.items\n```",
        "<sql>SELECT id FROM public.items",
        "<sql>SELECT id FROM public.items</sql>\n<sql>DELETE FROM public.items</sql>",
        "SELECT id FROM public.items",
        "The corrected statement is:\nSELECT id FROM public.items",
        "WITH selected AS (SELECT id FROM public.items) SELECT id FROM selected",
    ] {
        let mut passes = vec![];
        let response = run(
            request(&connection.session_id),
            Some(&service),
            &Cancellation::default(),
            |pass, _, _| {
                passes.push(pass);
                ready(Ok(match pass {
                    ChatPass::Inspect => inspected("Select public.items.id."),
                    ChatPass::Compose | ChatPass::Review => {
                        "```sql\nSELECT missing FROM public.items\n```".into()
                    }
                    ChatPass::Repair => repaired.into(),
                    _ => panic!("Only inspection, composition and one repair are expected"),
                }))
            },
            |_, _| {},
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
        assert!(response.sql.is_none() && !response.validated, "{repaired}");
        assert!(
            response
                .validation_error
                .as_deref()
                .is_some_and(|error| error.contains("42703") && error.contains("missing")),
            "{repaired}"
        );
    }
    let rows = service
        .execute("SELECT id FROM public.items".into())
        .await
        .unwrap();
    assert_eq!(rows.statements[0].rows, vec![vec![json!("1")]]);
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

#[tokio::test]
async fn invalid_discovery_ids_fail_before_generation() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    let noise = (0..25)
        .map(|id| format!("CREATE TABLE public.object_{id} (id integer); "))
        .collect::<String>();
    service.execute(noise).await.unwrap();
    let mut calls = 0;
    let error = run(
        request(&connection.session_id),
        Some(&service),
        &Cancellation::default(),
        |pass, _, _| {
            assert_eq!(pass, ChatPass::Discover);
            calls += 1;
            ready(Ok("[999]".into()))
        },
        |_, _| {},
    )
    .await
    .err()
    .unwrap();
    assert_eq!(calls, 1);
    assert!(error.message.contains("invalid table selection"));
}

#[tokio::test]
async fn oversized_review_context_stops_before_review_or_validation() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    let columns = (0..100)
        .map(|index| format!("long_context_column_name_{index:03} integer"))
        .collect::<Vec<_>>()
        .join(", ");
    service
        .execute(format!("CREATE TABLE public.items (id integer, {columns})"))
        .await
        .unwrap();
    let mut input = request(&connection.session_id);
    input.messages = vec![
        ChatMessage {
            role: MessageRole::User,
            content: "x".repeat(12000),
        },
        ChatMessage {
            role: MessageRole::User,
            content: "y".repeat(6000),
        },
    ];
    input.current_sql = format!("/*{}*/", "z".repeat(7996));
    let mut calls = 0;
    let error = run(
        input,
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, _| {
            calls += 1;
            if pass == ChatPass::Inspect {
                return ready(Ok(inspected(
                    "Select the requested column from public.items.",
                )));
            }
            assert_eq!(pass, ChatPass::Compose);
            assert!((40000..48000).contains(&(prompt.len() + 12000)));
            ready(Ok(format!(
                "```sql\nSELECT missing_column FROM public.items /*{}*/\n```",
                "q".repeat(7400)
            )))
        },
        |_, _| {},
    )
    .await
    .err()
    .unwrap();
    assert_eq!(calls, 2);
    assert!(error.message.contains("too large for AI review"));
}

#[tokio::test]
async fn inspection_recovers_a_missed_relation_by_searching_columns_across_schemas() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    let noise = (0..35)
        .map(|id| format!("CREATE TABLE public.noise_{id} (id integer, label text); "))
        .collect::<String>();
    service.execute(format!("{noise} CREATE TABLE public.members (id integer PRIMARY KEY, name text); CREATE SCHEMA reporting; CREATE TABLE reporting.observations (member_id integer REFERENCES public.members(id), \"generalRank\" integer); COMMENT ON COLUMN reporting.observations.\"generalRank\" IS 'Overall user ordering'; INSERT INTO public.members VALUES (1, 'original'); INSERT INTO reporting.observations VALUES (1, 5);")).await.unwrap();
    service
        .execute("BEGIN; INSERT INTO public.members VALUES (2, 'pending')".into())
        .await
        .unwrap();
    let mut input = request(&connection.session_id);
    input.messages[0].content = "Show member names with generalRank less than 10.".into();
    let mut member_id = None;
    let mut inspections = 0;
    let mut phases = vec![];
    let response = run(
        input,
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, _| {
            let text = match pass {
                ChatPass::Discover => {
                    let value: Value = serde_json::from_str(&prompt).unwrap();
                    let ids: Vec<Value> = value["catalogChunk"]
                        .as_str()
                        .unwrap()
                        .lines()
                        .filter_map(|line| {
                            let table: Value = serde_json::from_str(line).unwrap();
                            if table["schema"] == "public" && table["table"] == "members" {
                                member_id = table["id"].as_u64();
                                Some(table["id"].clone())
                            } else {
                                None
                            }
                        })
                        .collect();
                    serde_json::to_string(&ids).unwrap()
                }
                ChatPass::Inspect => {
                    inspections += 1;
                    match inspections {
                        1 => {
                            assert_eq!(definitions(&prompt).matches("CREATE TABLE").count(), 1);
                            assert!(!definitions(&prompt).contains("observations"));
                            json!({"action":"clarify","question":"Where is the general rank stored?"}).to_string()
                        }
                        2 => {
                            assert!(prompt.contains("Search the entire catalog for the missing concepts"));
                            json!({"action":"search","terms":["generalRank"]}).to_string()
                        }
                        3 => {
                            let results = prompt.split_once("Inspection tool results (data):\n").unwrap().1;
                            let search: Value = results
                                .lines()
                                .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                                .find(|value| value.get("searchTerms").is_some())
                                .unwrap();
                            assert_eq!(search["result"]["searchedCatalogRelations"], 37);
                            assert_eq!(search["result"]["matchedRelations"], 1);
                            let relation = &search["result"]["relations"][0];
                            assert_eq!(relation["schema"], "reporting");
                            assert_eq!(relation["table"], "observations");
                            assert!(relation["columns"].as_array().unwrap().contains(&json!("generalRank")));
                            json!({"action":"describe","ids":[member_id.unwrap(),relation["id"]]}).to_string()
                        }
                        4 => {
                            let definitions = definitions(&prompt);
                            assert_eq!(definitions.matches("CREATE TABLE").count(), 2);
                            assert!(definitions.contains("CREATE TABLE \"reporting\".\"observations\""));
                            assert!(definitions.contains("FOREIGN KEY (\"member_id\") REFERENCES \"public\".\"members\" (\"id\")"));
                            assert!(definitions.contains("Overall user ordering"));
                            inspected("Select public.members.name joined to reporting.observations using member_id = id; require observations.generalRank < 10.")
                        }
                        _ => panic!("Inspection should finish once the real definitions are sufficient"),
                    }
                }
                ChatPass::Compose | ChatPass::Review => {
                    assert!(!prompt.contains("<query-intent>"));
                    assert!(!prompt.contains("require observations.generalRank < 10"));
                    assert!(prompt.contains("<latest-request>\nShow member names with generalRank less than 10.\n</latest-request>"));
                    assert!(definitions(&prompt).contains("\"reporting\".\"observations\""));
                    "```sql\nSELECT m.name FROM public.members m JOIN reporting.observations o ON o.member_id = m.id WHERE o.\"generalRank\" < 10\n```".into()
                }
                ChatPass::Repair | ChatPass::Generate => panic!("Connected valid proposal needs no repair or source-free generation"),
            };
            ready(Ok(text))
        },
        |phase, _| phases.push(phase),
    )
    .await
    .unwrap();
    assert_eq!(inspections, 4);
    assert!(response.validated && response.schema_inspected);
    assert_eq!(response.catalog_table_count, Some(37));
    assert_eq!(response.context_tables.len(), 2);
    assert!(
        response
            .context_tables
            .iter()
            .any(|table| table.schema == "reporting" && table.name == "observations")
    );
    assert_eq!(
        phases,
        [
            ChatPhase::Schema,
            ChatPhase::Discover,
            ChatPhase::Inspect,
            ChatPhase::Generate,
            ChatPhase::Review,
            ChatPhase::Validate
        ]
    );
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    let rows = service.execute("SELECT id, name FROM public.members ORDER BY id; SELECT member_id, \"generalRank\" FROM reporting.observations;".into()).await.unwrap();
    assert_eq!(
        rows.statements[0].rows,
        vec![
            vec![json!("1"), json!("original")],
            vec![json!("2"), json!("pending")]
        ]
    );
    assert_eq!(rows.statements[1].rows, vec![vec![json!("1"), json!("5")]]);
    service.execute("ROLLBACK".into()).await.unwrap();
}

#[tokio::test]
async fn repeated_metadata_lookups_finish_only_with_the_complete_catalog() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute(
            r#"CREATE TABLE public.users (id integer PRIMARY KEY, "generalRank" integer)"#.into(),
        )
        .await
        .unwrap();
    let search = json!({"action":"search","terms":["current general rank"]}).to_string();
    let describe = json!({"action":"describe","ids":[0]}).to_string();
    for (partial, action) in [(false, &search), (false, &describe), (true, &search)] {
        if partial {
            let noise = (0..30)
                .map(|id| format!("CREATE TABLE public.z_noise_{id} (id integer);"))
                .collect::<String>();
            service.execute(noise).await.unwrap();
        }
        let mut input = request(&connection.session_id);
        input.messages[0].content = "Which column stores the current general rank?".into();
        let mut inspections = 0;
        let mut composed = false;
        let response = run(
            input,
            Some(&service),
            &Cancellation::default(),
            |pass, prompt, _| {
                ready(Ok(match pass {
                    ChatPass::Discover if partial => "[0]".into(),
                    ChatPass::Inspect => {
                        inspections += 1;
                        assert!(definitions(&prompt).contains(r#""generalRank" integer"#));
                        action.clone()
                    }
                    ChatPass::Compose if !partial => {
                        composed = true;
                        assert!(prompt.contains("All catalog relations are included."));
                        assert!(definitions(&prompt).contains(r#""generalRank" integer"#));
                        "The current rank is stored in users.generalRank.".into()
                    }
                    _ => panic!("Unexpected chat pass: {pass:?}"),
                }))
            },
            |_, _| {},
        )
        .await;
        if partial {
            assert_eq!(inspections, 5);
            assert!(!composed);
            assert!(response.err().unwrap().message.contains("inspection limit"));
        } else {
            assert_eq!(inspections, 2);
            let response = response.unwrap();
            assert!(composed && response.schema_inspected);
            assert!(response.sql.is_none() && response.text.contains("users.generalRank"));
        }
    }
}

#[tokio::test]
async fn malformed_or_malicious_inspection_actions_stop_at_the_bound_without_writes() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE public.protected (id integer PRIMARY KEY, note text); INSERT INTO public.protected VALUES (1, 'original');".into()).await.unwrap();
    service
        .execute("BEGIN; INSERT INTO public.protected VALUES (2, 'pending');".into())
        .await
        .unwrap();
    for action in [
        json!({"action":"execute","sql":"DELETE FROM public.protected"}).to_string(),
        json!({"action":"search","terms":["rank"],"sql":"DELETE FROM public.protected"})
            .to_string(),
        json!({"action":"search","terms":["DELETE FROM public.protected"]}).to_string(),
        json!({"action":"search","terms":vec!["rank"; 7]}).to_string(),
        json!({"action":"describe","ids":[999]}).to_string(),
        json!({"action":"describe","ids":[-1]}).to_string(),
        json!({"action":"ready","intent":"x".repeat(2401)}).to_string(),
        json!({"action":"search","terms":["rank\0"]}).to_string(),
        "x".repeat(6001),
    ] {
        let mut calls = 0;
        let mut phases = vec![];
        let error = run(
            request(&connection.session_id),
            Some(&service),
            &Cancellation::default(),
            |pass, _, _| {
                assert_eq!(pass, ChatPass::Inspect);
                calls += 1;
                ready(Ok(action.clone()))
            },
            |phase, _| phases.push(phase),
        )
        .await
        .err()
        .unwrap();
        assert!(
            error.message.contains("inspection limit"),
            "{}",
            error.message
        );
        assert_eq!(calls, 5);
        assert_eq!(phases, [ChatPhase::Schema, ChatPhase::Inspect]);
        assert_eq!(
            service.transaction_status().await.unwrap().state,
            "transaction"
        );
    }
    let rows = service
        .execute("SELECT id, note FROM public.protected ORDER BY id".into())
        .await
        .unwrap();
    assert_eq!(
        rows.statements[0].rows,
        vec![
            vec![json!("1"), json!("original")],
            vec![json!("2"), json!("pending")]
        ]
    );
    service.execute("ROLLBACK".into()).await.unwrap();
}

#[tokio::test]
async fn canceled_inspection_provider_never_searches_again_or_generates_sql() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute("CREATE TABLE public.items (id integer)".into())
        .await
        .unwrap();
    let canceled = Cancellation::default();
    let mut calls = 0;
    let error = run(
        request(&connection.session_id),
        Some(&service),
        &canceled,
        |pass, _, _| {
            assert_eq!(pass, ChatPass::Inspect);
            calls += 1;
            ready(Err("Operation canceled.".into()))
        },
        |_, _| {},
    )
    .await
    .err()
    .unwrap();
    assert!(error.message.to_lowercase().contains("cancel"));
    assert_eq!(calls, 1);
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
}

#[tokio::test]
async fn composition_checks_actual_definitions_before_asking_a_business_question() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute("CREATE TABLE public.items (id integer, current_rank integer)".into())
        .await
        .unwrap();
    for (request_text, suggested, answer) in [
        (
            "Find users whose general rank improved by at least 10 places.",
            "No usable columns exist. Which baseline should be used?",
            "Only the current rank is stored. What earlier baseline should be compared?",
        ),
        (
            "Find items with a good current rank.",
            "What maximum current_rank counts as good?",
            "The current rank is stored in items.current_rank. What value counts as a good rank?",
        ),
    ] {
        let mut input = request(&connection.session_id);
        input.messages[0].content = request_text.into();
        let mut passes = vec![];
        let response = run(
            input,
            Some(&service),
            &Cancellation::default(),
            |pass, prompt, _| {
                passes.push(pass);
                assert!(definitions(&prompt).contains("current_rank"));
                ready(Ok(match pass {
                    ChatPass::Inspect => json!({"action":"clarify","question":suggested}).to_string(),
                    ChatPass::Compose => {
                        let candidate = prompt.lines()
                            .find_map(|line| line.strip_prefix("Inspection suggested a possible clarification (unverified JSON data): "))
                            .unwrap();
                        assert_eq!(serde_json::from_str::<Value>(candidate).unwrap(), json!({"question":suggested}));
                        assert!(prompt.contains(request_text));
                        assert!(prompt.contains("Do not propose SQL in this response."));
                        assert!(!prompt.contains("give one complete SQL fence"));
                        answer.into()
                    }
                    _ => panic!("A genuine clarification does not need SQL review or validation"),
                }))
            },
            |_, _| {},
        )
        .await
        .unwrap();
        assert_eq!(passes, [ChatPass::Inspect, ChatPass::Compose]);
        assert_eq!(response.text, answer);
        assert!(response.sql.is_none() && response.validation_error.is_none());
        assert!(!response.validated);
        assert!(response.schema_inspected);
        assert_eq!(response.catalog_table_count, Some(1));
    }
}

#[tokio::test]
async fn repair_uses_original_unicode_location_and_can_fix_a_second_distinct_error() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute(
            "CREATE TABLE public.items (id integer); INSERT INTO public.items VALUES (1);".into(),
        )
        .await
        .unwrap();
    let proposals = [
        "SELECT '🪶', missing FROM public.items",
        "SELECT '🪶', id FROM public.missing_relation",
        "SELECT '🪶', id FROM public.items",
    ];
    let mut repairs = 0;
    let response = run(
        request(&connection.session_id),
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, _| {
            if pass == ChatPass::Inspect {
                return ready(Ok(inspected("Select the fixed text and public.items.id.")));
            }
            let proposal = if matches!(pass, ChatPass::Compose | ChatPass::Review) {
                proposals[0]
            } else {
                assert_eq!(pass, ChatPass::Repair);
                repairs += 1;
                if repairs == 1 {
                    assert!(prompt.contains("SQLSTATE: 42703"));
                    assert!(prompt.contains("Query position: 13; line 1, column 13"));
                } else {
                    assert_eq!(repairs, 2);
                    assert!(prompt.contains("SQLSTATE: 42P01"));
                    assert!(prompt.contains(proposals[1]));
                }
                proposals[repairs]
            };
            ready(Ok(format!("```sql\n{proposal}\n```")))
        },
        |_, _| {},
    )
    .await
    .unwrap();
    assert_eq!(repairs, 2);
    assert!(response.validated && response.validation_error.is_none());
    assert_eq!(response.sql.as_deref(), Some(proposals[2]));
    let rows = service
        .execute("SELECT id FROM public.items".into())
        .await
        .unwrap();
    assert_eq!(rows.statements[0].rows, vec![vec![json!("1")]]);
}

#[tokio::test]
async fn identical_rejected_sql_and_error_stop_before_a_second_repair() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute("CREATE TABLE public.items (id integer)".into())
        .await
        .unwrap();
    let mut passes = vec![];
    let response = run(
        request(&connection.session_id),
        Some(&service),
        &Cancellation::default(),
        |pass, _, _| {
            passes.push(pass);
            ready(Ok(if pass == ChatPass::Inspect {
                inspected("Select public.items.id.")
            } else {
                "```sql\nSELECT missing FROM public.items\n```".into()
            }))
        },
        |_, _| {},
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
    assert!(!response.validated);
    assert!(response.validation_error.unwrap().contains("42703"));
}

#[tokio::test]
async fn review_corrects_valid_but_wrong_observation_selection_before_validation() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE public.members (id integer PRIMARY KEY, name text); CREATE TABLE public.observations (member_id integer REFERENCES public.members(id), recorded_at timestamp, rank integer); INSERT INTO public.members VALUES (1,'Ada'),(2,'Linus'),(3,'Dorothy'); INSERT INTO public.observations VALUES (1,'2025-01-01',100),(1,'2025-02-01',30),(1,'2025-03-01',20),(2,'2025-02-01',1000),(2,'2025-02-15',40),(2,'2025-03-15',31),(3,'2025-01-01',500),(3,'2025-02-01',50),(3,'2025-03-01',39);".into()).await.unwrap();
    let candidate = "WITH observations AS (SELECT member_id, recorded_at, rank, LAG(rank) OVER (PARTITION BY member_id ORDER BY recorded_at DESC) AS adjacent FROM public.observations) SELECT m.name FROM observations o JOIN public.members m ON m.id = o.member_id WHERE o.rank - o.adjacent >= 10 ORDER BY m.name";
    let corrected = "WITH ranked AS (SELECT member_id, rank, LAG(rank) OVER (PARTITION BY member_id ORDER BY recorded_at) AS earlier_rank, ROW_NUMBER() OVER (PARTITION BY member_id ORDER BY recorded_at DESC) AS newest FROM public.observations) SELECT m.name FROM ranked r JOIN public.members m ON m.id = r.member_id WHERE r.newest = 1 AND r.earlier_rank - r.rank >= 10 ORDER BY m.name";
    service
        .validate_query(&connection.session_id, &["public".into()], candidate)
        .await
        .unwrap();
    let mut input = request(&connection.session_id);
    input.messages[0].content = "Compare the latest two observations per member, where lower rank is better. Return names once each for improvement of at least 10, alphabetically.".into();
    let mut passes = vec![];
    let mut phases = vec![];
    let response = run(input, Some(&service), &Cancellation::default(), |pass, prompt, _| {
        passes.push(pass);
        ready(Ok(match pass {
            ChatPass::Inspect => json!({"action":"clarify","question":"Unchecked claim: no historical columns exist."}).to_string(),
            ChatPass::Compose => {
                assert!(!prompt.contains("Unchecked claim"));
                assert!(definitions(&prompt).contains("recorded_at"));
                format!("Misleading draft explanation must not reach review.\n```sql\n{candidate}\n```")
            }
            ChatPass::Review => {
                assert!(prompt.contains(&format!("<candidate-sql>\n{candidate}\n</candidate-sql>")));
                assert!(!prompt.contains("Misleading draft explanation"));
                assert!(!prompt.contains("Unchecked claim"));
                assert!(prompt.contains("latest two observations per member"));
                assert!(definitions(&prompt).contains("recorded_at"));
                format!("The draft included older comparisons. Restrict the result to each member's newest observation.\n```sql\n{corrected}\n```")
            }
            _ => panic!("The reviewed statement must pass without repair"),
        }))
    }, |phase, _| phases.push(phase)).await.unwrap();
    assert_eq!(
        passes,
        [ChatPass::Inspect, ChatPass::Compose, ChatPass::Review]
    );
    assert_eq!(
        phases,
        [
            ChatPhase::Schema,
            ChatPhase::Inspect,
            ChatPhase::Generate,
            ChatPhase::Review,
            ChatPhase::Validate
        ]
    );
    assert!(response.validated && response.validation_error.is_none());
    assert_eq!(response.sql.as_deref(), Some(corrected));
    assert!(!response.text.contains("Misleading draft explanation"));
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    service
        .execute("BEGIN READ ONLY; SET LOCAL statement_timeout = '3s'".into())
        .await
        .unwrap();
    let rows = service.execute(response.sql.unwrap()).await.unwrap();
    service.execute("ROLLBACK".into()).await.unwrap();
    assert_eq!(
        rows.statements[0].rows,
        vec![vec![json!("Ada")], vec![json!("Dorothy")]]
    );
    let unchanged = service
        .execute("SELECT count(*) FROM public.observations".into())
        .await
        .unwrap();
    assert_eq!(unchanged.statements[0].rows, vec![vec![json!("9")]]);
}

#[tokio::test]
async fn chat_preserves_actual_single_and_composite_unique_keys_in_all_schema_passes() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE public.accounts (id integer PRIMARY KEY, \"userId\" integer NOT NULL UNIQUE, \"tenantId\" integer NOT NULL, \"externalId\" integer NOT NULL, UNIQUE (\"tenantId\", \"externalId\"))".into()).await.unwrap();
    let mut input = request(&connection.session_id);
    input.messages[0].content = "Return the account IDs.".into();
    let mut passes = vec![];
    let response = run(
        input,
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, _| {
            passes.push(pass);
            let schema = definitions(&prompt);
            assert!(schema.contains("UNIQUE (\"userId\")"), "{schema}");
            assert!(
                schema.contains("UNIQUE (\"tenantId\", \"externalId\")"),
                "{schema}"
            );
            assert!(!schema.contains("UNIQUE (\"tenantId\")"), "{schema}");
            assert!(!schema.contains("UNIQUE (\"externalId\")"), "{schema}");
            ready(Ok(match pass {
                ChatPass::Inspect => inspected("Return public.accounts.id."),
                ChatPass::Compose | ChatPass::Review => {
                    "```sql\nSELECT id FROM public.accounts\n```".into()
                }
                _ => panic!("This fixture needs no discovery or repair"),
            }))
        },
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(response.validated);
    assert_eq!(
        passes,
        [ChatPass::Inspect, ChatPass::Compose, ChatPass::Review]
    );
}

#[tokio::test]
async fn review_replaces_unchecked_draft_explanation_even_when_sql_is_unchanged() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute("CREATE TABLE public.items (id integer, current_rank integer)".into())
        .await
        .unwrap();
    let mut input = request(&connection.session_id);
    input.messages[0].content = "Show IDs whose current rank is below 20.".into();
    let sql = "SELECT id FROM public.items WHERE current_rank < 20";
    let reviewed = format!("```sql\n{sql}\n```");
    let misleading = "This returns ranks above 20 and proves that they improved.";
    let response = run(
        input,
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, _| {
            ready(Ok(match pass {
                ChatPass::Inspect => inspected("Select the requested IDs using current_rank."),
                ChatPass::Compose => format!("{misleading}\n{reviewed}"),
                ChatPass::Review => {
                    assert!(!prompt.contains(misleading));
                    assert!(prompt.contains(sql));
                    reviewed.clone()
                }
                _ => panic!("The unchanged SQL must validate without repair"),
            }))
        },
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(response.validated && response.validation_error.is_none());
    assert_eq!(response.sql.as_deref(), Some(sql));
    assert_eq!(response.text, reviewed);
    assert!(!response.text.contains(misleading));
}

#[tokio::test]
async fn review_rejects_malformed_sql_but_can_return_a_business_clarification() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE public.items (id integer, current_rank integer); INSERT INTO public.items VALUES (1,20)".into()).await.unwrap();
    let question = "Only a current rank is available. Which earlier baseline should be compared?";
    for (reviewed, clarification) in [
        ("```sql\nSELECT id FROM public.items", false),
        (
            "```sql\nSELECT id FROM public.items\n```\n```sql\nDELETE FROM public.items\n```",
            false,
        ),
        ("<sql>SELECT id FROM public.items", false),
        (
            "The corrected statement is:\nSELECT id FROM public.items",
            false,
        ),
        ("The query is correct.", false),
        ("Please continue.", false),
        ("Please confirm.", false),
        (question, true),
        (
            "Only the current value is available. Please specify the earlier comparison baseline.",
            true,
        ),
        (
            "Please confirm whether a lower or higher value means improvement.",
            true,
        ),
        (
            "Please clarify the comparison baseline.\n```sql\nSELECT id FROM public.items",
            false,
        ),
    ] {
        let mut passes = vec![];
        let mut phases = vec![];
        let result = run(
            request(&connection.session_id),
            Some(&service),
            &Cancellation::default(),
            |pass, _, _| {
                passes.push(pass);
                ready(Ok(match pass {
                    ChatPass::Inspect => inspected("Find the requested members."),
                    ChatPass::Compose => "```sql\nSELECT id FROM public.items\n```".into(),
                    ChatPass::Review => reviewed.into(),
                    _ => {
                        panic!("Incomplete review must not trigger a repair or database validation")
                    }
                }))
            },
            |phase, _| phases.push(phase),
        )
        .await;
        assert_eq!(
            passes,
            [ChatPass::Inspect, ChatPass::Compose, ChatPass::Review]
        );
        assert!(!phases.contains(&ChatPhase::Validate));
        if clarification {
            let response = result.unwrap();
            assert_eq!(response.text, reviewed);
            assert!(
                response.sql.is_none()
                    && !response.validated
                    && response.validation_error.is_none()
            );
        } else {
            assert!(
                result
                    .err()
                    .unwrap()
                    .message
                    .contains("AI review returned incomplete or conflicting SQL")
            );
        }
    }
    let rows = service
        .execute("SELECT id, current_rank FROM public.items".into())
        .await
        .unwrap();
    assert_eq!(rows.statements[0].rows, vec![vec![json!("1"), json!("20")]]);
}

#[tokio::test]
async fn canceled_or_replaced_session_review_never_reaches_validation() {
    let (fixture, service) = PostgresFixture::start().await;
    service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute("CREATE TABLE public.items (id integer)".into())
        .await
        .unwrap();
    for replace in [false, true] {
        let connection = service.connect(fixture.config.clone()).await.unwrap();
        let mut passes = vec![];
        let mut phases = vec![];
        let error = run(
            request(&connection.session_id),
            Some(&service),
            &Cancellation::default(),
            |pass, _, _| {
                passes.push(pass);
                let service = &service;
                let config = fixture.config.clone();
                async move {
                    match pass {
                        ChatPass::Inspect => Ok(inspected("Select public.items.id.")),
                        ChatPass::Compose => Ok("```sql\nSELECT id FROM public.items\n```".into()),
                        ChatPass::Review if replace => {
                            service.connect(config).await.unwrap();
                            Ok("```sql\nSELECT id FROM public.items\n```".into())
                        }
                        ChatPass::Review => Err("Operation canceled.".into()),
                        _ => panic!("Canceled or stale review must stop immediately"),
                    }
                }
            },
            |phase, _| phases.push(phase),
        )
        .await
        .err()
        .unwrap();
        assert!(error.message.contains(if replace {
            "connection changed"
        } else {
            "canceled"
        }));
        assert_eq!(
            passes,
            [ChatPass::Inspect, ChatPass::Compose, ChatPass::Review]
        );
        assert!(!phases.contains(&ChatPhase::Validate));
    }
}
