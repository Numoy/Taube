use super::*;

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
    let mut pattern = String::new();
    let mut passes = vec![];
    let mut phases = vec![];
    let response = run(input, Some(&service), &Cancellation::default(), |pass, prompt, _| {
        passes.push(pass);
        ready(Ok(match pass {
            ChatPass::Inspect => json!({"action":"clarify","question":"Unchecked claim: no historical columns exist."}).to_string(),
            ChatPass::Compose => {
                assert!(!prompt.contains("Unchecked claim"));
                assert!(definitions(&prompt).contains("recorded_at"));
                pattern = prompt.split_once("<comparison-pattern>\n").unwrap().1.split_once("\n</comparison-pattern>").unwrap().0.to_owned();
                assert!(prompt.contains("newest = 1, previous = 2"));
                assert!(prompt.contains("earlier - later"));
                format!("Misleading draft explanation must not reach review.\n```sql\n{candidate}\n```")
            }
            ChatPass::Review => {
                assert!(prompt.contains(&format!("<candidate-sql>\n{candidate}\n</candidate-sql>")));
                assert!(!prompt.contains("Misleading draft explanation"));
                assert!(!prompt.contains("Unchecked claim"));
                assert!(prompt.contains("latest two observations per member"));
                assert!(definitions(&prompt).contains("recorded_at"));
                assert!(prompt.contains("newest = 1, previous = 2"));
                assert!(prompt.contains("earlier - later"));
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
    let sample = pattern.replace("SELECT e.*, r.gain", "SELECT e.name")
        + " AND r.gain >= 10 ORDER BY e.name";
    let sample_rows = service.execute(sample).await.unwrap();
    let rows = service.execute(response.sql.unwrap()).await.unwrap();
    service.execute("ROLLBACK".into()).await.unwrap();
    assert_eq!(
        rows.statements[0].rows,
        vec![vec![json!("Ada")], vec![json!("Dorothy")]]
    );
    assert_eq!(sample_rows.statements[0].rows, rows.statements[0].rows);
    let unchanged = service
        .execute("SELECT count(*) FROM public.observations".into())
        .await
        .unwrap();
    assert_eq!(unchanged.statements[0].rows, vec![vec![json!("9")]]);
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

#[tokio::test]
async fn comparison_guidance_uses_actual_shared_keys_before_ranking_events() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE members (id int PRIMARY KEY, score int);
        CREATE TABLE exercises (id int PRIMARY KEY, owner int REFERENCES members, baseline int);
        CREATE TABLE events (exercise int REFERENCES exercises, actor int REFERENCES members, completed date);
        INSERT INTO members VALUES(1,30),(2,40);
        INSERT INTO exercises VALUES (10,1,20),(11,1,29),(12,2,39);
        INSERT INTO events VALUES(10,1,'2026-01-01'),(11,2,'2026-02-01'),(12,2,'2026-03-01')".into()).await.unwrap();
    let mut input = request(&connection.session_id);
    input.messages[0].content = "Show each member whose score improved by at least 10 since their latest exercise with a matching event for the same member. Higher is better.".into();
    let query = "WITH latest AS (SELECT DISTINCT ON (owner) owner,baseline FROM exercises x JOIN events e ON e.exercise=x.id AND e.actor=x.owner ORDER BY owner,completed DESC) SELECT id FROM members JOIN latest ON id=owner WHERE score-baseline>=10";
    let response = run(
        input,
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, _| {
            ready(Ok(match pass {
                ChatPass::Inspect => inspected("Use exercises and events for each member."),
                ChatPass::Compose | ChatPass::Review => {
                    assert!(
                        prompt.contains(r#""also_match":[["actor"],["owner"]]"#),
                        "{prompt}"
                    );
                    assert!(prompt.contains("later - earlier"));
                    format!("```sql\n{query}\n```")
                }
                _ => panic!("No other passes are needed"),
            }))
        },
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(response.validated);
    assert_eq!(
        service
            .execute(response.sql.unwrap())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("1")]]
    );
}
