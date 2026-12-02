mod support;

use fieldwork_lib::database::{DatabaseService, QueryResult, TlsMode};
use fieldwork_lib::grid::{GridCell, GridChange, GridValue};
use serde_json::json;
use support::PostgresFixture;

fn token(result: &QueryResult) -> String {
    result.statements[0]
        .edit
        .as_ref()
        .expect("editable table result")
        .token
        .clone()
}

fn value(column: usize, text: &str) -> GridCell {
    GridCell {
        column,
        value: GridValue::Value { value: text.into() },
    }
}

#[tokio::test]
async fn grid_submit_edit_insert_delete_defaults_generated_and_rollback_are_real_transactions() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE edits (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL DEFAULT 'new', note text, doubled integer GENERATED ALWAYS AS (id * 2) STORED); INSERT INTO edits (name, note) VALUES ('old', 'keep'), ('remove', NULL)".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "edits".into())
        .await
        .unwrap();
    let descriptor = initial.statements[0].edit.as_ref().unwrap();
    assert!(descriptor.columns[0].generated);
    assert!(descriptor.columns[0].has_default);
    assert!(descriptor.columns[3].generated);
    let result = service
        .submit_grid(
            token(&initial),
            vec![
                GridChange::Update {
                    row: 0,
                    values: vec![
                        value(1, "O'Brien'; DROP TABLE edits; --"),
                        GridCell {
                            column: 2,
                            value: GridValue::Null,
                        },
                    ],
                },
                GridChange::Delete { row: 1 },
                GridChange::Insert { values: vec![] },
            ],
        )
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows.len(), 2);
    assert_eq!(
        result.statements[0].rows[0],
        vec![
            json!("1"),
            json!("O'Brien'; DROP TABLE edits; --"),
            json!(null),
            json!("2")
        ]
    );
    assert_eq!(
        result.statements[0].rows[1],
        vec![json!("3"), json!("new"), json!(null), json!("6")]
    );
    let status = service.transaction_status().await.unwrap();
    assert_eq!(status.state, "transaction");
    assert!(status.grid_pending);
    assert!(service.disconnect().await.is_err());
    assert!(service.connect(fixture.config.clone()).await.is_err());
    assert!(service.disconnect_after(|| Ok(())).await.is_err());
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    assert_eq!(
        other
            .execute("SELECT name FROM edits ORDER BY id".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("old")], vec![json!("remove")]]
    );
    service.finish_transaction(false).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT name FROM edits ORDER BY id".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("old")], vec![json!("remove")]]
    );
    assert!(
        service
            .submit_grid(token(&result), vec![GridChange::Delete { row: 0 }])
            .await
            .is_err()
    );
}

#[tokio::test]
async fn composite_quoted_keys_primary_key_edits_types_nulls_and_commit_persist() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA \"Odd Schema\"; CREATE TABLE \"Odd Schema\".\"Odd\"\"Table\" (\"Key one\" integer, \"Key two\" text, \"Payload\" jsonb, \"Bytes\" bytea, PRIMARY KEY (\"Key one\", \"Key two\")); INSERT INTO \"Odd Schema\".\"Odd\"\"Table\" VALUES (1, 'a', '{\"x\":1}', '\\x0102')".into()).await.unwrap();
    let initial = service
        .open_table("Odd Schema".into(), "Odd\"Table".into())
        .await
        .unwrap();
    let updated = service
        .submit_grid(
            token(&initial),
            vec![GridChange::Update {
                row: 0,
                values: vec![
                    value(0, "2"),
                    value(1, "key'quoted"),
                    value(2, "{\"sql\":\"DROP TABLE ignored\"}"),
                    value(3, "\\x00ff"),
                ],
            }],
        )
        .await
        .unwrap();
    assert_eq!(updated.statements[0].rows[0][0], json!("2"));
    service.finish_transaction(true).await.unwrap();
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    let persisted = other
        .open_table("Odd Schema".into(), "Odd\"Table".into())
        .await
        .unwrap();
    assert_eq!(persisted.statements[0].rows[0][1], json!("key'quoted"));
    assert_eq!(persisted.statements[0].rows[0][3], json!("\\x00ff"));
    assert!(
        service
            .submit_grid(token(&initial), vec![GridChange::Delete { row: 0 }])
            .await
            .is_err()
    );
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
}

#[tokio::test]
async fn conflicts_and_invalid_values_roll_back_the_entire_submission() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE atomic_edits (id integer PRIMARY KEY, note text NOT NULL, amount integer CHECK (amount > 0)); INSERT INTO atomic_edits VALUES (1, 'one', 1), (2, 'two', 2)".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "atomic_edits".into())
        .await
        .unwrap();
    let invalid = service
        .submit_grid(
            token(&initial),
            vec![
                GridChange::Update {
                    row: 0,
                    values: vec![value(1, "must roll back")],
                },
                GridChange::Update {
                    row: 1,
                    values: vec![value(2, "-1")],
                },
            ],
        )
        .await
        .unwrap_err();
    assert_eq!(invalid.code.as_deref(), Some("23514"));
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    assert_eq!(
        service
            .execute("SELECT note FROM atomic_edits ORDER BY id".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("one")
    );
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    other
        .execute("UPDATE atomic_edits SET note = 'concurrent change' WHERE id = 2".into())
        .await
        .unwrap();
    let conflict = service
        .submit_grid(
            token(&initial),
            vec![
                GridChange::Update {
                    row: 0,
                    values: vec![value(1, "also roll back")],
                },
                GridChange::Delete { row: 1 },
            ],
        )
        .await
        .unwrap_err();
    assert!(conflict.message.contains("since it was loaded"));
    assert_eq!(
        service
            .execute("SELECT note FROM atomic_edits ORDER BY id".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("one")], vec![json!("concurrent change")]]
    );
}

#[tokio::test]
async fn existing_sql_transactions_are_preserved_and_failed_transactions_cannot_commit() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE manual_edits (id integer PRIMARY KEY, note text NOT NULL); INSERT INTO manual_edits VALUES (1, 'initial')".into()).await.unwrap();
    service
        .execute("BEGIN; INSERT INTO manual_edits VALUES (2, 'sql change')".into())
        .await
        .unwrap();
    let initial = service
        .open_table("public".into(), "manual_edits".into())
        .await
        .unwrap();
    assert!(
        service
            .submit_grid(
                token(&initial),
                vec![GridChange::Update {
                    row: 0,
                    values: vec![value(0, "2")]
                }]
            )
            .await
            .is_err()
    );
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    assert_eq!(
        service
            .execute("SELECT count(*) FROM manual_edits".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("2")
    );
    let changed = service
        .submit_grid(
            token(&initial),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "grid change")],
            }],
        )
        .await
        .unwrap();
    assert!(service.execute("SELECT 1/0".into()).await.is_err());
    assert_eq!(service.transaction_status().await.unwrap().state, "failed");
    assert!(service.finish_transaction(true).await.is_err());
    assert!(service.transaction_status().await.unwrap().grid_pending);
    service.finish_transaction(false).await.unwrap();
    assert!(
        service
            .submit_grid(token(&changed), vec![GridChange::Delete { row: 0 }])
            .await
            .is_err()
    );
    assert_eq!(
        service
            .execute("SELECT note FROM manual_edits".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("initial")]]
    );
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
async fn generated_nonnullable_and_duplicate_changes_are_rejected_before_opening_transactions() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE validations (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, note text NOT NULL DEFAULT 'default'); INSERT INTO validations (note) VALUES ('one')".into()).await.unwrap();
    let result = service
        .open_table("public".into(), "validations".into())
        .await
        .unwrap();
    for changes in [
        vec![GridChange::Update {
            row: 0,
            values: vec![value(0, "9")],
        }],
        vec![GridChange::Update {
            row: 0,
            values: vec![GridCell {
                column: 1,
                value: GridValue::Null,
            }],
        }],
        vec![GridChange::Update {
            row: 0,
            values: vec![value(1, "a"), value(1, "b")],
        }],
        vec![GridChange::Delete { row: 0 }, GridChange::Delete { row: 0 }],
        vec![GridChange::Delete { row: 99 }],
        vec![GridChange::Update {
            row: 0,
            values: vec![value(99, "x")],
        }],
        vec![GridChange::Insert {
            values: vec![value(1, "zero\0byte")],
        }],
    ] {
        assert!(service.submit_grid(token(&result), changes).await.is_err());
        assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    }
    let reset = service
        .submit_grid(
            token(&result),
            vec![GridChange::Update {
                row: 0,
                values: vec![GridCell {
                    column: 1,
                    value: GridValue::Default,
                }],
            }],
        )
        .await
        .unwrap();
    assert_eq!(reset.statements[0].rows[0][1], json!("default"));
    service.finish_transaction(false).await.unwrap();
}

#[tokio::test]
async fn grid_transactions_survive_tls_and_independent_connection_probes() {
    let (mut fixture, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    fixture.enable_tls();
    let mut config = fixture.config.clone();
    config.tls = TlsMode::Require;
    service.connect(config.clone()).await.unwrap();
    service.execute("CREATE TABLE tls_edits (id integer PRIMARY KEY, note text); INSERT INTO tls_edits VALUES (1, 'before')".into()).await.unwrap();
    let result = service
        .open_table("public".into(), "tls_edits".into())
        .await
        .unwrap();
    service
        .submit_grid(
            token(&result),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "after")],
            }],
        )
        .await
        .unwrap();
    DatabaseService::test_connection(config).await.unwrap();
    assert!(service.transaction_status().await.unwrap().grid_pending);
    service.finish_transaction(true).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT note FROM tls_edits".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("after")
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

#[tokio::test]
async fn independent_grid_results_submit_sequentially_and_windows_commit_independently() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE first_grid (id integer PRIMARY KEY, note text); CREATE TABLE second_grid (id integer PRIMARY KEY, note text); INSERT INTO first_grid VALUES (1, 'before'); INSERT INTO second_grid VALUES (1, 'before')".into()).await.unwrap();
    let first = service
        .open_table("public".into(), "first_grid".into())
        .await
        .unwrap();
    let second = service
        .open_table("public".into(), "second_grid".into())
        .await
        .unwrap();
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    let other_result = other
        .open_table("public".into(), "second_grid".into())
        .await
        .unwrap();
    other
        .submit_grid(
            token(&other_result),
            vec![GridChange::Insert {
                values: vec![value(0, "2"), value(1, "other window")],
            }],
        )
        .await
        .unwrap();
    service
        .submit_grid(
            token(&first),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "first update")],
            }],
        )
        .await
        .unwrap();
    service
        .submit_grid(
            token(&second),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "second update")],
            }],
        )
        .await
        .unwrap();
    service.finish_transaction(true).await.unwrap();
    assert!(other.transaction_status().await.unwrap().grid_pending);
    assert_eq!(
        other
            .execute("SELECT note FROM second_grid ORDER BY id".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("second update")], vec![json!("other window")]]
    );
    other.finish_transaction(false).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT note FROM first_grid; SELECT note FROM second_grid".into())
            .await
            .unwrap()
            .statements
            .iter()
            .map(|statement| statement.rows.clone())
            .collect::<Vec<_>>(),
        vec![
            vec![vec![json!("first update")]],
            vec![vec![json!("second update")]]
        ]
    );
}

#[tokio::test]
async fn terminated_query_sessions_report_lost_work_and_allow_reconnection() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE lost_edits (id integer PRIMARY KEY, note text); INSERT INTO lost_edits VALUES (1, 'before')".into()).await.unwrap();
    let backend = service
        .execute("SELECT pg_backend_pid()".into())
        .await
        .unwrap()
        .statements[0]
        .rows[0][0]
        .as_str()
        .unwrap()
        .parse::<i32>()
        .unwrap();
    let initial = service
        .open_table("public".into(), "lost_edits".into())
        .await
        .unwrap();
    service
        .submit_grid(
            token(&initial),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "lost update")],
            }],
        )
        .await
        .unwrap();
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    other
        .execute(format!("SELECT pg_terminate_backend({backend})"))
        .await
        .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    let status = service.transaction_status().await.unwrap();
    assert!(status.connection_lost);
    assert!(!status.grid_pending);
    assert_eq!(status.state, "idle");
    service.connect(fixture.config.clone()).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT note FROM lost_edits".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("before")
    );
    assert!(
        service
            .submit_grid(token(&initial), vec![GridChange::Delete { row: 0 }])
            .await
            .is_err()
    );
}

#[tokio::test]
async fn terminated_control_sessions_still_allow_explicit_rollback_of_live_grid_writes() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE control_edits (id integer PRIMARY KEY, note text); INSERT INTO control_edits VALUES (1, 'before')".into()).await.unwrap();
    let pids = service.execute("SELECT pid FROM pg_stat_activity WHERE application_name = 'BirdSQL' AND pid <> pg_backend_pid()".into()).await.unwrap();
    assert_eq!(pids.statements[0].rows.len(), 1);
    let control = pids.statements[0].rows[0][0]
        .as_str()
        .unwrap()
        .parse::<i32>()
        .unwrap();
    let initial = service
        .open_table("public".into(), "control_edits".into())
        .await
        .unwrap();
    service
        .submit_grid(
            token(&initial),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "pending update")],
            }],
        )
        .await
        .unwrap();
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    other
        .execute(format!("SELECT pg_terminate_backend({control})"))
        .await
        .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    assert!(service.transaction_status().await.is_err());
    assert!(service.connect(fixture.config.clone()).await.is_err());
    service.finish_transaction(false).await.unwrap();
    service.connect(fixture.config.clone()).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT note FROM control_edits".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("before")
    );
}

#[tokio::test]
async fn sql_rollback_to_savepoint_keeps_submitted_grid_changes_protected() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE savepoint_edits (id integer PRIMARY KEY, note text); INSERT INTO savepoint_edits VALUES (1, 'before')".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "savepoint_edits".into())
        .await
        .unwrap();
    service
        .submit_grid(
            token(&initial),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "pending")],
            }],
        )
        .await
        .unwrap();
    service
        .execute("SAVEPOINT later; SELECT 1; ROLLBACK TO SAVEPOINT later".into())
        .await
        .unwrap();
    assert!(service.transaction_status().await.unwrap().grid_pending);
    assert!(service.disconnect().await.is_err());
    service.finish_transaction(true).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT note FROM savepoint_edits".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("pending")
    );
}

#[tokio::test]
async fn array_grid_columns_report_the_element_delimiter_and_accept_box_edits() {
    let (_fixture, service) = PostgresFixture::start().await;
    service
        .execute("CREATE TABLE shapes (id integer PRIMARY KEY, boxes box[], labels text[])".into())
        .await
        .unwrap();
    let initial = service
        .open_table("public".into(), "shapes".into())
        .await
        .unwrap();
    let columns = &initial.statements[0].edit.as_ref().unwrap().columns;
    assert_eq!(columns[0].array_delimiter, None);
    assert_eq!(columns[1].array_delimiter, Some(';'));
    assert_eq!(columns[2].array_delimiter, Some(','));
    let edited = service
        .submit_grid(
            token(&initial),
            vec![GridChange::Insert {
                values: vec![value(0, "1"), value(1, r#"{"(1,1),(0,0)";"(3,3),(2,2)"}"#)],
            }],
        )
        .await
        .unwrap();
    assert_eq!(
        edited.statements[0].rows[0][1],
        json!("{(1,1),(0,0);(3,3),(2,2)}")
    );
    service.finish_transaction(false).await.unwrap();
}

#[tokio::test]
async fn optimistic_matching_normalizes_postgres_text_protocol_booleans_char_arrays_and_domains() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TYPE mood AS ENUM ('calm', 'busy'); CREATE DOMAIN positive_value AS integer CHECK (VALUE > 0); CREATE TABLE typed_edits (id integer PRIMARY KEY, enabled boolean, fixed character(4), items integer[], mood mood, amount positive_value); INSERT INTO typed_edits VALUES (1, true, 'x', ARRAY[1,2], 'calm', 1)".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "typed_edits".into())
        .await
        .unwrap();
    assert_eq!(initial.statements[0].rows[0][1], json!("t"));
    let changed = service
        .submit_grid(
            token(&initial),
            vec![GridChange::Update {
                row: 0,
                values: vec![
                    value(1, "false"),
                    value(2, "y"),
                    value(3, "{3,4}"),
                    value(4, "busy"),
                    value(5, "2"),
                ],
            }],
        )
        .await
        .unwrap();
    assert_eq!(changed.statements[0].rows[0][1], json!("f"));
    assert_eq!(changed.statements[0].rows[0][2], json!("y   "));
    assert_eq!(changed.statements[0].rows[0][3], json!("{3,4}"));
    service
        .submit_grid(token(&changed), vec![GridChange::Delete { row: 0 }])
        .await
        .unwrap();
    service.finish_transaction(false).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT count(*) FROM typed_edits".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("1")
    );
}

#[tokio::test]
async fn deferred_commit_failures_leave_no_silent_commit_and_status_tracks_actual_rollback() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE deferred_edits (id integer PRIMARY KEY, code integer, CONSTRAINT unique_code UNIQUE (code) DEFERRABLE INITIALLY DEFERRED); INSERT INTO deferred_edits VALUES (1, 1), (2, 2)".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "deferred_edits".into())
        .await
        .unwrap();
    service
        .submit_grid(
            token(&initial),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "2")],
            }],
        )
        .await
        .unwrap();
    let error = service.finish_transaction(true).await.unwrap_err();
    assert_eq!(error.code.as_deref(), Some("23505"));
    let status = service.transaction_status().await.unwrap();
    assert_eq!(status.state, "idle");
    assert!(!status.grid_pending);
    assert!(
        service
            .submit_grid(token(&initial), vec![GridChange::Delete { row: 0 }])
            .await
            .is_err()
    );
    assert_eq!(
        service
            .execute("SELECT code FROM deferred_edits ORDER BY id".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("1")], vec![json!("2")]]
    );
}

#[tokio::test]
async fn canceling_a_locked_grid_submission_restores_the_previous_sql_transaction() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE locked_edits (id integer PRIMARY KEY, note text); INSERT INTO locked_edits VALUES (1, 'before')".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "locked_edits".into())
        .await
        .unwrap();
    service.execute("BEGIN; CREATE TEMP TABLE preserved_sql (value integer); INSERT INTO preserved_sql VALUES (42)".into()).await.unwrap();
    let locker = DatabaseService::default();
    locker.connect(fixture.config.clone()).await.unwrap();
    locker
        .execute("BEGIN; UPDATE locked_edits SET note = 'other' WHERE id = 1".into())
        .await
        .unwrap();
    let observer = DatabaseService::default();
    observer.connect(fixture.config.clone()).await.unwrap();
    let submitting = service.submit_grid(
        token(&initial),
        vec![GridChange::Update {
            row: 0,
            values: vec![value(1, "blocked")],
        }],
    );
    let canceling = async {
        for _ in 0..100 {
            let waiting = observer.execute("SELECT count(*) FROM pg_stat_activity WHERE application_name = 'BirdSQL' AND wait_event_type = 'Lock' AND query LIKE 'UPDATE %locked_edits%'".into()).await.unwrap();
            if waiting.statements[0].rows[0][0] != json!("0") {
                assert!(service.cancel().await.unwrap());
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        panic!("observe a locked grid UPDATE before cancellation");
    };
    let (submitted, ()) = tokio::join!(submitting, canceling);
    assert_eq!(submitted.unwrap_err().code.as_deref(), Some("57014"));
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    assert_eq!(
        service
            .execute("SELECT value FROM preserved_sql".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("42")
    );
    locker.finish_transaction(false).await.unwrap();
    service.finish_transaction(false).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT note FROM locked_edits".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("before")
    );
}

#[tokio::test]
async fn sql_commit_rollback_and_case_expressions_reconcile_pending_work_without_false_boundaries()
{
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE sql_controls (id integer PRIMARY KEY, note text); INSERT INTO sql_controls VALUES (1, 'before')".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "sql_controls".into())
        .await
        .unwrap();
    service
        .submit_grid(
            token(&initial),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "committed")],
            }],
        )
        .await
        .unwrap();
    service
        .execute("SELECT CASE WHEN id = 1 THEN note ELSE 'other' END FROM sql_controls".into())
        .await
        .unwrap();
    assert!(service.transaction_status().await.unwrap().grid_pending);
    assert!(service.disconnect().await.is_err());
    service.execute("COMMIT".into()).await.unwrap();
    service.disconnect().await.unwrap();
    service.connect(fixture.config.clone()).await.unwrap();
    let committed = service
        .open_table("public".into(), "sql_controls".into())
        .await
        .unwrap();
    assert_eq!(committed.statements[0].rows[0][1], json!("committed"));
    service
        .submit_grid(
            token(&committed),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "rolled back")],
            }],
        )
        .await
        .unwrap();
    service.execute("ROLLBACK".into()).await.unwrap();
    service.disconnect().await.unwrap();
    service.connect(fixture.config.clone()).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT note FROM sql_controls".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("committed")
    );
    assert!(
        service
            .submit_grid(token(&committed), vec![GridChange::Delete { row: 0 }])
            .await
            .is_err()
    );
}

#[tokio::test]
async fn row_level_security_and_limited_roles_apply_to_grid_reads_and_atomic_writes() {
    let (fixture, owner) = PostgresFixture::start().await;
    owner.execute("CREATE ROLE grid_limited LOGIN; CREATE TABLE rls_edits (id integer PRIMARY KEY, tenant text NOT NULL, note text); INSERT INTO rls_edits VALUES (1, 'visible', 'before'), (2, 'hidden', 'secret'); ALTER TABLE rls_edits ENABLE ROW LEVEL SECURITY; CREATE POLICY limited_rows ON rls_edits USING (tenant = 'visible') WITH CHECK (tenant = 'visible'); GRANT SELECT, INSERT, UPDATE, DELETE ON rls_edits TO grid_limited".into()).await.unwrap();
    let limited = DatabaseService::default();
    let mut config = fixture.config.clone();
    config.user = "grid_limited".into();
    limited.connect(config).await.unwrap();
    let initial = limited
        .open_table("public".into(), "rls_edits".into())
        .await
        .unwrap();
    assert_eq!(
        initial.statements[0].rows,
        vec![vec![json!("1"), json!("visible"), json!("before")]]
    );
    assert!(
        limited
            .submit_grid(token(&initial), vec![GridChange::Delete { row: 1 }])
            .await
            .is_err()
    );
    let changed = limited
        .submit_grid(
            token(&initial),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(2, "allowed")],
            }],
        )
        .await
        .unwrap();
    limited.finish_transaction(true).await.unwrap();
    assert_eq!(changed.statements[0].rows[0][2], json!("allowed"));
    let current = limited
        .open_table("public".into(), "rls_edits".into())
        .await
        .unwrap();
    let forbidden = limited
        .submit_grid(
            token(&current),
            vec![
                GridChange::Update {
                    row: 0,
                    values: vec![value(2, "must roll back")],
                },
                GridChange::Insert {
                    values: vec![value(0, "3"), value(1, "hidden"), value(2, "forbidden")],
                },
            ],
        )
        .await
        .unwrap_err();
    assert_eq!(forbidden.code.as_deref(), Some("42501"));
    assert_eq!(limited.transaction_status().await.unwrap().state, "idle");
    assert_eq!(
        owner
            .execute("SELECT note FROM rls_edits ORDER BY id".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("allowed")], vec![json!("secret")]]
    );
    owner
        .execute("UPDATE rls_edits SET tenant = 'hidden' WHERE id = 1".into())
        .await
        .unwrap();
    assert!(
        limited
            .submit_grid(token(&current), vec![GridChange::Delete { row: 0 }])
            .await
            .unwrap_err()
            .message
            .contains("since it was loaded")
    );
    assert_eq!(
        owner
            .execute("SELECT count(*) FROM rls_edits".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("2")
    );
}

#[tokio::test]
async fn delete_before_primary_key_update_reuses_the_key_in_one_manual_submission() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE reused_keys (id integer PRIMARY KEY, note text); INSERT INTO reused_keys VALUES (1, 'keep'), (2, 'remove')".into()).await.unwrap();
    let initial = service
        .execute("SELECT * FROM reused_keys ORDER BY id".into())
        .await
        .unwrap();
    let submitted = service
        .submit_grid(
            token(&initial),
            vec![
                GridChange::Delete { row: 1 },
                GridChange::Update {
                    row: 0,
                    values: vec![value(0, "2")],
                },
            ],
        )
        .await
        .unwrap();
    assert_eq!(
        submitted.statements[0].rows,
        vec![vec![json!("2"), json!("keep")]]
    );
    let status = service.transaction_status().await.unwrap();
    assert_eq!(status.state, "transaction");
    assert!(status.grid_pending);
    let observer = DatabaseService::default();
    observer.connect(fixture.config.clone()).await.unwrap();
    assert_eq!(
        observer
            .execute("SELECT * FROM reused_keys ORDER BY id".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![
            vec![json!("1"), json!("keep")],
            vec![json!("2"), json!("remove")]
        ]
    );
    service.finish_transaction(true).await.unwrap();
    assert_eq!(
        observer
            .execute("SELECT * FROM reused_keys ORDER BY id".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("2"), json!("keep")]]
    );
}
