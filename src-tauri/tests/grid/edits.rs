use super::support::PostgresFixture;
use super::{token, value};
use fieldwork_lib::database::DatabaseService;
use fieldwork_lib::grid::{GridCell, GridChange, GridValue};
use serde_json::json;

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
