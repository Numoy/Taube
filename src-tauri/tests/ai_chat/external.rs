use super::*;
use fieldwork_lib::ai::chat::{ChatMode, run_with_mode};

#[tokio::test]
async fn external_chat_sends_full_schema_ddl_in_one_pass_and_validates() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute(
            "CREATE TABLE public.customers (id integer PRIMARY KEY, name text NOT NULL); CREATE TABLE public.orders (id integer PRIMARY KEY, customer_id integer NOT NULL REFERENCES public.customers(id), total numeric NOT NULL); COMMENT ON COLUMN public.orders.total IS 'Order total in USD';"
                .into(),
        )
        .await
        .unwrap();

    let mut passes = Vec::new();
    let mut phases = Vec::new();
    let response = run_with_mode(
        request(&connection.session_id),
        Some(&service),
        ChatMode::External,
        &Cancellation::default(),
        |pass, prompt, _| {
            passes.push(pass);
            assert!(prompt.contains("CREATE TABLE \"public\".\"customers\""));
            assert!(prompt.contains("CREATE TABLE \"public\".\"orders\""));
            assert!(prompt.contains("FOREIGN KEY (\"customer_id\") REFERENCES \"public\".\"customers\" (\"id\")"));
            assert!(prompt.contains("Order total in USD"));
            ready(Ok("```sql\nSELECT c.name, o.total FROM public.customers c JOIN public.orders o ON o.customer_id = c.id;\n```".into()))
        },
        |phase, _| phases.push(phase),
    )
    .await
    .unwrap();

    assert_eq!(passes, [ChatPass::Generate]);
    assert_eq!(
        phases,
        [ChatPhase::Schema, ChatPhase::Generate, ChatPhase::Validate]
    );
    assert!(response.validated && response.schema_inspected);
    assert_eq!(response.catalog_table_count, Some(2));
    assert_eq!(response.context_tables.len(), 2);
}

#[tokio::test]
async fn external_chat_respects_pinned_relations_and_lists_other_tables() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute(
            "CREATE TABLE public.customers (id integer PRIMARY KEY, name text); CREATE TABLE public.orders (id integer PRIMARY KEY, customer_id integer REFERENCES public.customers(id)); CREATE TABLE public.audit_logs (id integer PRIMARY KEY, payload text);"
                .into(),
        )
        .await
        .unwrap();

    let mut input = request(&connection.session_id);
    input.messages[0].content = "Count customers.".into();
    input.pinned_relations = vec![CatalogRelation {
        schema: "public".into(),
        name: "customers".into(),
    }];

    let response = run_with_mode(
        input,
        Some(&service),
        ChatMode::External,
        &Cancellation::default(),
        |pass, prompt, _| {
            assert_eq!(pass, ChatPass::Generate);
            let ddl = definitions(&prompt);
            assert!(ddl.contains("\"public\".\"customers\""));
            assert!(!ddl.contains("\"public\".\"orders\""));
            assert!(!ddl.contains("\"public\".\"audit_logs\""));
            assert!(prompt.contains("<other-catalog-tables>"));
            assert!(prompt.contains("public.orders"));
            assert!(prompt.contains("public.audit_logs"));
            ready(Ok(
                "```sql\nSELECT count(*) FROM public.customers;\n```".into()
            ))
        },
        |_, _| {},
    )
    .await
    .unwrap();

    assert!(response.validated);
    assert_eq!(response.catalog_table_count, Some(3));
    assert_eq!(response.context_tables.len(), 1);
    assert_eq!(response.context_tables[0].name, "customers");
}

#[tokio::test]
async fn external_chat_repairs_once_on_validation_error() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute("CREATE TABLE public.items (id integer PRIMARY KEY, title text);".into())
        .await
        .unwrap();

    let mut input = request(&connection.session_id);
    input.messages[0].content = "List item titles.".into();
    let mut passes = Vec::new();
    let response = run_with_mode(
        input,
        Some(&service),
        ChatMode::External,
        &Cancellation::default(),
        |pass, prompt, _| {
            passes.push(pass);
            let reply = match pass {
                ChatPass::Generate => "```sql\nSELECT missing_col FROM public.items;\n```",
                ChatPass::Repair => {
                    assert!(prompt.contains("42703"));
                    "```sql\nSELECT title FROM public.items;\n```"
                }
                _ => panic!("Unexpected pass {pass:?}"),
            };
            ready(Ok(reply.into()))
        },
        |_, _| {},
    )
    .await
    .unwrap();

    assert_eq!(passes, [ChatPass::Generate, ChatPass::Repair]);
    assert!(response.validated);
    assert_eq!(
        response.sql.as_deref(),
        Some("SELECT title FROM public.items;")
    );
}

#[tokio::test]
async fn external_chat_large_catalog_ranks_sql_and_fk_neighbors_without_discovery_passes() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection = service.connect(fixture.config.clone()).await.unwrap();
    let filler = (0..125)
        .map(|i| format!("CREATE TABLE public.filler_{i} (id integer PRIMARY KEY, label text); "))
        .collect::<String>();
    service
        .execute(format!(
            "{filler} CREATE TABLE public.accounts (id integer PRIMARY KEY, owner text); CREATE TABLE public.invoices (id integer PRIMARY KEY, account_id integer REFERENCES public.accounts(id), amount numeric);"
        ))
        .await
        .unwrap();

    let mut input = request(&connection.session_id);
    input.messages[0].content = "Show invoice totals per account.".into();
    input.current_sql = "SELECT * FROM public.invoices;".into();

    let mut passes = Vec::new();
    let response = run_with_mode(
        input,
        Some(&service),
        ChatMode::External,
        &Cancellation::default(),
        |pass, prompt, _| {
            passes.push(pass);
            let ddl = definitions(&prompt);
            assert!(ddl.contains("\"public\".\"invoices\""));
            assert!(ddl.contains("\"public\".\"accounts\""));
            assert!(prompt.contains("<other-catalog-tables>"));
            ready(Ok("```sql\nSELECT a.owner, sum(i.amount) FROM public.accounts a JOIN public.invoices i ON i.account_id = a.id GROUP BY a.owner;\n```".into()))
        },
        |_, _| {},
    )
    .await
    .unwrap();

    assert_eq!(passes, [ChatPass::Generate]);
    assert!(response.validated);
    assert_eq!(response.catalog_table_count, Some(127));
    assert_eq!(response.context_tables.len(), 120);
}
