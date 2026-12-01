mod support;

use fieldwork_lib::database::{DatabaseService, QueryResult, TlsMode};
use fieldwork_lib::grid::{GridCell, GridChange, GridDirection, GridSort, GridValue};
use serde_json::json;
use support::PostgresFixture;

fn result_id(result: &QueryResult) -> String {
    result.statements[0]
        .edit
        .as_ref()
        .unwrap()
        .result_id
        .clone()
}

fn edit_token(result: &QueryResult) -> String {
    result.statements[0].edit.as_ref().unwrap().token.clone()
}

fn update(column: usize, value: &str) -> Vec<GridChange> {
    vec![GridChange::Update {
        row: 0,
        values: vec![GridCell {
            column,
            value: GridValue::Value {
                value: value.into(),
            },
        }],
    }]
}

#[tokio::test]
async fn switching_console_schemas_keeps_sessions_tables_pages_and_edit_targets() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA first_console; CREATE SCHEMA second_console; CREATE TABLE first_console.records (id integer PRIMARY KEY, note text); CREATE TABLE second_console.records (id integer PRIMARY KEY, note text); INSERT INTO first_console.records VALUES (1,'first'),(2,'first two'); INSERT INTO second_console.records VALUES (1,'second'); CREATE TEMP TABLE console_marker (id integer); INSERT INTO console_marker VALUES (42)".into()).await.unwrap();
    assert_eq!(
        service
            .set_search_path(Some("first_console".into()))
            .await
            .unwrap(),
        vec!["first_console"]
    );
    let first = service
        .execute("SELECT * FROM records".into())
        .await
        .unwrap();
    let first_id = result_id(&first);
    service
        .manage_grid_results(vec![first_id.clone()], vec![])
        .unwrap();
    assert_eq!(
        service
            .set_search_path(Some("second_console".into()))
            .await
            .unwrap(),
        vec!["second_console"]
    );
    let second = service
        .open_table("second_console".into(), "records".into())
        .await
        .unwrap();
    let second_id = result_id(&second);
    service
        .manage_grid_results(vec![first_id.clone(), second_id.clone()], vec![])
        .unwrap();
    assert_eq!(
        service
            .set_search_path(Some("first_console".into()))
            .await
            .unwrap(),
        vec!["first_console"]
    );
    let page = service
        .grid_page(
            first.statements[0].page.as_ref().unwrap().token.clone(),
            0,
            1,
            vec![GridSort {
                column: 0,
                direction: GridDirection::Desc,
            }],
        )
        .await
        .unwrap();
    assert_eq!(result_id(&page), first_id);
    assert_eq!(page.statements[0].rows[0][1], json!("first two"));
    service
        .submit_grid(edit_token(&second), update(1, "second edited"))
        .await
        .unwrap();
    assert!(
        service
            .set_search_path(Some("second_console".into()))
            .await
            .is_err()
    );
    service.finish_transaction(false).await.unwrap();
    assert_eq!(
        service
            .refresh_grid_result(second_id)
            .await
            .unwrap()
            .statements[0]
            .rows[0][1],
        json!("second")
    );
    let marker = service
        .execute("SELECT * FROM console_marker".into())
        .await
        .unwrap();
    assert_eq!(marker.statements[0].rows[0][0], json!("42"));
    assert!(
        service
            .set_search_path(Some("\"invalid".into()))
            .await
            .is_err()
    );
    assert_eq!(
        service.schema().await.unwrap().search_path,
        vec!["first_console"]
    );
    assert_eq!(service.set_search_path(None).await.unwrap(), vec!["public"]);
    assert!(
        service
            .set_search_path(Some("public\0".into()))
            .await
            .is_err()
    );
    service.execute("BEGIN".into()).await.unwrap();
    assert!(
        service
            .set_search_path(Some("second_console".into()))
            .await
            .is_err()
    );
    service.execute("ROLLBACK".into()).await.unwrap();
}

#[tokio::test]
async fn retained_queries_survive_cache_churn_and_keep_independent_pages_and_edit_targets() {
    let (mut fixture, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    fixture.enable_tls();
    let mut tls = fixture.config.clone();
    tls.tls = TlsMode::Require;
    service.connect(tls).await.unwrap();
    service.execute("CREATE TABLE live_a (id integer PRIMARY KEY, note text); CREATE TABLE live_b (id integer PRIMARY KEY, note text); INSERT INTO live_a SELECT n, 'a' || n FROM generate_series(1,1203) n; INSERT INTO live_b VALUES (1,'b1'),(2,'b2')".into()).await.unwrap();
    let first = service
        .execute("SELECT id, note FROM live_a WHERE id % 2 = 1".into())
        .await
        .unwrap();
    let second = service
        .open_table("public".into(), "live_b".into())
        .await
        .unwrap();
    let first_id = result_id(&first);
    let second_id = result_id(&second);
    service
        .manage_grid_results(vec![first_id.clone(), second_id.clone()], vec![])
        .unwrap();
    for _ in 0..24 {
        service
            .execute("SELECT id, note FROM live_a WHERE id = 1".into())
            .await
            .unwrap();
    }
    let sorted = service
        .grid_page(
            first.statements[0].page.as_ref().unwrap().token.clone(),
            500,
            10,
            vec![GridSort {
                column: 0,
                direction: GridDirection::Desc,
            }],
        )
        .await
        .unwrap();
    assert_eq!(result_id(&sorted), first_id);
    assert_eq!(sorted.statements[0].rows[0][0], json!("203"));
    let edited_a = service
        .submit_grid(edit_token(&sorted), update(1, "edited a203"))
        .await
        .unwrap();
    let edited_b = service
        .submit_grid(edit_token(&second), update(1, "edited b1"))
        .await
        .unwrap();
    assert_eq!(result_id(&edited_a), first_id);
    assert_eq!(result_id(&edited_b), second_id);
    service.finish_transaction(true).await.unwrap();
    let refreshed_a = service.refresh_grid_result(first_id.clone()).await.unwrap();
    let refreshed_b = service
        .refresh_grid_result(second_id.clone())
        .await
        .unwrap();
    assert_eq!(result_id(&refreshed_a), first_id);
    assert_eq!(result_id(&refreshed_b), second_id);
    assert_eq!(refreshed_a.statements[0].rows[0][0], json!("203"));
    assert_eq!(refreshed_a.statements[0].rows[0][1], json!("edited a203"));
    assert_eq!(refreshed_a.statements[0].page.as_ref().unwrap().offset, 500);
    assert_eq!(refreshed_b.statements[0].rows[0][1], json!("edited b1"));
    let observer = DatabaseService::default();
    observer.connect(fixture.config.clone()).await.unwrap();
    let actual = observer.execute("SELECT note FROM live_a WHERE id = 1; SELECT note FROM live_a WHERE id = 203; SELECT note FROM live_b ORDER BY id".into()).await.unwrap();
    assert_eq!(actual.statements[0].rows[0][0], json!("a1"));
    assert_eq!(actual.statements[1].rows[0][0], json!("edited a203"));
    assert_eq!(actual.statements[2].rows[0][0], json!("edited b1"));
    assert_eq!(actual.statements[2].rows[1][0], json!("b2"));
}

#[tokio::test]
async fn released_and_previous_session_results_cannot_refresh_page_or_submit() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE live_scope (id integer PRIMARY KEY, note text); INSERT INTO live_scope VALUES (1,'original')".into()).await.unwrap();
    let result = service
        .open_table("public".into(), "live_scope".into())
        .await
        .unwrap();
    let id = result_id(&result);
    service
        .manage_grid_results(vec![id.clone()], vec![])
        .unwrap();
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    assert!(other.refresh_grid_result(id.clone()).await.is_err());
    assert!(other.manage_grid_results(vec![id.clone()], vec![]).is_err());
    service
        .manage_grid_results(vec![], vec![id.clone()])
        .unwrap();
    assert!(service.refresh_grid_result(id).await.is_err());
    assert!(
        service
            .submit_grid(edit_token(&result), update(1, "released"))
            .await
            .is_err()
    );
    assert!(
        service
            .grid_page(
                result.statements[0].page.as_ref().unwrap().token.clone(),
                0,
                10,
                vec![]
            )
            .await
            .is_err()
    );
    let current = service
        .open_table("public".into(), "live_scope".into())
        .await
        .unwrap();
    service
        .manage_grid_results(vec![result_id(&current)], vec![])
        .unwrap();
    service.disconnect().await.unwrap();
    service.connect(fixture.config.clone()).await.unwrap();
    assert!(
        service
            .refresh_grid_result(result_id(&current))
            .await
            .is_err()
    );
    assert!(
        service
            .submit_grid(edit_token(&current), update(1, "reconnected"))
            .await
            .is_err()
    );
    assert!(
        service
            .grid_page(
                current.statements[0].page.as_ref().unwrap().token.clone(),
                0,
                10,
                vec![]
            )
            .await
            .is_err()
    );
    let actual = other
        .execute("SELECT note FROM live_scope".into())
        .await
        .unwrap();
    assert_eq!(actual.statements[0].rows[0][0], json!("original"));
}

#[tokio::test]
async fn transaction_boundaries_revoke_old_edits_but_preserve_stable_live_refresh_ids() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE live_tx (id integer PRIMARY KEY, note text); INSERT INTO live_tx VALUES (1,'one'),(2,'two')".into()).await.unwrap();
    let first = service
        .execute("SELECT id, note FROM live_tx WHERE id = 1".into())
        .await
        .unwrap();
    let second = service
        .execute("SELECT id, note FROM live_tx WHERE id = 2".into())
        .await
        .unwrap();
    let ids = vec![result_id(&first), result_id(&second)];
    service.manage_grid_results(ids.clone(), vec![]).unwrap();
    let changed_first = service
        .submit_grid(edit_token(&first), update(1, "pending one"))
        .await
        .unwrap();
    let changed_second = service
        .submit_grid(edit_token(&second), update(1, "pending two"))
        .await
        .unwrap();
    assert!(service.refresh_grid_result(ids[0].clone()).await.is_err());
    service.finish_transaction(false).await.unwrap();
    for result in [&first, &second, &changed_first, &changed_second] {
        assert!(
            service
                .submit_grid(edit_token(result), update(1, "stale edit"))
                .await
                .is_err()
        );
    }
    let restored_first = service.refresh_grid_result(ids[0].clone()).await.unwrap();
    let restored_second = service.refresh_grid_result(ids[1].clone()).await.unwrap();
    assert_eq!(restored_first.statements[0].rows[0][1], json!("one"));
    assert_eq!(restored_second.statements[0].rows[0][1], json!("two"));
    let changed = service
        .submit_grid(edit_token(&restored_first), update(1, "committed one"))
        .await
        .unwrap();
    service.execute("COMMIT".into()).await.unwrap();
    assert!(
        service
            .submit_grid(edit_token(&changed), update(1, "stale committed edit"))
            .await
            .is_err()
    );
    let committed = service.refresh_grid_result(ids[0].clone()).await.unwrap();
    assert_eq!(result_id(&committed), ids[0]);
    assert_eq!(committed.statements[0].rows[0][1], json!("committed one"));
    assert_eq!(
        service
            .refresh_grid_result(ids[1].clone())
            .await
            .unwrap()
            .statements[0]
            .rows[0][1],
        json!("two")
    );
}

#[tokio::test]
async fn retained_paged_and_complex_order_results_use_the_original_relation_and_search_path() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA original; CREATE SCHEMA alternate; CREATE DOMAIN original.customint AS integer CHECK(VALUE < 10); CREATE DOMAIN alternate.customint AS integer CHECK(VALUE > 10); CREATE TABLE original.records (id integer PRIMARY KEY, note text); CREATE TABLE alternate.records (id integer PRIMARY KEY, note text); INSERT INTO original.records VALUES (1,'original'); INSERT INTO alternate.records VALUES (1,'alternate'); SET search_path TO original, public".into()).await.unwrap();
    let paged = service
        .execute("SELECT id, note FROM records WHERE id::customint = 1".into())
        .await
        .unwrap();
    let complex = service
        .execute("SELECT id, note FROM records ORDER BY id + 0 DESC".into())
        .await
        .unwrap();
    assert!(paged.statements[0].page.is_some());
    assert!(complex.statements[0].page.is_none());
    let ids = vec![result_id(&paged), result_id(&complex)];
    service.manage_grid_results(ids.clone(), vec![]).unwrap();
    service
        .execute("SET search_path TO alternate, public".into())
        .await
        .unwrap();
    service
        .submit_grid(edit_token(&complex), update(1, "updated original"))
        .await
        .unwrap();
    service.finish_transaction(true).await.unwrap();
    for id in ids {
        let refreshed = service.refresh_grid_result(id.clone()).await.unwrap();
        assert_eq!(result_id(&refreshed), id);
        assert_eq!(
            refreshed.statements[0].rows[0][1],
            json!("updated original")
        );
    }
    let current_schema = service
        .execute("SELECT current_schema()".into())
        .await
        .unwrap();
    assert_eq!(current_schema.statements[0].rows[0][0], json!("alternate"));
    let current = service
        .refresh_grid_result(result_id(&paged))
        .await
        .unwrap();
    service
        .submit_grid(edit_token(&current), update(1, "updated twice"))
        .await
        .unwrap();
    service.finish_transaction(true).await.unwrap();
    let actual = service.execute("SELECT note FROM original.records; SELECT note FROM alternate.records; SELECT current_schema()".into()).await.unwrap();
    assert_eq!(actual.statements[0].rows[0][0], json!("updated twice"));
    assert_eq!(actual.statements[1].rows[0][0], json!("alternate"));
    assert_eq!(actual.statements[2].rows[0][0], json!("alternate"));
}

#[tokio::test]
async fn retained_refreshes_and_edits_reject_relation_type_primary_key_and_inheritance_changes() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE DOMAIN live_value AS text; CREATE TABLE live_typed (id integer PRIMARY KEY, note live_value); CREATE TABLE live_key (id integer PRIMARY KEY, second integer NOT NULL, note text); CREATE TABLE live_parent (id integer PRIMARY KEY, note text); CREATE TABLE live_swap (id integer PRIMARY KEY, note text); INSERT INTO live_typed VALUES (1,'typed'); INSERT INTO live_key VALUES (1,2,'key'); INSERT INTO live_parent VALUES (1,'parent'); INSERT INTO live_swap VALUES (1,'old')".into()).await.unwrap();
    let mut results = Vec::new();
    for table in ["live_typed", "live_key", "live_parent", "live_swap"] {
        results.push(
            service
                .open_table("public".into(), table.into())
                .await
                .unwrap(),
        );
    }
    service
        .manage_grid_results(results.iter().map(result_id).collect(), vec![])
        .unwrap();
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    other.execute("ALTER TABLE live_typed ALTER COLUMN note TYPE text; DROP DOMAIN live_value; CREATE DOMAIN live_value AS text; ALTER TABLE live_typed ALTER COLUMN note TYPE live_value; ALTER TABLE live_key DROP CONSTRAINT live_key_pkey; ALTER TABLE live_key ADD PRIMARY KEY(id,second); CREATE TABLE live_child () INHERITS(live_parent); ALTER TABLE live_swap RENAME TO live_old_swap; CREATE TABLE live_swap (id integer PRIMARY KEY, note text); INSERT INTO live_swap VALUES (1,'replacement')".into()).await.unwrap();
    for result in results {
        assert!(
            service
                .refresh_grid_result(result_id(&result))
                .await
                .is_err()
        );
        assert!(
            service
                .grid_page(
                    result.statements[0].page.as_ref().unwrap().token.clone(),
                    0,
                    10,
                    vec![]
                )
                .await
                .is_err()
        );
        assert!(
            service
                .submit_grid(edit_token(&result), vec![GridChange::Delete { row: 0 }])
                .await
                .is_err()
        );
        assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    }
    let actual = other.execute("SELECT note FROM live_typed; SELECT note FROM live_key; SELECT note FROM live_parent; SELECT note FROM live_old_swap; SELECT note FROM live_swap".into()).await.unwrap();
    assert_eq!(
        actual
            .statements
            .iter()
            .map(|statement| statement.rows[0][0].clone())
            .collect::<Vec<_>>(),
        vec![
            json!("typed"),
            json!("key"),
            json!("parent"),
            json!("old"),
            json!("replacement")
        ]
    );
}

#[tokio::test]
async fn retained_result_capacity_errors_preserve_existing_handles_and_releasing_frees_a_slot() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE live_capacity (id integer PRIMARY KEY); INSERT INTO live_capacity VALUES (1)".into()).await.unwrap();
    let mut ids = Vec::new();
    for _ in 0..128 {
        let result = service
            .open_table("public".into(), "live_capacity".into())
            .await
            .unwrap();
        let id = result_id(&result);
        service
            .manage_grid_results(vec![id.clone()], vec![])
            .unwrap();
        ids.push(id);
    }
    assert!(
        service
            .manage_grid_results(vec![ids[0].clone()], vec![ids[0].clone()])
            .is_err()
    );
    let extra = service
        .open_table("public".into(), "live_capacity".into())
        .await
        .unwrap();
    let extra_id = result_id(&extra);
    assert!(
        service
            .manage_grid_results(vec![extra_id.clone()], vec![])
            .is_err()
    );
    assert!(
        service
            .manage_grid_results(vec!["forged-result-id".into()], vec![])
            .is_err()
    );
    assert_eq!(
        service
            .refresh_grid_result(ids[0].clone())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("1")
    );
    service
        .manage_grid_results(vec![extra_id.clone()], vec![ids[0].clone()])
        .unwrap();
    assert!(service.refresh_grid_result(ids[0].clone()).await.is_err());
    assert_eq!(
        result_id(&service.refresh_grid_result(extra_id.clone()).await.unwrap()),
        extra_id
    );
    ids.push(extra_id);
    service.manage_grid_results(vec![], ids).unwrap();
    let sql = format!(
        "SELECT id FROM live_capacity /* {} */",
        "metadata".repeat(225_000)
    );
    let mut first_large = None;
    let mut admitted = 0;
    let mut rejected = false;
    for _ in 0..32 {
        let result = service.execute(sql.clone()).await.unwrap();
        let id = result_id(&result);
        if service
            .manage_grid_results(vec![id.clone()], vec![])
            .is_err()
        {
            rejected = true;
            break;
        }
        admitted += 1;
        first_large.get_or_insert(id);
    }
    assert!(
        rejected,
        "SQL metadata must count toward the retained byte budget"
    );
    assert!(admitted > 1 && admitted < 32);
    let first_large = first_large.unwrap();
    let preserved = service
        .refresh_grid_result(first_large.clone())
        .await
        .unwrap();
    assert_eq!(result_id(&preserved), first_large);
    assert_eq!(preserved.statements[0].rows[0][0], json!("1"));
}
