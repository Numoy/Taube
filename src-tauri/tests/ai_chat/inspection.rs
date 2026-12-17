use super::*;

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
async fn stalled_comparison_search_asks_about_direction_and_only_suggests_unambiguous_baselines() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    for (ddl, baseline) in [
        (
            "CREATE TABLE scores (id integer PRIMARY KEY, general_rank integer)",
            None,
        ),
        (
            "ALTER TABLE scores ADD COLUMN before_match_general_rank integer",
            Some("before_match_general_rank"),
        ),
        (
            "ALTER TABLE scores ADD COLUMN prior_general_rank integer",
            None,
        ),
    ] {
        service.execute(ddl.into()).await.unwrap();
        let response = run(
            request(&connection.session_id),
            Some(&service),
            &Cancellation::default(),
            |pass, _, _| {
                assert_eq!(pass, ChatPass::Inspect);
                ready(Ok(json!({"action":"search","terms":["rank"]}).to_string()))
            },
            |_, _| {},
        )
        .await
        .unwrap();
        assert!(response.schema_inspected && !response.validated && response.sql.is_none());
        assert!(response.text.contains("higher or lower"));
        assert_eq!(
            response.text.contains("before_match_general_rank"),
            baseline.is_some()
        );
        assert!(!response.text.contains("prior_general_rank"));
    }
    let mut input = request(&connection.session_id);
    input.messages[0]
        .content
        .push_str(" Higher values are better. Compare against prior_general_rank.");
    let response = run(
        input,
        Some(&service),
        &Cancellation::default(),
        |pass, _, _| {
            ready(Ok(match pass {
                ChatPass::Inspect => json!({"action":"search","terms":["rank"]}).to_string(),
                ChatPass::Compose => "Use the prior rank as the baseline.".to_owned(),
                _ => panic!("Unexpected pass: {pass:?}"),
            }))
        },
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(response.text.contains("Use the prior rank"));
}
