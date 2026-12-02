use super::support::PostgresFixture;
use fieldwork_lib::database::DatabaseService;
use serde_json::json;
use std::time::Duration;

#[tokio::test]
async fn preserves_duplicate_columns_and_multistatement_boundaries() {
    let (_fixture, service) = PostgresFixture::start().await;
    let result = service
        .execute(
            "SELECT 1 AS value, 2 AS value; SELECT 3 AS value WHERE false; SELECT 'ok' AS status"
                .to_owned(),
        )
        .await
        .unwrap();
    assert_eq!(result.statements.len(), 3);
    assert_eq!(
        result.statements[0]
            .columns
            .iter()
            .map(|column| column.name.as_str())
            .collect::<Vec<_>>(),
        vec!["value", "value"]
    );
    assert_eq!(
        result.statements[0].rows,
        vec![vec![json!("1"), json!("2")]]
    );
    assert!(result.statements[1].rows.is_empty());
    assert_eq!(result.statements[2].rows, vec![vec![json!("ok")]]);
    assert!(result.duration_ms >= 0.0);
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn streams_bounded_results_with_accurate_counts_and_truncation() {
    let (_fixture, service) = PostgresFixture::start().await;
    let result = service
        .execute("SELECT generate_series(1,5001); SELECT generate_series(1,5000)".to_owned())
        .await
        .unwrap();
    assert_eq!(result.statements[0].row_count, 5001);
    assert_eq!(result.statements[0].rows.len(), 5000);
    assert_eq!(result.statements[0].rows[4999], vec![json!("5000")]);
    assert!(result.statements[0].truncated);
    assert_eq!(result.statements[1].row_count, 5000);
    assert!(!result.statements[1].truncated);
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn retains_transactions_and_exposes_failed_transaction_state() {
    let (fixture, service) = PostgresFixture::start().await;
    service
        .execute("CREATE TABLE transaction_check (id integer)".to_owned())
        .await
        .unwrap();
    service.execute("BEGIN".to_owned()).await.unwrap();
    service
        .execute("INSERT INTO transaction_check VALUES (7)".to_owned())
        .await
        .unwrap();
    assert_eq!(
        service
            .execute("SELECT id FROM transaction_check".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("7")]]
    );
    let observer = DatabaseService::default();
    observer.connect(fixture.config.clone()).await.unwrap();
    assert!(
        observer
            .execute("SELECT id FROM transaction_check".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows
            .is_empty()
    );
    observer.disconnect().await.unwrap();
    assert_eq!(
        service
            .execute("SELECT unknown_column".to_owned())
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("42703")
    );
    assert_eq!(
        service
            .execute("SELECT 1".to_owned())
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("25P02")
    );
    service.execute("ROLLBACK".to_owned()).await.unwrap();
    assert!(
        service
            .execute("SELECT id FROM transaction_check".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows
            .is_empty()
    );
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn serializes_types_notices_and_structured_errors() {
    let (_fixture, service) = PostgresFixture::start().await;
    let result = service.execute("SELECT 9223372036854775807::bigint, decode('deadbeef','hex'), '{\"answer\":42}'::jsonb, NULL; DO $$ BEGIN RAISE NOTICE 'test notice'; END $$".to_owned()).await.unwrap();
    assert_eq!(
        result.statements[0].rows,
        vec![vec![
            json!("9223372036854775807"),
            json!("\\xdeadbeef"),
            json!("{\"answer\": 42}"),
            json!(null)
        ]]
    );
    assert_eq!(result.notices, vec!["test notice"]);
    serde_json::to_string(&result).unwrap();
    let error = service
        .execute("SELECT unknown_column".to_owned())
        .await
        .unwrap_err();
    assert_eq!(error.code.as_deref(), Some("42703"));
    assert_eq!(error.position, Some(8));
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn cancels_active_query_rejects_concurrent_operations_and_recovers() {
    let (fixture, service) = PostgresFixture::start().await;
    let execution = service.execute("SELECT pg_sleep(20)".to_owned());
    let cancel = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(
            service
                .execute("SELECT 2".to_owned())
                .await
                .unwrap_err()
                .message
                .contains("running query")
        );
        assert!(
            service
                .schema()
                .await
                .unwrap_err()
                .message
                .contains("running query")
        );
        assert!(
            service
                .disconnect()
                .await
                .unwrap_err()
                .message
                .contains("running query")
        );
        assert!(
            service
                .connect(fixture.config.clone())
                .await
                .unwrap_err()
                .message
                .contains("running query")
        );
        assert!(service.cancel().await.unwrap());
    };
    let (execution, ()) = tokio::join!(execution, cancel);
    assert_eq!(execution.unwrap_err().code.as_deref(), Some("57014"));
    assert_eq!(
        service
            .execute("SELECT 1".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("1")]]
    );
    assert!(!service.cancel().await.unwrap());
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn cancellation_preserves_failed_transaction_until_rollback() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("BEGIN".to_owned()).await.unwrap();
    let execution = service.execute("SELECT pg_sleep(20)".to_owned());
    let cancel = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(service.cancel().await.unwrap());
    };
    let (execution, ()) = tokio::join!(execution, cancel);
    assert_eq!(execution.unwrap_err().code.as_deref(), Some("57014"));
    assert_eq!(
        service
            .execute("SELECT 1".to_owned())
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("25P02")
    );
    service.execute("ROLLBACK".to_owned()).await.unwrap();
    assert!(service.execute("SELECT 1".to_owned()).await.is_ok());
    service.disconnect().await.unwrap();
}
