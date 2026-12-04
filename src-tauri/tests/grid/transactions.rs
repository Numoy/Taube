use super::support::PostgresFixture;
use super::{token, value};
use fieldwork_lib::database::{DatabaseService, TlsMode};
use fieldwork_lib::grid::GridChange;
use serde_json::json;

#[tokio::test]
async fn live_grid_actions_leave_manual_transactions_available_for_rollback() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute(
        "CREATE TABLE notes (id integer PRIMARY KEY, note text); INSERT INTO notes VALUES (1, 'saved')".into()
    ).await.unwrap();
    let result = service
        .open_table("public".into(), "notes".into())
        .await
        .unwrap();
    let statement = &result.statements[0];
    let page = statement.page.as_ref().unwrap();
    let edit = statement.edit.as_ref().unwrap();
    let spec = service
        .describe_grid_result(edit.result_id.clone())
        .unwrap();
    service
        .execute("BEGIN; UPDATE notes SET note = 'draft' WHERE id = 1".into())
        .await
        .unwrap();

    let errors = [
        service
            .grid_page(page.token.clone(), 0, 10, Vec::new())
            .await
            .unwrap_err(),
        service
            .refresh_grid_result(edit.result_id.clone())
            .await
            .unwrap_err(),
        service.restore_grid_result(spec.clone()).await.unwrap_err(),
    ];
    for error in errors {
        assert!(
            error.message.contains("active transaction"),
            "{}",
            error.message
        );
    }
    let unsaved = service
        .execute("SELECT note FROM notes WHERE id = 1".into())
        .await
        .unwrap();
    assert_eq!(unsaved.statements[0].rows, vec![vec![json!("draft")]]);

    let failed = service.execute("SELECT 1 / 0".into()).await.unwrap_err();
    assert_eq!(failed.code.as_deref(), Some("22012"));
    let submit = service
        .submit_grid(edit.token.clone(), vec![GridChange::Delete { row: 0 }])
        .await
        .unwrap_err();
    assert!(
        submit.message.contains("transaction has failed"),
        "{}",
        submit.message
    );
    let status = service.transaction_status().await.unwrap();
    assert_eq!(status.state, "failed");
    assert!(!status.grid_pending);

    service.finish_transaction(false).await.unwrap();
    let refreshed = service
        .refresh_grid_result(edit.result_id.clone())
        .await
        .unwrap();
    let restored = service.restore_grid_result(spec).await.unwrap();
    for result in [refreshed, restored] {
        assert_eq!(
            result.statements[0].rows,
            vec![vec![json!("1"), json!("saved")]]
        );
    }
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
    let status = service.transaction_status().await.unwrap();
    assert_eq!(status.state, "transaction");
    assert!(status.grid_pending);
    assert!(!status.connection_lost);
    assert!(service.connect(fixture.config.clone()).await.is_err());
    let rolled_back = service.finish_transaction(false).await.unwrap();
    assert_eq!(rolled_back.state, "idle");
    assert!(!rolled_back.grid_pending);
    assert!(rolled_back.connection_lost);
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
async fn submit_grid_clears_stale_notices_and_dead_idle_control_recovers() {
    let (fixture, service) = PostgresFixture::start().await;
    service
        .execute("CREATE TABLE notice_probe (id integer PRIMARY KEY, note text); INSERT INTO notice_probe VALUES (1, 'a')".into())
        .await
        .unwrap();
    let table = service
        .open_table("public".into(), "notice_probe".into())
        .await
        .unwrap();
    let with_notice = service
        .execute("DO $$ BEGIN RAISE NOTICE 'stale-prior-notice'; END $$".into())
        .await
        .unwrap();
    assert!(!with_notice.notices.is_empty());

    let updated = service
        .submit_grid(
            token(&table),
            vec![GridChange::Update {
                row: 0,
                values: vec![value(1, "b")],
            }],
        )
        .await
        .unwrap();
    assert!(
        !updated
            .notices
            .iter()
            .any(|n| n.contains("stale-prior-notice")),
        "{:?}",
        updated.notices
    );
    service.finish_transaction(true).await.unwrap();

    let query_pid: i32 = service
        .execute("SELECT pg_backend_pid()".into())
        .await
        .unwrap()
        .statements[0]
        .rows[0][0]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let observer = DatabaseService::default();
    observer.connect(fixture.config.clone()).await.unwrap();
    let terminated = observer
        .execute(format!(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND pid <> {query_pid} AND application_name LIKE 'BirdSQL%'"
        ))
        .await
        .unwrap();
    assert!(!terminated.statements[0].rows.is_empty());
    observer.disconnect().await.unwrap();

    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    service.connect(fixture.config.clone()).await.unwrap();
    let rows = service
        .execute("SELECT note FROM notice_probe WHERE id = 1".into())
        .await
        .unwrap();
    assert_eq!(rows.statements[0].rows[0][0], json!("b"));
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn losing_control_keeps_manual_writes_until_explicit_commit_or_rollback() {
    let (fixture, service) = PostgresFixture::start().await;
    service
        .execute("CREATE TABLE manual_writes (id int PRIMARY KEY)".into())
        .await
        .unwrap();
    let mut observer_config = tokio_postgres::Config::new();
    observer_config
        .host(&fixture.config.host)
        .port(fixture.config.port)
        .user(&fixture.config.user)
        .dbname(&fixture.config.database);
    let (observer, driver) = observer_config
        .connect(tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(driver);
    for id in 1..=2 {
        service
            .execute(format!("BEGIN; INSERT INTO manual_writes VALUES ({id})"))
            .await
            .unwrap();
        if id == 2 {
            assert!(service.execute("SELECT 1 / 0".into()).await.is_err());
        }
        let killed: bool = observer.query_one(
            "SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity WHERE application_name = 'BirdSQL' AND state = 'idle'",
            &[],
        ).await.unwrap().get(0);
        assert!(killed);
        let status = service.transaction_status().await.unwrap();
        assert_eq!(status.state, if id == 1 { "transaction" } else { "failed" });
        assert!(!status.connection_lost);
        assert!(!status.grid_pending);
        assert!(service.disconnect().await.is_err());
        assert!(service.connect(fixture.config.clone()).await.is_err());
        if id == 2 {
            assert!(service.finish_transaction(true).await.is_err());
        }
        let ended = service.finish_transaction(id == 1).await.unwrap();
        assert!(ended.connection_lost);
        assert_eq!(ended.state, "idle");
        let ids: Vec<i32> = observer
            .query_one("SELECT array_agg(id ORDER BY id) FROM manual_writes", &[])
            .await
            .unwrap()
            .get(0);
        assert_eq!(ids, vec![1]);
        if id == 1 {
            service.connect(fixture.config.clone()).await.unwrap();
        }
    }
}
