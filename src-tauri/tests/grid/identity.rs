use super::support::PostgresFixture;
use super::{token, value};
use fieldwork_lib::database::DatabaseService;
use fieldwork_lib::grid::GridChange;
use serde_json::json;

#[tokio::test]
async fn pinned_results_restore_ordinal_order_and_follow_the_current_read_only_setting() {
    let (fixture, writer) = PostgresFixture::start().await;
    writer.execute(
        "CREATE TABLE sightings(id integer PRIMARY KEY, species text); INSERT INTO sightings VALUES (1, 'auk'), (2, 'tern'), (3, 'auk')".into()
    ).await.unwrap();
    let result = writer
        .execute("SELECT species AS bird, id FROM sightings ORDER BY 1 DESC, 2 ASC".into())
        .await
        .unwrap();
    let id = result.statements[0]
        .edit
        .as_ref()
        .unwrap()
        .result_id
        .clone();
    let recipe = writer.describe_grid_result(id).unwrap();
    assert_eq!(recipe.sort[0].column, "species");
    assert_eq!(recipe.sort[1].column, "id");
    writer.disconnect().await.unwrap();

    let reader = DatabaseService::default();
    let mut config = fixture.config.clone();
    config.read_only = true;
    reader.connect(config).await.unwrap();
    let restored = reader.restore_grid_result(recipe).await.unwrap();
    let id = restored.statements[0]
        .edit
        .as_ref()
        .unwrap()
        .result_id
        .clone();
    let refreshed = reader.refresh_grid_result(id).await.unwrap();
    for result in [restored, refreshed] {
        let statement = &result.statements[0];
        assert!(statement.edit.as_ref().unwrap().read_only);
        assert_eq!(statement.columns[0].name, "bird");
        assert_eq!(
            statement.rows,
            [
                vec![json!("tern"), json!("2")],
                vec![json!("auk"), json!("1")],
                vec![json!("auk"), json!("3")],
            ]
        );
    }
}

#[tokio::test]
async fn covering_primary_keys_keep_included_columns_out_of_grid_identity() {
    let (_fixture, service) = PostgresFixture::start().await;
    service
        .execute(
            "CREATE TABLE covering_keys (
                id integer, tenant integer, note text, cached text,
                PRIMARY KEY (tenant, id) INCLUDE (cached)
             );
             INSERT INTO covering_keys VALUES (1, 1, 'first', NULL), (1, 2, 'second', NULL)"
                .into(),
        )
        .await
        .unwrap();
    let table = service
        .schema()
        .await
        .unwrap()
        .tables
        .into_iter()
        .find(|table| table.name == "covering_keys")
        .unwrap();
    let key_names: Vec<_> = table
        .columns
        .iter()
        .filter(|column| column.primary_key)
        .map(|column| column.name.as_str())
        .collect();
    assert_eq!(key_names, ["id", "tenant"]);

    let all = service
        .open_table("public".into(), "covering_keys".into())
        .await
        .unwrap();
    assert!(!all.statements[0].edit.as_ref().unwrap().columns[3].primary_key);
    let missing_key = service
        .execute("SELECT id, cached FROM covering_keys".into())
        .await
        .unwrap();
    assert!(missing_key.statements[0].edit.is_none());

    let projected = service
        .execute("SELECT tenant, id, note FROM covering_keys ORDER BY tenant".into())
        .await
        .unwrap();
    assert!(projected.statements[0].page.is_some());
    service
        .submit_grid(
            token(&projected),
            vec![GridChange::Update {
                row: 1,
                values: vec![value(2, "edited")],
            }],
        )
        .await
        .unwrap();
    service.finish_transaction(true).await.unwrap();
    let stored = service
        .execute("SELECT note FROM covering_keys ORDER BY tenant".into())
        .await
        .unwrap();
    assert_eq!(
        stored.statements[0].rows,
        [vec![json!("first")], vec![json!("edited")]]
    );
}

#[tokio::test]
async fn ambiguous_or_unidentified_queries_are_read_only_and_aliases_keep_provenance() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE safe_edits (id integer PRIMARY KEY, note text); INSERT INTO safe_edits VALUES (1, 'one'); CREATE TABLE no_key (note text); CREATE VIEW edit_view AS SELECT * FROM safe_edits".into()).await.unwrap();
    for sql in [
        "SELECT note FROM safe_edits",
        "SELECT * FROM no_key",
        "SELECT * FROM edit_view",
        "SELECT a.id, a.note FROM safe_edits a JOIN safe_edits b ON a.id=b.id",
        "SELECT a.id, a.note FROM safe_edits a, safe_edits b",
        "SELECT DISTINCT id, note FROM safe_edits",
        "SELECT id, count(*) FROM safe_edits GROUP BY id",
        "SELECT id, upper(note) FROM safe_edits",
        "SELECT * FROM safe_edits UNION ALL SELECT * FROM safe_edits",
        "WITH x AS (SELECT * FROM safe_edits) SELECT * FROM x",
        "SELECT * FROM safe_edits WHERE id IN (SELECT id FROM safe_edits)",
        "SELECT id, id, note FROM safe_edits",
        "SELECT * FROM safe_edits WHERE random() < 1",
        "SELECT 1",
        "SELECT * FROM safe_edits; SELECT * FROM safe_edits",
    ] {
        let result = service.execute(sql.into()).await.unwrap();
        assert!(
            result
                .statements
                .iter()
                .all(|statement| statement.edit.is_none()),
            "{sql} must not be editable"
        );
        assert!(
            result.statements[0].read_only_reason.is_some(),
            "{sql} must explain read-only status"
        );
    }
    let aliased = service.execute("SELECT id AS renamed_key, note AS renamed_note FROM safe_edits WHERE id IN (1, 2) ORDER BY id;".into()).await.unwrap();
    assert!(aliased.statements[0].edit.is_some());
    let changed = service
        .submit_grid(
            token(&aliased),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "alias edit")],
            }],
        )
        .await
        .unwrap();
    assert_eq!(changed.statements[0].columns[0].name, "renamed_key");
    assert_eq!(changed.statements[0].rows[0][1], json!("alias edit"));
    service.finish_transaction(false).await.unwrap();
}

#[tokio::test]
async fn tokens_are_scoped_to_sessions_bounded_and_rejected_after_replaced_tables() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE token_edits (id integer PRIMARY KEY, note text); INSERT INTO token_edits VALUES (1, 'original')".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "token_edits".into())
        .await
        .unwrap();
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    assert!(
        other
            .submit_grid(token(&initial), vec![GridChange::Delete { row: 0 }])
            .await
            .is_err()
    );
    for _ in 0..8 {
        service
            .open_table("public".into(), "token_edits".into())
            .await
            .unwrap();
    }
    assert!(
        service
            .submit_grid(token(&initial), vec![GridChange::Delete { row: 0 }])
            .await
            .is_err()
    );
    let newer = service
        .open_table("public".into(), "token_edits".into())
        .await
        .unwrap();
    other.execute("DROP TABLE token_edits; CREATE TABLE token_edits (id integer PRIMARY KEY, note text); INSERT INTO token_edits VALUES (1, 'original')".into()).await.unwrap();
    assert!(
        service
            .submit_grid(token(&newer), vec![GridChange::Delete { row: 0 }])
            .await
            .unwrap_err()
            .message
            .contains("replaced")
    );
    assert_eq!(
        other
            .execute("SELECT count(*) FROM token_edits".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("1")
    );
    let refreshed = service
        .open_table("public".into(), "token_edits".into())
        .await
        .unwrap();
    service.disconnect().await.unwrap();
    service.connect(fixture.config.clone()).await.unwrap();
    assert!(
        service
            .submit_grid(token(&refreshed), vec![GridChange::Delete { row: 0 }])
            .await
            .is_err()
    );
}

#[tokio::test]
async fn relation_swap_during_streaming_never_assigns_the_replacement_to_original_rows() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE race_edits (id integer PRIMARY KEY, note text); INSERT INTO race_edits SELECT g, repeat('x', 256) FROM generate_series(1, 120000) g".into()).await.unwrap();
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    let reading = service.execute("SELECT * FROM race_edits ORDER BY id".into());
    let replacing = async {
        let mut observed = false;
        for _ in 0..200 {
            let activity = other.execute("SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'SELECT count(*) FROM (%' AND query LIKE '%race_edits%' AND query LIKE '%birdsql_source%' AND state = 'active'".into()).await.unwrap();
            if activity.statements[0].rows[0][0] != json!("0") {
                observed = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(2)).await;
        }
        assert!(
            observed,
            "observe the streaming SELECT before concurrent DDL"
        );
        other.execute("DROP TABLE race_edits; CREATE TABLE race_edits (id integer PRIMARY KEY, note text); INSERT INTO race_edits VALUES (1, repeat('x', 256))".into()).await.unwrap();
    };
    let (initial, ()) = tokio::join!(reading, replacing);
    let initial = initial.unwrap();
    assert!(initial.statements[0].truncated);
    assert_eq!(initial.statements[0].rows.len(), 500);
    let error = service
        .submit_grid(token(&initial), vec![GridChange::Delete { row: 0 }])
        .await
        .unwrap_err();
    assert!(error.message.contains("replaced"));
    assert_eq!(
        other
            .execute("SELECT count(*) FROM race_edits".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("1")
    );
}

#[tokio::test]
async fn search_path_changes_cannot_redirect_an_old_result_or_its_refresh() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA alternate; CREATE TABLE public.same_name (id integer PRIMARY KEY, note text); CREATE TABLE alternate.same_name (id integer PRIMARY KEY, note text); INSERT INTO public.same_name VALUES (1, 'original'); INSERT INTO alternate.same_name VALUES (1, 'original'); SET search_path TO public".into()).await.unwrap();
    let initial = service
        .execute("SELECT * FROM same_name".into())
        .await
        .unwrap();
    service
        .execute("SET search_path TO alternate".into())
        .await
        .unwrap();
    let changed = service
        .submit_grid(
            token(&initial),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "updated original")],
            }],
        )
        .await
        .unwrap();
    assert_eq!(changed.statements[0].rows[0][1], json!("updated original"));
    service.finish_transaction(true).await.unwrap();

    assert_eq!(
        service
            .execute(
                "SELECT note FROM public.same_name; SELECT note FROM alternate.same_name".into()
            )
            .await
            .unwrap()
            .statements
            .iter()
            .map(|statement| statement.rows[0][0].clone())
            .collect::<Vec<_>>(),
        vec![json!("updated original"), json!("original")]
    );
}
