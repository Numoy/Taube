#[allow(dead_code)]
mod support;

use fieldwork_lib::ai::chat::run;
use fieldwork_lib::ai::{
    ChatMessage, ChatRequest, ChatResponse, MessageRole, infer_chat_pass_fixture,
};
use fieldwork_lib::assistant::{Cancellation, catalog, verify_model};
use fieldwork_lib::database::DatabaseService;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Instant;
use support::PostgresFixture;

const SCHEMA_SQL: &str = r#"
CREATE TYPE public."TrainingStatus" AS ENUM ('OPEN', 'FINISHED', 'CLOSED');
CREATE TABLE public."User" (id varchar(36) PRIMARY KEY);
CREATE TABLE public."UserProfile" (
    "userProfileId" integer PRIMARY KEY,
    "userId" varchar(36) NOT NULL UNIQUE REFERENCES public."User"(id),
    nickname text NOT NULL,
    "generalRank" double precision,
    "generalRankUpdatedAt" timestamp(3)
);
CREATE TABLE public."Training" (
    id text PRIMARY KEY,
    "userId" text NOT NULL REFERENCES public."User"(id),
    "preTrainingGeneralRank" double precision,
    "createdAt" timestamp(3) NOT NULL,
    status public."TrainingStatus" NOT NULL
);
CREATE TABLE public."TrainingCompletedEvent" (
    id text PRIMARY KEY,
    "userId" text NOT NULL REFERENCES public."User"(id),
    "trainingId" text NOT NULL REFERENCES public."Training"(id),
    "completedAt" timestamp(3) NOT NULL
);
INSERT INTO public."User" VALUES ('u1'),('u2'),('u3'),('u4'),('u5'),('u6'),('u7'),('u8'),('u9'),('u10');
INSERT INTO public."UserProfile" VALUES
    (1,'u1','Ada',30,'2025-03-01'),
    (2,'u2','Grace',41,'2025-03-01'),
    (3,'u3','Linus',39,'2025-03-01'),
    (4,'u4','Barbara',20,'2025-03-01'),
    (5,'u5','Dorothy',42,'2025-03-01'),
    (6,'u6','Edsger',NULL,'2025-03-01'),
    (7,'u7','Donald',60,'2025-03-01'),
    (8,'u8','Frances',50,'2025-03-01'),
    (9,'u9','Katherine',35,'2025-03-01'),
    (10,'u10','Margaret',25,'2025-03-01');
INSERT INTO public."Training" VALUES
    ('a-old','u1',1,'2025-01-01','FINISHED'),('a-last','u1',20,'2025-02-01','FINISHED'),
    ('a-open','u1',38,'2025-03-01','OPEN'),
    ('a-mismatch','u1',25,'2025-03-10','FINISHED'),
    ('g-old','u2',1,'2025-01-01','FINISHED'),('g-last','u2',30,'2025-02-01','FINISHED'),
    ('l-old','u3',5,'2025-01-01','FINISHED'),('l-last','u3',30,'2025-02-01','FINISHED'),
    ('b-old','u4',50,'2025-01-01','FINISHED'),('b-last','u4',30,'2025-02-01','FINISHED'),
    ('d-old','u5',100,'2025-01-01','FINISHED'),('d-last','u5',30,'2025-02-01','FINISHED'),
    ('e-old','u6',1,'2025-01-01','FINISHED'),('e-last','u6',10,'2025-02-01','FINISHED'),
    ('n-old','u7',10,'2025-01-01','FINISHED'),('n-last','u7',NULL,'2025-02-01','FINISHED'),
    ('k-old','u9',0,'2025-01-01','FINISHED'),('k-last','u9',25,'2025-02-01','FINISHED'),
    ('m-old','u10',7,'2025-02-01','FINISHED'),('m-last','u10',16,'2025-01-01','FINISHED');
INSERT INTO public."TrainingCompletedEvent" VALUES
    ('ae1','u1','a-old','2025-01-10'),('ae2','u1','a-last','2025-02-10'),('ae3','u1','a-last','2025-02-11'),
    ('ae-open','u1','a-open','2025-03-11'),('ae-mismatch','u8','a-mismatch','2025-03-10'),
    ('ge1','u2','g-old','2025-01-10'),('ge2','u2','g-last','2025-02-10'),
    ('le1','u3','l-old','2025-01-10'),('le2','u3','l-last','2025-02-10'),
    ('be1','u4','b-old','2025-01-10'),('be2','u4','b-last','2025-02-10'),
    ('de1','u5','d-old','2025-01-10'),('de2','u5','d-last','2025-02-10'),
    ('ee1','u6','e-old','2025-01-10'),('ee2','u6','e-last','2025-02-10'),
    ('ne1','u7','n-old','2025-01-10'),('ne2','u7','n-last','2025-02-10'),
    ('ke1','u9','k-old','2025-01-10'),('ke2','u9','k-last','2025-02-10'),('ke3','u9','k-last','2025-02-11'),
    ('me1','u10','m-old','2025-02-10'),('me2','u10','m-last','2025-02-20');
"#;

struct ModelRuntime;

impl Drop for ModelRuntime {
    fn drop(&mut self) {
        fieldwork_lib::ai::release_local_model();
    }
}

async fn answer(path: &Path, service: &DatabaseService, request: &ChatRequest) -> ChatResponse {
    let history = request.messages[..request.messages.len() - 1].to_vec();
    let response = run(
        request.clone(),
        Some(service),
        &Cancellation::default(),
        |pass, prompt, started| {
            let output = infer_chat_pass_fixture(path, pass, &prompt, &history, started);
            if let Ok(text) = &output {
                eprintln!("Synthetic profile/training {pass:?}: {text}");
            }
            std::future::ready(output)
        },
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(response.schema_inspected, "{}", response.text);
    assert_eq!(response.catalog_table_count, Some(4));
    for (table, column) in [
        ("UserProfile", "generalRank"),
        ("Training", "preTrainingGeneralRank"),
    ] {
        assert!(
            response.context_tables.iter().any(|entry| {
                entry.name == table && entry.columns.iter().any(|entry| entry.name == column)
            }),
            "Missing inspected metadata for {table}.{column}"
        );
    }
    assert!(
        !response.text.contains("UserRankHistory")
            && !response
                .sql
                .as_deref()
                .unwrap_or_default()
                .contains("UserRankHistory"),
        "{}; {:?}",
        response.text,
        response.sql
    );
    response
}

fn follow_up(request: &mut ChatRequest, response: &ChatResponse, prompt: &str) {
    let mut content = response.text.clone();
    if let Some(sql) = &response.sql
        && !content.contains(sql)
    {
        content.push_str(&format!("\n\n```sql\n{sql}\n```"));
    }
    request.messages.push(ChatMessage {
        role: MessageRole::Assistant,
        content,
    });
    request.messages.push(ChatMessage {
        role: MessageRole::User,
        content: prompt.into(),
    });
}

async fn assert_names(service: &DatabaseService, response: &ChatResponse, names: &[&str]) {
    assert!(
        response.validated && response.validation_error.is_none(),
        "{}; {:?}",
        response.text,
        response.validation_error
    );
    let sql = response.sql.as_ref().expect("a validated SELECT proposal");
    let opener = sql.trim_start().to_ascii_uppercase();
    assert!(
        opener.starts_with("SELECT") || opener.starts_with("WITH"),
        "{sql}"
    );
    service
        .execute("BEGIN READ ONLY; SET LOCAL statement_timeout = '3s'".into())
        .await
        .unwrap();
    let result = service.execute(sql.clone()).await;
    service.execute("ROLLBACK".into()).await.unwrap();
    let result = result.unwrap();
    let expected: Vec<Vec<Value>> = names.iter().map(|name| vec![json!(name)]).collect();
    assert_eq!(result.statements.last().unwrap().rows, expected, "{sql}");
}

#[tokio::test]
#[ignore = "requires an explicitly selected, downloaded model; uses only synthetic PostgreSQL"]
async fn real_local_chat_compares_profile_rank_with_latest_completed_training() {
    let _runtime = ModelRuntime;
    let path = PathBuf::from(
        std::env::var_os("BIRDSQL_TEST_LOCAL_MODEL").expect("select a downloaded model explicitly"),
    );
    let model_id = std::env::var("BIRDSQL_TEST_LOCAL_MODEL_ID")
        .expect("select the downloaded model's catalog ID explicitly");
    let model = catalog()
        .into_iter()
        .find(|model| model.id == model_id)
        .expect("selected model ID must exist in the catalog");
    verify_model(&path, &model, || false).unwrap();
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service.execute(SCHEMA_SQL.into()).await.unwrap();
    let mut request = ChatRequest {
        previous_relations: vec![],
        pinned_relations: vec![],
        messages: vec![ChatMessage {
            role: MessageRole::User,
            content: "please create query to get all users that improve there general rank bei 10"
                .into(),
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
    let started = Instant::now();
    let initial = answer(&path, &service, &request).await;
    let explanation = initial.text.to_lowercase();
    assert!(
        explanation.contains("pretraininggeneralrank"),
        "The response must identify the actual pre-training baseline: {}",
        initial.text
    );
    for phrase in [
        "provide the schema",
        "provide a table",
        "provide the table",
        "provide the column",
        "column names",
        "name of the table",
        "paste the schema",
        "schema does not include",
        "schema is not provided",
    ] {
        assert!(!explanation.contains(phrase), "{}", initial.text);
    }
    if initial.sql.is_some() {
        assert!(
            initial.validated,
            "{}; {:?}",
            initial.text, initial.validation_error
        );
    } else {
        assert!(
            [
                "baseline", "training", "previous", "earlier", "higher", "lower", "increase",
                "decrease"
            ]
            .iter()
            .any(|word| explanation.contains(word)),
            "{}",
            initial.text
        );
    }
    follow_up(
        &mut request,
        &initial,
        "Compare each user's current general rank with their pre-training general rank from their latest completed training. Higher numeric ranks are better. A completed training has FINISHED status and a matching completion event for the same user and training. Use the latest completion time, not creation time, to choose the training. Include users whose increase is at least 10. Return each user's nickname once, alphabetically.",
    );
    let first = answer(&path, &service, &request).await;
    assert_names(&service, &first, &["Ada", "Dorothy", "Grace", "Katherine"]).await;
    follow_up(
        &mut request,
        &first,
        "Raise the minimum improvement to 11. Keep the same latest completed training comparison and return only nicknames, once each, alphabetically.",
    );
    let followup = answer(&path, &service, &request).await;
    assert_names(&service, &followup, &["Dorothy", "Grace"]).await;
    let unchanged = service
        .execute(
            "SELECT (SELECT count(*) FROM public.\"User\"), (SELECT count(*) FROM public.\"UserProfile\"), (SELECT count(*) FROM public.\"Training\"), (SELECT count(*) FROM public.\"TrainingCompletedEvent\");"
                .into(),
        )
        .await
        .unwrap();
    assert_eq!(
        unchanged.statements[0].rows,
        vec![vec![json!("10"), json!("10"), json!("20"), json!("22")]]
    );
    service.disconnect().await.unwrap();
    eprintln!(
        "Profile/training discovery and exact-result follow-up completed in {} ms",
        started.elapsed().as_millis()
    );
}
