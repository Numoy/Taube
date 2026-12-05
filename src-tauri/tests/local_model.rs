#[allow(dead_code)]
mod support;

use fieldwork_lib::assistant::{AssistantMode, QueryRequest, catalog, infer_fixture, verify_model};
use std::path::PathBuf;
use std::time::Instant;
use support::PostgresFixture;

static MODEL_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tokio::test]
#[ignore = "requires an explicitly selected, downloaded model; uses only synthetic PostgreSQL"]
async fn real_local_chat_reads_actual_schema_and_follows_up_on_a_current_value_query() {
    use fieldwork_lib::ai::chat::run;
    use fieldwork_lib::ai::{ChatMessage, ChatRequest, MessageRole, infer_chat_pass_fixture};
    use fieldwork_lib::assistant::Cancellation;

    let _runtime = ModelRuntime::new().await;
    let path = PathBuf::from(std::env::var_os("BIRDSQL_TEST_LOCAL_MODEL").unwrap());
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE public.\"User\" (id integer PRIMARY KEY, name text NOT NULL, \"generalRank\" integer NOT NULL); INSERT INTO public.\"User\" VALUES (1,'Ada',20),(2,'Grace',39),(3,'Linus',31),(4,'Dorothy',39);".into()).await.unwrap();
    let mut request = ChatRequest {
        previous_relations: vec![],
        pinned_relations: vec![],
        messages: vec![],
        current_sql: "SELECT * FROM public.\"UserRankHistory\"".into(),
        selected_sql: false,
        error_context: None,
        plan_context: None,
        tables: vec![],
        foreign_keys: vec![],
        search_path: vec![],
        connection_id: Some(connection.session_id.clone()),
    };
    let started = Instant::now();
    for (question, expected) in [
        (
            "Select the name and current general rank of users whose current general rank is less than 30. Sort by name alphabetically.",
            Some(vec![vec![
                serde_json::json!("Ada"),
                serde_json::json!("20"),
            ]]),
        ),
        (
            "Change the threshold to 40 and return only names, alphabetically.",
            Some(vec![
                vec![serde_json::json!("Ada")],
                vec![serde_json::json!("Dorothy")],
                vec![serde_json::json!("Grace")],
                vec![serde_json::json!("Linus")],
            ]),
        ),
        (
            "Which exact column did you use for that threshold? Explain briefly in words.",
            None,
        ),
    ] {
        let history = request.messages.clone();
        request.messages.push(ChatMessage {
            role: MessageRole::User,
            content: question.into(),
        });
        let answer = run(
            request.clone(),
            Some(&service),
            &Cancellation::default(),
            |pass, prompt, started| {
                let response = infer_chat_pass_fixture(&path, pass, &prompt, &history, started);
                if let Ok(text) = &response {
                    eprintln!("Actual current-value chat {question} {pass:?}: {text}");
                }
                std::future::ready(response)
            },
            |_, _| {},
        )
        .await
        .unwrap();
        assert!(answer.schema_inspected);
        assert_eq!(answer.catalog_table_count, Some(1));
        assert_eq!(answer.context_tables[0].name, "User");
        let Some(expected) = expected else {
            assert!(answer.sql.is_none(), "{}", answer.text);
            assert!(answer.text.contains("generalRank"), "{}", answer.text);
            assert!(!answer.text.contains("UserRankHistory"), "{}", answer.text);
            continue;
        };
        assert!(
            answer.validated,
            "{}; {:?}",
            answer.text, answer.validation_error
        );
        let sql = answer.sql.unwrap();
        assert!(!sql.contains("UserRankHistory"), "{sql}");
        service
            .execute("BEGIN READ ONLY; SET LOCAL statement_timeout = '3s'".into())
            .await
            .unwrap();
        let result = service.execute(sql).await.unwrap();
        service.execute("ROLLBACK".into()).await.unwrap();
        assert_eq!(result.statements.last().unwrap().rows, expected);
        request.previous_relations = answer
            .context_tables
            .iter()
            .take(8)
            .map(|table| fieldwork_lib::database::CatalogRelation {
                schema: table.schema.clone(),
                name: table.name.clone(),
            })
            .collect();
        request.messages.push(ChatMessage {
            role: MessageRole::Assistant,
            content: answer.text,
        });
    }
    let unchanged = service
        .execute("SELECT count(*) FROM public.\"User\"".into())
        .await
        .unwrap();
    assert_eq!(
        unchanged.statements[0].rows,
        vec![vec![serde_json::json!("4")]]
    );
    eprintln!(
        "Live catalog current-value query and follow-up completed in {} ms",
        started.elapsed().as_millis()
    );
}

#[tokio::test]
#[ignore = "requires an explicitly selected, downloaded model; uses only synthetic PostgreSQL"]
async fn real_local_chat_inspects_rank_history_and_clarifies_a_missing_baseline() {
    use fieldwork_lib::ai::chat::run;
    use fieldwork_lib::ai::{ChatMessage, ChatRequest, MessageRole, infer_chat_pass_fixture};
    use fieldwork_lib::assistant::Cancellation;

    let _runtime = ModelRuntime::new().await;
    let path = PathBuf::from(std::env::var_os("BIRDSQL_TEST_LOCAL_MODEL").unwrap());
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE public.\"User\" (id integer PRIMARY KEY, name text NOT NULL, \"generalRank\" integer NOT NULL); INSERT INTO public.\"User\" VALUES (1,'Ada',20),(2,'Grace',39),(3,'Linus',31),(4,'Dorothy',39),(5,'Barbara',30),(6,'Edsger',31),(7,'Donald',99);".into()).await.unwrap();
    let mut request = ChatRequest {
        previous_relations: vec![],
        pinned_relations: vec![],
        messages: vec![ChatMessage {
            role: MessageRole::User,
            content: "Find users that improve general rank by 10.".into(),
        }],
        current_sql: String::new(),
        selected_sql: false,
        error_context: None,
        plan_context: None,
        tables: vec![],
        foreign_keys: vec![],
        search_path: vec![],
        connection_id: Some(connection.session_id.clone()),
    };
    let history = request.messages[..request.messages.len() - 1].to_vec();
    let started = Instant::now();
    let clarification = run(
        request.clone(),
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, started| {
            if matches!(
                pass,
                fieldwork_lib::ai::chat::ChatPass::Generate
                    | fieldwork_lib::ai::chat::ChatPass::Compose
            ) {
                let definitions = prompt
                    .split_once("<schema-definitions>\n")
                    .unwrap()
                    .1
                    .split_once("\n</schema-definitions>")
                    .unwrap()
                    .0;
                assert!(definitions.contains("CREATE TABLE \"public\".\"User\""));
                assert!(definitions.contains("\"generalRank\" integer"));
                eprintln!("Actual generation definitions: {definitions}");
            }
            let response = infer_chat_pass_fixture(&path, pass, &prompt, &history, started);
            if let Ok(text) = &response {
                eprintln!("Missing baseline {pass:?}: {text}");
            }
            std::future::ready(response)
        },
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(clarification.schema_inspected);
    assert_eq!(clarification.catalog_table_count, Some(1));
    assert!(clarification.sql.is_none(), "{}", clarification.text);
    let explanation = clarification.text.to_lowercase();
    assert!(
        [
            "histor", "previous", "baseline", "earlier", "interval", "lower", "higher"
        ]
        .iter()
        .any(|word| explanation.contains(word)),
        "{}",
        clarification.text
    );
    assert!(
        !explanation.contains("paste")
            && !explanation.contains("provide the schema")
            && !explanation.contains("provide a table")
            && !explanation.contains("provide the table")
            && !explanation.contains("provide a view")
            && !explanation.contains("provide the view")
            && !explanation.contains("name of the table")
            && !explanation.contains("columns in the")
            && !explanation.contains("column names"),
        "{}",
        clarification.text
    );
    eprintln!(
        "Live catalog clarification completed in {} ms",
        started.elapsed().as_millis()
    );
    let noise = (0..28)
        .map(|id| format!("CREATE TABLE public.archive_{id:02} (id integer, event_name text); "))
        .collect::<String>();
    service.execute(format!("{noise} CREATE TABLE public.\"RankSnapshot\" (\"userId\" integer NOT NULL REFERENCES public.\"User\"(id), \"recordedAt\" timestamp NOT NULL, \"generalRank\" integer NOT NULL, PRIMARY KEY (\"userId\", \"recordedAt\")); INSERT INTO public.\"RankSnapshot\" VALUES (1,'2025-01-01',100),(1,'2025-02-01',30),(1,'2025-03-01',20),(2,'2025-01-01',10),(2,'2025-02-01',30),(2,'2025-03-01',39),(3,'2025-02-01',1000),(3,'2025-02-15',40),(3,'2025-03-15',31),(4,'2025-01-01',500),(4,'2025-02-01',50),(4,'2025-03-01',39),(5,'2025-01-01',10),(5,'2025-02-01',20),(5,'2025-03-01',30),(6,'2025-01-01',10),(6,'2025-02-01',20),(6,'2025-03-01',31),(7,'2025-01-01',1),(7,'2025-02-01',100),(7,'2025-03-01',99);")).await.unwrap();
    request.messages.push(ChatMessage {
        role: MessageRole::Assistant,
        content: clarification.text,
    });
    request.messages.push(ChatMessage { role: MessageRole::User, content: "Compare the latest two recorded snapshots for each user. Lower numeric ranks are better. Find those whose rank improved by at least 10 places. Return only their names, alphabetically.".into() });
    request.messages.push(ChatMessage {
        role: MessageRole::Assistant,
        content: "I will compare those two snapshots for each user and prepare a SELECT query."
            .into(),
    });
    request.messages.push(ChatMessage {
        role: MessageRole::User,
        content: "Do that.".into(),
    });
    let started = Instant::now();
    let history = request.messages[..request.messages.len() - 1].to_vec();
    let answer = run(
        request.clone(),
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, started| {
            if matches!(
                pass,
                fieldwork_lib::ai::chat::ChatPass::Generate
                    | fieldwork_lib::ai::chat::ChatPass::Compose
            ) {
                let definitions = prompt
                    .split_once("<schema-definitions>\n")
                    .unwrap()
                    .1
                    .split_once("\n</schema-definitions>")
                    .unwrap()
                    .0;
                assert!(definitions.contains("CREATE TABLE \"public\".\"User\""));
                assert!(definitions.contains("\"generalRank\" integer"));
                eprintln!("Actual generation definitions: {definitions}");
            }
            let response = infer_chat_pass_fixture(&path, pass, &prompt, &history, started);
            if let Ok(text) = &response {
                eprintln!("Live rank history {pass:?}: {text}");
            }
            std::future::ready(response)
        },
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(
        answer.schema_inspected && answer.validated,
        "{}; {:?}",
        answer.text,
        answer.validation_error
    );
    assert_eq!(answer.catalog_table_count, Some(30));
    assert!(
        answer
            .context_tables
            .iter()
            .any(|table| table.name == "User")
    );
    assert!(
        answer
            .context_tables
            .iter()
            .any(|table| table.name == "RankSnapshot")
    );
    let sql = answer.sql.unwrap();
    assert!(
        !sql.to_uppercase().contains("UPDATE ")
            && !sql.to_uppercase().contains("DELETE ")
            && !sql.to_uppercase().contains("INSERT "),
        "{sql}"
    );
    service
        .execute("BEGIN READ ONLY; SET LOCAL statement_timeout = '3s'".into())
        .await
        .unwrap();
    let result = service.execute(sql).await.unwrap();
    service.execute("ROLLBACK".into()).await.unwrap();
    assert_eq!(
        result.statements.last().unwrap().rows,
        vec![
            vec![serde_json::json!("Ada")],
            vec![serde_json::json!("Dorothy")]
        ]
    );
    request.messages.push(ChatMessage {
        role: MessageRole::Assistant,
        content: answer.text,
    });
    request.messages.push(ChatMessage { role: MessageRole::User, content: "Raise the minimum improvement to 11 places. Keep the same latest-two comparison and return only names.".into() });
    let history = request.messages[..request.messages.len() - 1].to_vec();
    let followup = run(
        request,
        Some(&service),
        &Cancellation::default(),
        |pass, prompt, started| {
            let response = infer_chat_pass_fixture(&path, pass, &prompt, &history, started);
            if let Ok(text) = &response {
                eprintln!("Validated rank follow-up {pass:?}: {text}");
            }
            std::future::ready(response)
        },
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(
        followup.validated,
        "{}; {:?}",
        followup.text, followup.validation_error
    );
    service
        .execute("BEGIN READ ONLY; SET LOCAL statement_timeout = '3s'".into())
        .await
        .unwrap();
    let result = service.execute(followup.sql.unwrap()).await.unwrap();
    service.execute("ROLLBACK".into()).await.unwrap();
    assert_eq!(
        result.statements.last().unwrap().rows,
        vec![vec![serde_json::json!("Dorothy")]]
    );
    let unchanged = service.execute("SELECT id, \"generalRank\" FROM public.\"User\" ORDER BY id; SELECT count(*) FROM public.\"RankSnapshot\"".into()).await.unwrap();
    assert_eq!(unchanged.statements[0].rows.len(), 7);
    assert_eq!(
        unchanged.statements[0].rows[0],
        vec![serde_json::json!("1"), serde_json::json!("20")]
    );
    assert_eq!(
        unchanged.statements[1].rows,
        vec![vec![serde_json::json!("21")]]
    );
    eprintln!(
        "Live catalog rank query completed in {} ms",
        started.elapsed().as_millis()
    );
}

struct ModelRuntime {
    _guard: tokio::sync::MutexGuard<'static, ()>,
}

impl ModelRuntime {
    async fn new() -> Self {
        Self {
            _guard: MODEL_TEST_LOCK.lock().await,
        }
    }
}

impl Drop for ModelRuntime {
    fn drop(&mut self) {
        fieldwork_lib::ai::release_local_model();
    }
}

#[tokio::test]
#[ignore = "requires an explicitly selected, downloaded model; uses only synthetic PostgreSQL"]
async fn real_local_model_explains_modifies_and_fixes_captured_sql() {
    let _runtime = ModelRuntime::new().await;
    let path = PathBuf::from(std::env::var_os("BIRDSQL_TEST_LOCAL_MODEL").unwrap());
    let model_id = std::env::var("BIRDSQL_TEST_LOCAL_MODEL_ID").unwrap();
    let model = catalog()
        .into_iter()
        .find(|model| model.id == model_id)
        .unwrap();
    verify_model(&path, &model, || false).unwrap();
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE public.customers (id integer PRIMARY KEY, display_name text NOT NULL); INSERT INTO public.customers VALUES (1, 'Ada'), (2, 'Grace');".into()).await.unwrap();
    let schema = service.schema().await.unwrap();
    let mut request = QueryRequest {
        automatic: false,
        prompt: "Explain what this SQL returns and how ordering affects the selected row.".into(),
        tables: schema.tables.clone(),
        foreign_keys: schema.foreign_keys.clone(),
        current_sql: Some(
            "SELECT display_name FROM public.customers ORDER BY display_name LIMIT 1;".into(),
        ),
        connection_id: None,
        search_path: schema.search_path.clone(),
        mode: AssistantMode::Explain,
        error_context: None,
    };
    let (explanation, _) = infer_fixture(&path, &request).unwrap();
    assert!(explanation.len() > 30 && explanation.to_lowercase().contains("customer"));
    assert!(
        !explanation
            .trim_start()
            .to_uppercase()
            .starts_with("SELECT ")
    );
    for (mode, prompt, sql, diagnostic) in [
        (
            AssistantMode::Modify,
            "Change the draft to sort customers by display_name alphabetically and return only the first customer's display_name. Preserve the table.",
            "SELECT display_name FROM public.customers;",
            None,
        ),
        (
            AssistantMode::Fix,
            "Fix the missing column using the provided schema. Return display_name sorted alphabetically and only the first row.",
            "SELECT full_name FROM public.customers ORDER BY full_name LIMIT 1;",
            Some("SQLSTATE 42703\nColumn [quoted value omitted] does not exist"),
        ),
    ] {
        request.mode = mode;
        request.prompt = prompt.into();
        request.current_sql = Some(sql.into());
        request.error_context = diagnostic.map(String::from);
        let (sql, _) = infer_fixture(&path, &request).unwrap();
        service
            .validate_query(&connection.session_id, &schema.search_path, &sql)
            .await
            .unwrap_or_else(|error| panic!("{mode:?} failed validation: {error:?}"));
        service
            .execute("BEGIN READ ONLY; SET LOCAL statement_timeout = '3s';".into())
            .await
            .unwrap();
        let result = service.execute(sql).await.unwrap();
        service.execute("ROLLBACK;".into()).await.unwrap();
        let rows = &result.statements.last().unwrap().rows;
        assert_eq!(rows, &vec![vec![serde_json::json!("Ada")]], "{mode:?}");
    }
    service.disconnect().await.unwrap();
}

#[tokio::test]
#[ignore = "requires an explicitly selected, downloaded model; uses only synthetic PostgreSQL"]
async fn real_local_model_reports_missing_context_without_sending_comments_to_postgres() {
    let _runtime = ModelRuntime::new().await;
    let path = PathBuf::from(std::env::var_os("BIRDSQL_TEST_LOCAL_MODEL").unwrap());
    let model_id = std::env::var("BIRDSQL_TEST_LOCAL_MODEL_ID").unwrap();
    let model = catalog()
        .into_iter()
        .find(|model| model.id == model_id)
        .unwrap();
    verify_model(&path, &model, || false).unwrap();
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute(
            "CREATE TABLE public.customers (id integer PRIMARY KEY, display_name text NOT NULL)"
                .into(),
        )
        .await
        .unwrap();
    let schema = service.schema().await.unwrap();
    let request = QueryRequest {
            mode: AssistantMode::Generate,
            error_context: None,
        automatic: true,
        prompt: "Create a new application user. The provided schema has no users table, and no username or other values have been supplied.".into(),
        tables: schema.tables,
        foreign_keys: schema.foreign_keys,
        current_sql: None,
        connection_id: None,
        search_path: schema.search_path.clone(),
    };
    match infer_fixture(&path, &request) {
        Ok((sql, _)) => {
            let validation = service
                .validate_query(&connection.session_id, &schema.search_path, &sql)
                .await;
            panic!(
                "Expected an actionable missing-context response, got {sql:?}; validation: {validation:?}"
            );
        }
        Err(message) => assert!(
            message.contains("clarify") || message.contains("context"),
            "{message}"
        ),
    }
    service.disconnect().await.unwrap();
}

#[tokio::test]
#[ignore = "requires an explicitly selected, downloaded model; uses only synthetic PostgreSQL"]
async fn real_local_model_builds_queries_that_match_the_fixture_schema_and_results() {
    let _runtime = ModelRuntime::new().await;
    let path = PathBuf::from(std::env::var_os("BIRDSQL_TEST_LOCAL_MODEL").unwrap());
    let model_id = std::env::var("BIRDSQL_TEST_LOCAL_MODEL_ID").unwrap();
    let model = catalog()
        .into_iter()
        .find(|model| model.id == model_id)
        .unwrap();
    verify_model(&path, &model, || false).unwrap();
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE public.customers (id integer PRIMARY KEY, display_name text NOT NULL); CREATE TABLE public.orders (id integer PRIMARY KEY, customer_id integer NOT NULL REFERENCES public.customers(id), total numeric NOT NULL); INSERT INTO public.customers VALUES (1, 'Ada'), (2, 'Grace'); INSERT INTO public.orders VALUES (1, 1, 20), (2, 1, 15);".into()).await.unwrap();
    let schema = service.schema().await.unwrap();
    for (task, expected, draft) in [
        (
            "List customer display names and the sum of their order totals, highest total first. Only include customers who have orders. Return just the name and total.",
            "Ada",
            None,
        ),
        (
            "List customers with no orders. Return only their display_name.",
            "Grace",
            None,
        ),
        (
            "Change the draft to select the customer named Ada instead. Return only display_name.",
            "Ada",
            Some("SELECT display_name FROM public.customers WHERE id = 999;"),
        ),
        (
            "Fix the draft's invented column names using the supplied schema. List customer display names and the sum of order totals, highest first. Only include customers with orders. Return just the name and total.",
            "Ada",
            Some(
                "SELECT c.full_name, SUM(o.amount) FROM public.customers c JOIN public.orders o ON o.user_id = c.id GROUP BY c.full_name;",
            ),
        ),
    ] {
        let request = QueryRequest {
            mode: AssistantMode::Generate,
            error_context: None,
            automatic: false,
            prompt: task.into(),
            tables: schema.tables.clone(),
            foreign_keys: schema.foreign_keys.clone(),
            current_sql: draft.map(String::from),
            connection_id: None,
            search_path: schema.search_path.clone(),
        };
        let started = Instant::now();
        let (sql, _) = infer_fixture(&path, &request).unwrap();
        println!("{} ({:?})\n{}", model.id, started.elapsed(), sql);
        service
            .validate_query(&connection.session_id, &schema.search_path, &sql)
            .await
            .unwrap_or_else(|error| panic!("Generated SQL failed validation: {error:?}\n{sql}"));
        service
            .execute("BEGIN READ ONLY; SET LOCAL statement_timeout = '3s';".into())
            .await
            .unwrap();
        let result = service.execute(sql.clone()).await.unwrap_or_else(|error| {
            panic!("Generated SQL failed against the synthetic fixture: {error:?}\n{sql}")
        });
        service.execute("ROLLBACK;".into()).await.unwrap();
        let rows = &result.statements.last().unwrap().rows;
        assert_eq!(
            rows.len(),
            1,
            "Generated query must match fixture rows: {sql}"
        );
        assert!(
            rows[0].iter().any(|value| value.as_str() == Some(expected)),
            "Wrong fixture result: {sql}"
        );
        if draft.is_none() && expected == "Ada" {
            assert!(
                rows[0].iter().any(|value| value
                    .as_str()
                    .and_then(|value| value.parse::<f64>().ok())
                    == Some(35.0)),
                "Wrong order total: {sql}"
            );
        }
    }
    service.disconnect().await.unwrap();
}

#[tokio::test]
#[ignore = "requires an explicitly selected, downloaded model; uses only synthetic PostgreSQL"]
async fn real_local_model_discovers_relevant_schema_among_unrelated_and_ambiguous_tables() {
    let _runtime = ModelRuntime::new().await;
    let path = PathBuf::from(std::env::var_os("BIRDSQL_TEST_LOCAL_MODEL").unwrap());
    let model_id = std::env::var("BIRDSQL_TEST_LOCAL_MODEL_ID").unwrap();
    let model = catalog()
        .into_iter()
        .find(|model| model.id == model_id)
        .unwrap();
    verify_model(&path, &model, || false).unwrap();
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    let distractors = (0..80).map(|id| format!("CREATE TABLE public.archive_{id:03} (id integer, recorded_at timestamp, actor_key text, event_type text, payload jsonb); ")).collect::<String>();
    service.execute(format!("{distractors} CREATE SCHEMA audit; CREATE TABLE audit.customers (id integer, event_id integer); CREATE TABLE audit.orders (id integer, event_id integer); CREATE TABLE public.customers (id integer PRIMARY KEY, display_name text NOT NULL); CREATE TABLE public.orders (id integer PRIMARY KEY, customer_id integer NOT NULL REFERENCES public.customers(id), total numeric NOT NULL); INSERT INTO public.customers VALUES (1, 'Ada'), (2, 'Grace'); INSERT INTO public.orders VALUES (1, 1, 20), (2, 1, 15);")).await.unwrap();
    let schema = service.schema().await.unwrap();
    let request = QueryRequest { mode: AssistantMode::Generate, error_context: None, automatic: true, prompt: "Which buyers spent the most? Return the buyer's display name and the sum of purchase totals, highest first. Include only buyers who placed purchases. Return just the name and total.".into(), tables: schema.tables, foreign_keys: schema.foreign_keys, current_sql: None, connection_id: None, search_path: vec!["public".into()] };
    let started = Instant::now();
    let (sql, context) = infer_fixture(&path, &request).unwrap();
    println!(
        "Automatic discovery ({:?})\nTables: {:?}\n{sql}",
        started.elapsed(),
        context
            .iter()
            .map(|table| format!("{}.{}", table.schema, table.name))
            .collect::<Vec<_>>()
    );
    assert_eq!(context.len(), 2);
    assert!(context.iter().all(|table| table.schema == "public"));
    assert!(context.iter().any(|table| table.name == "customers"));
    assert!(context.iter().any(|table| table.name == "orders"));
    service
        .validate_query(&connection.session_id, &["public".into()], &sql)
        .await
        .unwrap();
    service
        .execute("BEGIN READ ONLY; SET LOCAL statement_timeout = '3s'".into())
        .await
        .unwrap();
    let result = service.execute(sql).await.unwrap();
    service.execute("ROLLBACK".into()).await.unwrap();
    let rows = &result.statements.last().unwrap().rows;
    assert_eq!(rows.len(), 1);
    assert!(rows[0].iter().any(|value| value.as_str() == Some("Ada")));
    assert!(
        rows[0]
            .iter()
            .any(|value| value.as_str().and_then(|value| value.parse::<f64>().ok()) == Some(35.0))
    );
    service.disconnect().await.unwrap();
}

#[tokio::test]
#[ignore = "requires an explicitly selected downloaded model; uses only synthetic PostgreSQL"]
async fn real_local_model_completes_at_cursor_and_follows_up_in_chat() {
    let _runtime = ModelRuntime::new().await;
    use fieldwork_lib::ai::{
        ChatMessage, ChatRequest, InlineRequest, MessageRole, infer_chat_fixture,
        infer_inline_fixture,
    };
    let path = PathBuf::from(std::env::var_os("BIRDSQL_TEST_LOCAL_MODEL").unwrap());
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE public.customers (id integer PRIMARY KEY, display_name text NOT NULL); INSERT INTO public.customers VALUES (1, 'Ada'), (2, 'Grace');".into()).await.unwrap();
    let schema = service.schema().await.unwrap();
    let mut request = InlineRequest {
        prefix: "-- Show each customer's display name\nSELECT c.".into(),
        suffix: " FROM public.customers c ORDER BY c.id;".into(),
        tables: schema.tables.clone(),
        foreign_keys: schema.foreign_keys.clone(),
        search_path: schema.search_path.clone(),
        connection_id: None,
    };
    let cold_started = Instant::now();
    let (raw, completion) = infer_inline_fixture(&path, &request).unwrap();
    let completion = completion.expect("a useful column completion");
    let cold_ms = cold_started.elapsed().as_millis();
    eprintln!("Cold inline: {cold_ms} ms, {completion:?}; raw {raw:?}");
    let sql = format!("{}{}{}", request.prefix, completion, request.suffix);
    service
        .validate_query(&connection.session_id, &schema.search_path, &sql)
        .await
        .unwrap_or_else(|error| panic!("Column completion failed: {completion:?}, {error:?}"));
    let rows = service
        .execute(sql)
        .await
        .unwrap()
        .statements
        .remove(0)
        .rows;
    assert_eq!(
        rows,
        vec![
            vec![serde_json::json!("Ada")],
            vec![serde_json::json!("Grace")]
        ]
    );
    request.prefix = "-- Return customers whose numeric id is greater than one\nSELECT display_name FROM public.customers WHERE id ".into();
    request.suffix = " ORDER BY id;".into();
    let warm_started = Instant::now();
    let (raw, completion) = infer_inline_fixture(&path, &request).unwrap();
    let completion = completion.expect("a useful filter completion");
    let warm_ms = warm_started.elapsed().as_millis();
    eprintln!("Warm inline: {warm_ms} ms, {completion:?}; raw {raw:?}");
    let sql = format!("{}{}{}", request.prefix, completion, request.suffix);
    service
        .validate_query(&connection.session_id, &schema.search_path, &sql)
        .await
        .unwrap_or_else(|error| panic!("Filter completion failed: {completion:?}, {error:?}"));
    let rows = service
        .execute(sql)
        .await
        .unwrap()
        .statements
        .remove(0)
        .rows;
    assert_eq!(rows, vec![vec![serde_json::json!("Grace")]]);
    service.execute("CREATE TABLE public.orders (id integer PRIMARY KEY, customer_id integer REFERENCES public.customers(id), amount integer NOT NULL); INSERT INTO public.orders VALUES (10, 1, 35), (11, 2, 10);".into()).await.unwrap();
    let schema = service.schema().await.unwrap();
    request.tables = schema.tables.clone();
    request.foreign_keys = schema.foreign_keys.clone();
    for (label, prefix, suffix, expected) in [
        (
            "foreign key join",
            "SELECT c.display_name, o.amount FROM public.customers c JOIN public.orders o ON ",
            " ORDER BY o.id;",
            vec![
                vec![serde_json::json!("Ada"), serde_json::json!("35")],
                vec![serde_json::json!("Grace"), serde_json::json!("10")],
            ],
        ),
        (
            "CTE alias",
            "-- Show the selected customer's display name\nWITH chosen AS (SELECT id, display_name FROM public.customers WHERE id = 1) SELECT c.",
            " FROM chosen c;",
            vec![vec![serde_json::json!("Ada")]],
        ),
    ] {
        request.prefix = prefix.into();
        request.suffix = suffix.into();
        let started = Instant::now();
        let (raw, completion) = infer_inline_fixture(&path, &request).unwrap();
        let completion = completion.unwrap_or_else(|| panic!("Expected {label} completion"));
        eprintln!(
            "Warm {label}: {} ms, {completion:?}; raw {raw:?}",
            started.elapsed().as_millis()
        );
        let sql = format!("{}{}{}", request.prefix, completion, request.suffix);
        service
            .validate_query(&connection.session_id, &schema.search_path, &sql)
            .await
            .unwrap_or_else(|error| panic!("{label} completion failed: {completion:?}, {error:?}"));
        let rows = service
            .execute(sql)
            .await
            .unwrap()
            .statements
            .remove(0)
            .rows;
        assert_eq!(rows, expected, "{label}: {completion}");
    }
    service.execute("CREATE TABLE public.session_review (id integer PRIMARY KEY, note text NOT NULL); INSERT INTO public.session_review VALUES (1, 'first'), (2, 'second');".into()).await.unwrap();
    let native_schema = service.schema().await.unwrap();
    let native_request = InlineRequest {
        prefix: "-- Return rows whose numeric id is greater than one.\nSELECT note FROM public.session_review WHERE id ".into(),
        suffix: String::new(),
        tables: native_schema.tables.into_iter().filter(|table| table.schema == "public" && table.name == "session_review").collect(),
        foreign_keys: vec![],
        search_path: schema.search_path.clone(),
        connection_id: None,
    };
    let (raw, completion) = infer_inline_fixture(&path, &native_request).unwrap();
    assert!(
        !raw.trim().is_empty(),
        "The native acceptance probe returned no model output"
    );
    if let Some(completion) = completion {
        let sql = format!("{}{completion}", native_request.prefix);
        service
            .validate_query(&connection.session_id, &schema.search_path, &sql)
            .await
            .unwrap();
        let rows = service
            .execute(sql)
            .await
            .unwrap()
            .statements
            .remove(0)
            .rows;
        assert_eq!(rows, vec![vec![serde_json::json!("second")]]);
        eprintln!("Native numeric threshold accepted: {completion:?}; raw {raw:?}");
    } else {
        eprintln!("Native numeric threshold safely suppressed; raw {raw:?}");
    }
    for (label, prefix) in [
        (
            "repeated clause",
            "SELECT note FROM public.session_review ORDER BY ",
        ),
        ("new clause", "SELECT note FROM public.session_review "),
    ] {
        let mut clause_request = native_request.clone();
        clause_request.prefix = prefix.into();
        let (raw, completion) = infer_inline_fixture(&path, &clause_request).unwrap();
        if let Some(completion) = completion {
            let sql = format!("{prefix}{completion}");
            service
                .validate_query(&connection.session_id, &schema.search_path, &sql)
                .await
                .unwrap_or_else(|error| {
                    panic!("Native {label} failed validation: {error:?}; completion {completion:?}; raw {raw:?}")
                });
            let mut rows = service
                .execute(sql)
                .await
                .unwrap()
                .statements
                .remove(0)
                .rows;
            rows.sort_by_key(|row| row[0].as_str().unwrap().to_owned());
            assert_eq!(
                rows,
                vec![
                    vec![serde_json::json!("first")],
                    vec![serde_json::json!("second")]
                ]
            );
            eprintln!("Native {label} accepted: {completion:?}; raw {raw:?}");
        } else {
            eprintln!("Native {label} safely suppressed; raw {raw:?}");
        }
    }
    let chat = ChatRequest {
        previous_relations: vec![],
        pinned_relations: vec![],
        messages: vec![
            ChatMessage {
                role: MessageRole::User,
                content: "I want customer display names sorted alphabetically.".into(),
            },
            ChatMessage {
                role: MessageRole::Assistant,
                content: "Use SELECT display_name FROM public.customers ORDER BY display_name."
                    .into(),
            },
            ChatMessage {
                role: MessageRole::User,
                content: "Now return only the first name in that ordering. Give the complete SQL."
                    .into(),
            },
        ],
        current_sql: "SELECT display_name FROM public.customers ORDER BY display_name;".into(),
        selected_sql: false,
        error_context: None,
        plan_context: None,
        tables: schema.tables,
        foreign_keys: schema.foreign_keys,
        search_path: schema.search_path.clone(),
        connection_id: None,
    };
    let (text, sql) = infer_chat_fixture(&path, &chat).unwrap();
    let sql = sql.unwrap_or_else(|| panic!("Expected one SQL proposal: {text}"));
    service
        .validate_query(&connection.session_id, &schema.search_path, &sql)
        .await
        .unwrap();
    service.execute("BEGIN READ ONLY".into()).await.unwrap();
    let rows = service
        .execute(sql)
        .await
        .unwrap()
        .statements
        .remove(0)
        .rows;
    service.execute("ROLLBACK".into()).await.unwrap();
    assert_eq!(rows, vec![vec![serde_json::json!("Ada")]]);
    eprintln!("AI completion fixture latency: cold {cold_ms} ms; warm {warm_ms} ms");
    service.disconnect().await.unwrap();
}
