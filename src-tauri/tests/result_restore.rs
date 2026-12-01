mod support;

use fieldwork_lib::database::{DatabaseService, TlsMode};
use fieldwork_lib::grid::{
    GridCell, GridChange, GridDirection, GridRestoreSpec, GridSort, GridValue,
};
use serde_json::json;
use support::PostgresFixture;

#[tokio::test]
async fn serialized_recipe_restores_original_query_page_sort_and_editability_on_a_fresh_session() {
    let (mut fixture, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    fixture.enable_tls();
    fixture.config.tls = TlsMode::Require;
    service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE TABLE restore_birds(id integer PRIMARY KEY, note text); INSERT INTO restore_birds SELECT n, 'bird ' || n FROM generate_series(1,1203) n; CREATE SCHEMA other; CREATE TABLE other.restore_birds(id integer PRIMARY KEY,note text); INSERT INTO other.restore_birds VALUES (1,'wrong table')".into()).await.unwrap();
    let original_sql = "SELECT id, note FROM restore_birds WHERE id % 2 = 1;";
    let original = service.execute(original_sql.into()).await.unwrap();
    let original_id = original.statements[0]
        .edit
        .as_ref()
        .unwrap()
        .result_id
        .clone();
    service
        .manage_grid_results(vec![original_id.clone()], vec![])
        .unwrap();
    let page = service
        .grid_page(
            original.statements[0].page.as_ref().unwrap().token.clone(),
            200,
            100,
            vec![GridSort {
                column: 0,
                direction: GridDirection::Desc,
            }],
        )
        .await
        .unwrap();
    assert_eq!(page.statements[0].rows[0][0], json!("803"));
    service
        .execute("SELECT id,note FROM restore_birds WHERE id = 2".into())
        .await
        .unwrap();
    let recipe = service.describe_grid_result(original_id.clone()).unwrap();
    assert_eq!(recipe.sql, original_sql);
    assert_eq!(recipe.limit, 100);
    assert_eq!(recipe.offset, 200);
    assert_eq!(recipe.sort[0].column, "id");
    let serialized = serde_json::to_string(&recipe).unwrap();
    assert!(!serialized.contains(&original_id));
    assert!(!serialized.contains("bird 803"));
    let restored_recipe: GridRestoreSpec = serde_json::from_str(&serialized).unwrap();
    service.disconnect().await.unwrap();
    let mut config = fixture.config.clone();
    config.search_path = Some("other,public".into());
    let restarted = DatabaseService::default();
    restarted.connect(config).await.unwrap();
    let restored = restarted
        .restore_grid_result(restored_recipe)
        .await
        .unwrap();
    let statement = &restored.statements[0];
    assert_eq!(statement.rows.len(), 100);
    assert_eq!(statement.rows[0][0], json!("803"));
    let page = statement.page.as_ref().unwrap();
    assert_eq!((page.offset, page.limit, page.total_rows), (200, 100, 602));
    assert_eq!(page.sort[0].direction, GridDirection::Desc);
    let descriptor = statement.edit.as_ref().unwrap();
    assert_ne!(descriptor.result_id, original_id);
    assert_eq!(
        restarted
            .describe_grid_result(descriptor.result_id.clone())
            .unwrap()
            .sql,
        original_sql
    );
    assert!(restarted.refresh_grid_result(original_id).await.is_err());
    restarted
        .submit_grid(
            descriptor.token.clone(),
            vec![GridChange::Update {
                row: 0,
                values: vec![GridCell {
                    column: 1,
                    value: GridValue::Value {
                        value: "restored edit".into(),
                    },
                }],
            }],
        )
        .await
        .unwrap();
    restarted.finish_transaction(true).await.unwrap();
    let observer = DatabaseService::default();
    observer.connect(fixture.config.clone()).await.unwrap();
    let observed = observer.execute("SELECT note FROM public.restore_birds WHERE id=803; SELECT note FROM other.restore_birds".into()).await.unwrap();
    assert_eq!(observed.statements[0].rows[0][0], json!("restored edit"));
    assert_eq!(observed.statements[1].rows[0][0], json!("wrong table"));
}

#[tokio::test]
async fn rejected_restoration_never_executes_mutating_or_mismatched_queries_and_keeps_connection_usable()
 {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE restore_safe(id integer PRIMARY KEY,note text); INSERT INTO restore_safe VALUES(1,'original'),(2,'second'); CREATE TABLE restore_other(id integer PRIMARY KEY,note text); INSERT INTO restore_other VALUES(1,'other table')".into()).await.unwrap();
    let result = service
        .execute("SELECT id,note FROM restore_safe".into())
        .await
        .unwrap();
    let spec = service
        .describe_grid_result(
            result.statements[0]
                .edit
                .as_ref()
                .unwrap()
                .result_id
                .clone(),
        )
        .unwrap();
    for sql in [
        "DELETE FROM restore_safe RETURNING id,note",
        "SELECT id,note FROM restore_safe; DELETE FROM restore_safe",
        "SELECT id,note FROM restore_safe WHERE pg_catalog.set_config('application_name','not allowed',false) <> ''",
    ] {
        let mut unsafe_spec = spec.clone();
        unsafe_spec.sql = sql.into();
        unsafe_spec.bound_sql = sql.into();
        assert!(service.restore_grid_result(unsafe_spec).await.is_err());
    }
    let mut mismatch = spec.clone();
    mismatch.bound_sql = "SELECT id,note FROM public.restore_safe WHERE id = 2".into();
    assert!(service.restore_grid_result(mismatch).await.is_err());
    let mut different_table = spec.clone();
    different_table.bound_sql = "SELECT id,note FROM \"public\".\"restore_other\"".into();
    assert!(service.restore_grid_result(different_table).await.is_err());
    let mut invalid = spec.clone();
    invalid.limit = 5001;
    assert!(service.restore_grid_result(invalid).await.is_err());
    let mut missing_sort = spec.clone();
    missing_sort
        .sort
        .push(fieldwork_lib::grid::GridRestoreSort {
            column: "gone".into(),
            direction: GridDirection::Asc,
        });
    assert!(service.restore_grid_result(missing_sort).await.is_err());
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    let actual = service
        .execute("SELECT id,note FROM restore_safe ORDER BY id".into())
        .await
        .unwrap();
    assert_eq!(
        actual.statements[0].rows,
        vec![
            vec![json!("1"), json!("original")],
            vec![json!("2"), json!("second")]
        ]
    );
}

#[tokio::test]
async fn restore_revalidates_new_schema_and_never_interrupts_an_open_transaction() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE restore_changed(id integer PRIMARY KEY,note text); INSERT INTO restore_changed VALUES(1,'original'),(2,'second')".into()).await.unwrap();
    let result = service
        .execute("SELECT id,note FROM restore_changed".into())
        .await
        .unwrap();
    let descriptor = result.statements[0].edit.as_ref().unwrap();
    let spec = service
        .describe_grid_result(descriptor.result_id.clone())
        .unwrap();
    service
        .submit_grid(
            descriptor.token.clone(),
            vec![GridChange::Delete { row: 0 }],
        )
        .await
        .unwrap();
    assert!(service.restore_grid_result(spec.clone()).await.is_err());
    assert!(service.transaction_status().await.unwrap().grid_pending);
    service.finish_transaction(false).await.unwrap();
    service
        .execute("ALTER TABLE restore_changed RENAME COLUMN note TO renamed".into())
        .await
        .unwrap();
    assert!(service.restore_grid_result(spec.clone()).await.is_err());
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    service.execute("ALTER TABLE restore_changed RENAME COLUMN renamed TO note; ALTER TABLE restore_changed DROP CONSTRAINT restore_changed_pkey".into()).await.unwrap();
    assert!(service.restore_grid_result(spec).await.is_err());
    let actual = service
        .execute("SELECT id,note FROM restore_changed ORDER BY id".into())
        .await
        .unwrap();
    assert_eq!(actual.statements[0].rows.len(), 2);
}
