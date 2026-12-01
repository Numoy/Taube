mod support;

use fieldwork_lib::database::{AppError, DatabaseService, TlsMode};
use fieldwork_lib::grid::{GridCell, GridChange, GridValue};
use fieldwork_lib::windows::ProjectWindows;
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use support::PostgresFixture;

async fn consoles(
    fixture: &PostgresFixture,
) -> (
    Arc<ProjectWindows>,
    Arc<DatabaseService>,
    Arc<DatabaseService>,
) {
    let windows = Arc::new(ProjectWindows::default());
    windows.bind("main", "project").unwrap();
    let first = windows
        .open_database_session("main", Some("first"))
        .unwrap();
    let second = windows
        .open_database_session("main", Some("second"))
        .unwrap();
    first.connect(fixture.config.clone()).await.unwrap();
    second.connect(fixture.config.clone()).await.unwrap();
    (windows, first, second)
}

#[tokio::test]
async fn consoles_keep_transactions_live_results_and_connection_identity_independent() {
    let (mut fixture, observer) = PostgresFixture::start().await;
    drop(observer);
    fixture.config.ssl_root_cert = Some(fixture.enable_tls().to_string_lossy().into_owned());
    fixture.config.tls = TlsMode::VerifyCa;
    let observer = DatabaseService::default();
    observer.connect(fixture.config.clone()).await.unwrap();
    observer.execute("CREATE TABLE records (id integer PRIMARY KEY, note text); INSERT INTO records VALUES (1, 'original'), (2, 'second')".into()).await.unwrap();
    let (windows, first, second) = consoles(&fixture).await;
    let info = first.connect(fixture.config.clone()).await.unwrap();
    assert!(Arc::ptr_eq(
        &first,
        &windows
            .database_by_connection("main", &info.session_id)
            .unwrap()
    ));
    let result = first
        .open_table("public".into(), "records".into())
        .await
        .unwrap();
    let descriptor = result.statements[0].edit.as_ref().unwrap();
    first
        .manage_grid_results(vec![descriptor.result_id.clone()], vec![])
        .unwrap();
    assert!(
        second
            .describe_grid_result(descriptor.result_id.clone())
            .is_err()
    );
    first
        .submit_grid(
            descriptor.token.clone(),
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
    second.execute("BEGIN; CREATE TEMP TABLE second_marker (id integer); INSERT INTO second_marker VALUES (42)".into()).await.unwrap();
    assert!(windows.verify_idle("main").await.is_err());
    let statuses = windows.database_session_statuses("main").await.unwrap();
    assert!(
        statuses
            .iter()
            .find(|status| status.session_id.is_none())
            .unwrap()
            .transaction
            .is_none()
    );
    assert!(
        statuses
            .iter()
            .find(|status| status.session_id.as_deref() == Some("first"))
            .unwrap()
            .transaction
            .as_ref()
            .unwrap()
            .grid_pending
    );
    assert_eq!(
        statuses
            .iter()
            .find(|status| status.session_id.as_deref() == Some("second"))
            .unwrap()
            .transaction
            .as_ref()
            .unwrap()
            .state,
        "transaction"
    );
    first.finish_transaction(true).await.unwrap();
    assert_eq!(
        second.transaction_status().await.unwrap().state,
        "transaction"
    );
    assert_eq!(
        second
            .execute("SELECT id FROM second_marker".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("42")]]
    );
    assert_eq!(
        observer
            .execute("SELECT note FROM records WHERE id = 1".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("pending")]]
    );
    second.finish_transaction(false).await.unwrap();
    windows.verify_idle("main").await.unwrap();
    let refreshed = first
        .refresh_grid_result(descriptor.result_id.clone())
        .await
        .unwrap();
    assert_eq!(refreshed.statements[0].rows[0][1], json!("pending"));
    windows
        .close_database_session("main", "second")
        .await
        .unwrap();
    assert!(second.connect(fixture.config.clone()).await.is_err());
    assert!(
        first
            .describe_grid_result(descriptor.result_id.clone())
            .is_ok()
    );
    windows
        .close_database_session("main", "first")
        .await
        .unwrap();
}

#[tokio::test]
async fn project_transitions_protect_every_console_and_preserve_sessions_on_failure() {
    let (fixture, _) = PostgresFixture::start().await;
    let (windows, first, second) = consoles(&fixture).await;
    first
        .execute(
            "CREATE TEMP TABLE first_marker (id integer); INSERT INTO first_marker VALUES (1)"
                .into(),
        )
        .await
        .unwrap();
    second.execute("BEGIN; CREATE TEMP TABLE second_marker (id integer); INSERT INTO second_marker VALUES (2)".into()).await.unwrap();
    let mutated = AtomicBool::new(false);
    let blocked = windows
        .disconnect_after("main", || {
            mutated.store(true, Ordering::Relaxed);
            Ok(())
        })
        .await;
    assert!(blocked.unwrap_err().contains("Commit or roll back"));
    assert!(!mutated.load(Ordering::Relaxed));
    assert_eq!(
        first
            .execute("SELECT id FROM first_marker".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("1")]]
    );
    assert_eq!(
        second
            .execute("SELECT id FROM second_marker".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("2")]]
    );
    second.finish_transaction(false).await.unwrap();
    windows.verify_idle("main").await.unwrap();
    assert_eq!(
        windows
            .disconnect_after("main", || Err::<(), _>("Save failed".into()))
            .await
            .unwrap_err(),
        "Save failed"
    );
    assert!(
        first
            .execute("SELECT id FROM first_marker".into())
            .await
            .is_ok()
    );
    assert!(second.execute("SELECT 2".into()).await.is_ok());
    let default = windows.database("main").unwrap();
    windows.disconnect_after("main", || Ok(())).await.unwrap();
    assert!(first.connect(fixture.config.clone()).await.is_err());
    assert!(second.connect(fixture.config.clone()).await.is_err());
    assert!(default.connect(fixture.config.clone()).await.is_err());
    assert!(windows.database_session("main", Some("first")).is_err());
    let replacement = windows
        .open_database_session("main", Some("first"))
        .unwrap();
    replacement.connect(fixture.config.clone()).await.unwrap();
    assert!(!Arc::ptr_eq(&first, &replacement));
    replacement.disconnect().await.unwrap();
}

#[tokio::test]
async fn closing_or_reconnecting_cannot_silently_rollback_explicit_transactions() {
    let (fixture, _) = PostgresFixture::start().await;
    let (windows, first, second) = consoles(&fixture).await;
    first
        .execute(
            "BEGIN; CREATE TEMP TABLE pending (id integer); INSERT INTO pending VALUES (7)".into(),
        )
        .await
        .unwrap();
    assert!(
        windows
            .close_database_session("main", "first")
            .await
            .is_err()
    );
    assert!(windows.verify_idle("main").await.is_err());
    assert!(first.disconnect().await.is_err());
    assert!(first.connect(fixture.config.clone()).await.is_err());
    assert_eq!(
        first
            .execute("SELECT id FROM pending".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("7")]]
    );
    assert!(first.execute("SELECT 1 / 0".into()).await.is_err());
    assert!(
        windows
            .close_database_session("main", "first")
            .await
            .is_err()
    );
    assert_eq!(first.transaction_status().await.unwrap().state, "failed");
    assert!(second.execute("SELECT 2".into()).await.is_ok());
    first.finish_transaction(false).await.unwrap();
    windows.verify_idle("main").await.unwrap();
    windows
        .close_database_session("main", "first")
        .await
        .unwrap();
    assert!(first.execute("SELECT 1".into()).await.is_err());
    assert!(second.execute("SELECT 2".into()).await.is_ok());
    second.disconnect().await.unwrap();
}

#[tokio::test]
async fn cancellation_and_busy_checks_are_scoped_to_the_original_console() {
    let (fixture, _) = PostgresFixture::start().await;
    let (windows, first, second) = consoles(&fixture).await;
    let running = first.clone();
    let query = tokio::spawn(async move { running.execute("SELECT pg_sleep(30)".into()).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(
        windows
            .close_database_session("main", "first")
            .await
            .is_err()
    );
    assert!(windows.verify_idle("main").await.is_err());
    let statuses = windows.database_session_statuses("main").await.unwrap();
    assert!(
        statuses
            .iter()
            .find(|status| status.session_id.as_deref() == Some("first"))
            .unwrap()
            .error
            .is_some()
    );
    assert!(!second.cancel().await.unwrap());
    assert_eq!(
        second.execute("SELECT 9".into()).await.unwrap().statements[0].rows,
        vec![vec![json!("9")]]
    );
    assert!(first.cancel().await.unwrap());
    assert_eq!(
        query.await.unwrap().unwrap_err().code.as_deref(),
        Some("57014")
    );
    windows
        .close_database_session("main", "first")
        .await
        .unwrap();
    windows
        .close_database_session("main", "second")
        .await
        .unwrap();
}

#[tokio::test]
async fn database_tools_guard_all_console_transactions_and_release_guards_on_failure() {
    let (fixture, _) = PostgresFixture::start().await;
    let (windows, first, second) = consoles(&fixture).await;
    second.execute("BEGIN".into()).await.unwrap();
    let ran = AtomicBool::new(false);
    assert!(
        windows
            .run_database_tool("main", async {
                ran.store(true, Ordering::Relaxed);
                Ok(())
            })
            .await
            .is_err()
    );
    assert!(!ran.load(Ordering::Relaxed));
    second.finish_transaction(false).await.unwrap();
    windows.verify_idle("main").await.unwrap();
    let error = windows
        .run_database_tool("main", async {
            assert!(
                windows
                    .open_database_session("main", Some("third"))
                    .is_err()
            );
            assert!(first.execute("SELECT 1".into()).await.is_err());
            assert!(second.execute("SELECT 2".into()).await.is_err());
            Err::<(), _>(AppError::message("Tool failed"))
        })
        .await
        .unwrap_err();
    assert_eq!(error.message, "Tool failed");
    assert!(windows.open_database_session("main", Some("third")).is_ok());
    assert!(first.execute("SELECT 1".into()).await.is_ok());
    assert!(second.execute("SELECT 2".into()).await.is_ok());
    first.disconnect().await.unwrap();
    second.disconnect().await.unwrap();
}

#[tokio::test]
async fn closing_failed_and_deactivated_sessions_releases_registry_capacity() {
    let (fixture, _) = PostgresFixture::start().await;
    let windows = ProjectWindows::default();
    windows.bind("main", "project").unwrap();
    windows
        .close_database_session("main", "never-connected")
        .await
        .unwrap();
    let mut invalid = fixture.config.clone();
    invalid.host.clear();
    for index in 0..70 {
        let id = format!("failed-{index}");
        let session = windows.open_database_session("main", Some(&id)).unwrap();
        assert!(session.connect(invalid.clone()).await.is_err());
        windows.close_database_session("main", &id).await.unwrap();
        windows.close_database_session("main", &id).await.unwrap();
        assert!(session.connect(fixture.config.clone()).await.is_err());
    }
    let session = windows
        .open_database_session("main", Some("deactivated"))
        .unwrap();
    session.connect(fixture.config.clone()).await.unwrap();
    session.disconnect().await.unwrap();
    windows
        .close_database_session("main", "deactivated")
        .await
        .unwrap();
    assert!(session.connect(fixture.config.clone()).await.is_err());
    assert_eq!(
        windows
            .database_session_statuses("main")
            .await
            .unwrap()
            .len(),
        1
    );
    for index in 0..64 {
        windows
            .open_database_session("main", Some(&format!("capacity-{index}")))
            .unwrap();
    }
    assert!(windows.open_database_session("main", Some("full")).is_err());
    windows
        .close_database_session("main", "capacity-0")
        .await
        .unwrap();
    assert!(
        windows
            .open_database_session("main", Some("available"))
            .is_ok()
    );
}
