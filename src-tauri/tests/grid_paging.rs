#[path = "grid_paging/result_limits.rs"]
mod result_limits;
mod support;

use fieldwork_lib::database::{DatabaseService, QueryResult, TlsMode};
use fieldwork_lib::grid::{GridCell, GridChange, GridDirection, GridPage, GridSort, GridValue};
use serde_json::json;
use support::PostgresFixture;

fn page(result: &QueryResult) -> GridPage {
    result.statements[0].page.clone().expect("server page")
}

fn edit_token(result: &QueryResult) -> String {
    result.statements[0].edit.as_ref().unwrap().token.clone()
}

fn order(column: usize, direction: GridDirection) -> Vec<GridSort> {
    vec![GridSort { column, direction }]
}

#[tokio::test]
async fn server_pages_sort_and_count_the_entire_table_and_filtered_result() {
    let (mut fixture, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    fixture.enable_tls();
    let mut config = fixture.config.clone();
    config.tls = TlsMode::Require;
    service.connect(config).await.unwrap();
    service.execute("CREATE TABLE many_rows (id integer PRIMARY KEY, label text NOT NULL, bucket integer); INSERT INTO many_rows SELECT n, 'label-' || lpad((12038-n)::text, 5, '0'), n % 3 FROM generate_series(1,12037) n".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "many_rows".into())
        .await
        .unwrap();
    let first = page(&initial);
    assert_eq!(first.limit, 500);
    assert_eq!(first.total_rows, 12037);
    assert!(first.has_next);
    assert_eq!(initial.statements[0].rows.len(), 500);
    assert_eq!(initial.statements[0].rows[0][0], json!("1"));
    assert_eq!(initial.statements[0].columns[0].data_type_id, 23);
    let numeric = service
        .grid_page(first.token.clone(), 5000, 100, order(0, GridDirection::Asc))
        .await
        .unwrap();
    assert_eq!(numeric.statements[0].rows[0][0], json!("5001"));
    assert_eq!(numeric.statements[0].rows[99][0], json!("5100"));
    assert_eq!(page(&numeric).total_rows, 12037);
    let sorted = service
        .grid_page(first.token.clone(), 0, 7, order(1, GridDirection::Asc))
        .await
        .unwrap();
    assert_eq!(sorted.statements[0].rows[0][0], json!("12037"));
    let tied = service
        .grid_page(first.token.clone(), 0, 10, order(2, GridDirection::Asc))
        .await
        .unwrap();
    assert_eq!(tied.statements[0].rows[0][0], json!("3"));
    assert_eq!(tied.statements[0].rows[1][0], json!("6"));
    let tail = service
        .grid_page(first.token, 12000, 100, Vec::new())
        .await
        .unwrap();
    assert_eq!(tail.statements[0].rows.len(), 37);
    assert!(!page(&tail).has_next);
    let filtered = service.execute("SELECT id AS label, label AS id FROM many_rows WHERE id % 2 = 0 ORDER BY id DESC LIMIT 600 OFFSET 2; -- original source stays bounded\n".into()).await.unwrap();
    assert_eq!(page(&filtered).total_rows, 600);
    assert_eq!(page(&filtered).sort, order(1, GridDirection::Desc));
    assert_eq!(filtered.statements[0].rows[0][0], json!("6"));
    let sorted = service
        .grid_page(page(&filtered).token, 0, 5, order(0, GridDirection::Desc))
        .await
        .unwrap();
    assert_eq!(sorted.statements[0].rows[0][0], json!("1204"));
    assert_eq!(sorted.statements[0].columns[0].name, "label");
    assert_eq!(sorted.statements[0].columns[0].data_type_id, 23);
    let qualified = service
        .execute("SELECT id AS label, label AS id FROM many_rows ORDER BY many_rows.id DESC".into())
        .await
        .unwrap();
    assert_eq!(qualified.statements[0].rows[0][0], json!("12037"));
    assert_eq!(page(&qualified).sort, order(0, GridDirection::Desc));
    service.execute("CREATE TABLE case_order (\"ID\" integer, id integer PRIMARY KEY); INSERT INTO case_order VALUES (200,1),(100,2)".into()).await.unwrap();
    let folded = service
        .execute("SELECT \"ID\", id FROM case_order ORDER BY ID".into())
        .await
        .unwrap();
    assert_eq!(folded.statements[0].rows[0], vec![json!("200"), json!("1")]);
    assert_eq!(page(&folded).sort, order(1, GridDirection::Asc));
}

#[tokio::test]
async fn paging_validates_bounds_sessions_and_pending_transactions_and_preserves_refresh_handles() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE edits (id integer PRIMARY KEY, label text); INSERT INTO edits VALUES (1,'one'),(2,'two'),(3,'three')".into()).await.unwrap();
    let original = service
        .open_table("public".into(), "edits".into())
        .await
        .unwrap();
    let browse = page(&original).token;
    for (offset, limit) in [(0, 0), (0, 5001), (1_000_000_001, 10), (u64::MAX, 10)] {
        assert!(
            service
                .grid_page(browse.clone(), offset, limit, Vec::new())
                .await
                .is_err()
        );
    }
    assert!(
        service
            .grid_page(browse.clone(), 0, 10, order(99, GridDirection::Asc))
            .await
            .is_err()
    );
    assert!(
        service
            .grid_page(
                browse.clone(),
                0,
                10,
                vec![
                    GridSort {
                        column: 0,
                        direction: GridDirection::Asc
                    },
                    GridSort {
                        column: 0,
                        direction: GridDirection::Desc
                    }
                ]
            )
            .await
            .is_err()
    );
    assert!(
        serde_json::from_value::<GridSort>(json!({"column":0,"direction":"asc; DROP TABLE edits"}))
            .is_err()
    );
    assert!(
        service
            .grid_page("forged-token".into(), 0, 10, Vec::new())
            .await
            .is_err()
    );
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    assert!(
        other
            .grid_page(browse.clone(), 0, 10, Vec::new())
            .await
            .is_err()
    );
    service.execute("BEGIN".into()).await.unwrap();
    assert!(
        service
            .grid_page(browse.clone(), 0, 10, Vec::new())
            .await
            .unwrap_err()
            .message
            .contains("transaction")
    );
    service.finish_transaction(false).await.unwrap();
    assert!(
        service
            .submit_grid(edit_token(&original), vec![GridChange::Delete { row: 0 }])
            .await
            .is_err()
    );
    let current = service
        .grid_page(browse.clone(), 2, 1, Vec::new())
        .await
        .unwrap();
    let changed = service
        .submit_grid(edit_token(&current), vec![GridChange::Delete { row: 0 }])
        .await
        .unwrap();
    assert_eq!(page(&changed).token, browse);
    assert_eq!(page(&changed).offset, 1);
    assert_eq!(page(&changed).total_rows, 2);
    assert!(
        service
            .grid_page(browse.clone(), 0, 10, Vec::new())
            .await
            .unwrap_err()
            .message
            .contains("Commit")
    );
    service.finish_transaction(true).await.unwrap();
    let refreshed = service
        .grid_page(browse.clone(), 2, 1, Vec::new())
        .await
        .unwrap();
    assert_eq!(page(&refreshed).offset, 1);
    assert_eq!(refreshed.statements[0].rows[0][0], json!("2"));
    let edited = service
        .submit_grid(
            edit_token(&refreshed),
            vec![GridChange::Update {
                row: 0,
                values: vec![GridCell {
                    column: 1,
                    value: GridValue::Value {
                        value: "pending".into(),
                    },
                }],
            }],
        )
        .await
        .unwrap();
    service.finish_transaction(false).await.unwrap();
    let restored = service
        .grid_page(page(&edited).token, 1, 1, Vec::new())
        .await
        .unwrap();
    assert_eq!(restored.statements[0].rows[0][1], json!("two"));
    service.disconnect().await.unwrap();
    service.connect(fixture.config.clone()).await.unwrap();
    assert!(service.grid_page(browse, 0, 10, Vec::new()).await.is_err());
}

#[tokio::test]
async fn unsupported_sql_is_never_replayed_for_paging_and_schema_binding_is_stable() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA original; CREATE SCHEMA other; CREATE DOMAIN original.customint AS integer CHECK(VALUE < 10); CREATE DOMAIN other.customint AS integer CHECK(VALUE > 10); CREATE TABLE original.records (id integer PRIMARY KEY, label text); CREATE TABLE other.records (id integer PRIMARY KEY, label text); INSERT INTO original.records VALUES (1,'original'); INSERT INTO other.records VALUES (1,'other'); CREATE SEQUENCE counter; SET search_path = original, public".into()).await.unwrap();
    let initial = service.execute("SELECT id, label FROM records WHERE label = 'original' /* FROM other.records; */; -- final comment".into()).await.unwrap();
    let typed = service
        .execute("SELECT id, label FROM records WHERE id::customint = 1".into())
        .await
        .unwrap();
    service
        .execute("SET search_path = other, public".into())
        .await
        .unwrap();
    let bound = service
        .grid_page(page(&initial).token, 0, 10, Vec::new())
        .await
        .unwrap();
    assert_eq!(bound.statements[0].rows[0][1], json!("original"));
    let typed_page = service
        .grid_page(page(&typed).token, 0, 10, Vec::new())
        .await
        .unwrap();
    assert_eq!(typed_page.statements[0].rows[0][0], json!("1"));
    let restored_path = service
        .execute("SELECT current_schema()".into())
        .await
        .unwrap();
    assert_eq!(restored_path.statements[0].rows[0][0], json!("other"));
    for sql in [
        "SELECT id, nextval('public.counter') FROM records",
        "WITH changed AS (DELETE FROM records RETURNING *) SELECT * FROM changed",
        "INSERT INTO original.records VALUES (2,'inserted') RETURNING *",
        "SELECT a.id FROM original.records a JOIN other.records b USING(id)",
        "SELECT * FROM original.records; SELECT * FROM other.records",
    ] {
        let result = service.execute(sql.into()).await.unwrap();
        assert!(
            result
                .statements
                .iter()
                .all(|statement| statement.page.is_none())
        );
        assert!(
            result
                .statements
                .iter()
                .filter(|statement| !statement.columns.is_empty())
                .all(|statement| statement.paging_unavailable_reason.is_some())
        );
    }
    let count = service
        .execute("SELECT last_value FROM public.counter".into())
        .await
        .unwrap();
    assert_eq!(count.statements[0].rows[0][0], json!("1"));
    let observer = service
        .execute("SELECT count(*) FROM original.records".into())
        .await
        .unwrap();
    assert_eq!(observer.statements[0].rows[0][0], json!("2"));
    let current = service
        .grid_page(page(&bound).token, 0, 10, Vec::new())
        .await
        .unwrap();
    assert_eq!(page(&current).total_rows, 1);
}

#[tokio::test]
async fn paging_quotes_identifiers_and_rejects_changed_table_or_primary_key_definitions() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE \"odd; DROP TABLE innocent; --\" (\"key\" integer PRIMARY KEY, \"label\" text); INSERT INTO \"odd; DROP TABLE innocent; --\" VALUES (2,'two'),(10,'ten'); CREATE TABLE innocent (id integer PRIMARY KEY)".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "odd; DROP TABLE innocent; --".into())
        .await
        .unwrap();
    let sorted = service
        .grid_page(page(&initial).token, 0, 10, order(0, GridDirection::Desc))
        .await
        .unwrap();
    assert_eq!(sorted.statements[0].rows[0][0], json!("10"));
    service
        .execute(
            "ALTER TABLE \"odd; DROP TABLE innocent; --\" RENAME COLUMN label TO renamed".into(),
        )
        .await
        .unwrap();
    assert!(
        service
            .grid_page(page(&sorted).token, 0, 10, Vec::new())
            .await
            .unwrap_err()
            .message
            .contains("definition changed")
    );
    let renamed = service
        .open_table("public".into(), "odd; DROP TABLE innocent; --".into())
        .await
        .unwrap();
    service
        .execute(
            "ALTER TABLE \"odd; DROP TABLE innocent; --\" ALTER COLUMN renamed TYPE varchar".into(),
        )
        .await
        .unwrap();
    assert!(
        service
            .grid_page(page(&renamed).token, 0, 10, Vec::new())
            .await
            .unwrap_err()
            .message
            .contains("definition changed")
    );
    let renamed = service
        .open_table("public".into(), "odd; DROP TABLE innocent; --".into())
        .await
        .unwrap();
    service.execute("ALTER TABLE \"odd; DROP TABLE innocent; --\" DROP CONSTRAINT \"odd; DROP TABLE innocent; --_pkey\"".into()).await.unwrap();
    assert!(
        service
            .grid_page(page(&renamed).token, 0, 10, Vec::new())
            .await
            .unwrap_err()
            .message
            .contains("primary-key")
    );
    let innocent = service
        .open_table("public".into(), "innocent".into())
        .await
        .unwrap();
    service
        .execute("DROP TABLE innocent; CREATE TABLE innocent (id integer PRIMARY KEY)".into())
        .await
        .unwrap();
    assert!(
        service
            .grid_page(page(&innocent).token, 0, 10, Vec::new())
            .await
            .unwrap_err()
            .message
            .contains("replaced")
    );
    let without_key = service
        .open_table("public".into(), "odd; DROP TABLE innocent; --".into())
        .await
        .unwrap();
    assert!(without_key.statements[0].page.is_none());
    assert!(
        without_key.statements[0]
            .paging_unavailable_reason
            .is_some()
    );
    service.execute("CREATE TABLE parent (id integer PRIMARY KEY); CREATE TABLE child () INHERITS (parent); INSERT INTO parent VALUES (1); INSERT INTO child VALUES (1)".into()).await.unwrap();
    let inheritance = service
        .open_table("public".into(), "parent".into())
        .await
        .unwrap();
    assert!(inheritance.statements[0].page.is_none());
    assert!(inheritance.statements[0].edit.is_none());
    service.execute("CREATE TABLE expanded_key (id integer PRIMARY KEY, hidden integer NOT NULL); CREATE TABLE later_parent (id integer PRIMARY KEY)".into()).await.unwrap();
    let narrow = service
        .execute("SELECT id FROM expanded_key".into())
        .await
        .unwrap();
    let parent = service
        .open_table("public".into(), "later_parent".into())
        .await
        .unwrap();
    service.execute("ALTER TABLE expanded_key DROP CONSTRAINT expanded_key_pkey; ALTER TABLE expanded_key ADD PRIMARY KEY(id,hidden); CREATE TABLE later_child () INHERITS(later_parent)".into()).await.unwrap();
    assert!(
        service
            .grid_page(page(&narrow).token, 0, 10, Vec::new())
            .await
            .unwrap_err()
            .message
            .contains("primary-key")
    );
    assert!(
        service
            .grid_page(page(&parent).token, 0, 10, Vec::new())
            .await
            .unwrap_err()
            .message
            .contains("inheritance")
    );
}

#[tokio::test]
async fn canceling_a_server_page_rolls_back_its_read_transaction_and_keeps_the_session_usable() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE slow_rows (id integer PRIMARY KEY); INSERT INTO slow_rows SELECT generate_series(1,1000)".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "slow_rows".into())
        .await
        .unwrap();
    service.execute("CREATE ROLE paging_reader; CREATE FUNCTION slow_policy(integer) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.01); RETURN true; END $$; ALTER TABLE slow_rows ENABLE ROW LEVEL SECURITY; CREATE POLICY slow_read ON slow_rows USING (slow_policy(id)); GRANT SELECT ON slow_rows TO paging_reader; SET ROLE paging_reader".into()).await.unwrap();
    let service = std::sync::Arc::new(service);
    let reader = service.clone();
    let token = page(&initial).token;
    let pending = tokio::spawn(async move { reader.grid_page(token, 0, 10, Vec::new()).await });
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(service.cancel().await.unwrap());
    let error = pending.await.unwrap().unwrap_err();
    assert_eq!(error.code.as_deref(), Some("57014"));
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    service
        .execute("RESET ROLE; ALTER TABLE slow_rows DISABLE ROW LEVEL SECURITY".into())
        .await
        .unwrap();
    let recovered = service
        .grid_page(page(&initial).token, 500, 10, Vec::new())
        .await
        .unwrap();
    assert_eq!(recovered.statements[0].rows[0][0], json!("501"));
}
