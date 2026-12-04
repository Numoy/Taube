#[allow(dead_code)]
mod support;

use fieldwork_lib::database::DatabaseService;
use serde_json::json;
use support::PostgresFixture;

#[tokio::test]
async fn validation_reports_original_unicode_sql_positions_without_the_prepare_prefix() {
    let (fixture, service) = PostgresFixture::start().await;
    let info = service.connect(fixture.config.clone()).await.unwrap();
    let path = vec!["public".into()];
    for (sql, code, position) in [
        ("SELECT '界🙂', missing_column", "42703", 14),
        ("SELECT '界🙂',", "42601", 13),
        ("SELECT '界🙂' FROM missing_table", "42P01", 18),
    ] {
        let error = service
            .validate_query(&info.session_id, &path, sql)
            .await
            .unwrap_err();
        assert_eq!(error.code.as_deref(), Some(code), "{sql}: {error:?}");
        assert_eq!(error.position, Some(position), "{sql}: {error:?}");
    }
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn generated_queries_check_real_relations_columns_and_scope_without_execution() {
    let (fixture, service) = PostgresFixture::start().await;
    let info = service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE SCHEMA assistant_context; CREATE TABLE assistant_context.customers (id integer PRIMARY KEY, display_name text); INSERT INTO assistant_context.customers VALUES (1, 'Ada'); CREATE SEQUENCE assistant_context.preview_sequence;".into()).await.unwrap();
    let path = vec!["assistant_context".into()];
    for sql in [
        "SELECT display_name FROM customers",
        "WITH chosen AS (SELECT id, display_name FROM customers) SELECT c.display_name FROM chosen c WHERE c.id = 1",
        "INSERT INTO customers VALUES (2, 'Grace') RETURNING id",
        "UPDATE customers SET display_name = 'Changed' RETURNING id",
        "DELETE FROM customers RETURNING id",
        "WITH removed AS (DELETE FROM customers RETURNING id) SELECT * FROM removed",
        "SELECT nextval('assistant_context.preview_sequence'), pg_sleep(30)",
        "SELECT 'quote; semicolon'::text",
    ] {
        service
            .validate_query(&info.session_id, &path, sql)
            .await
            .unwrap_or_else(|error| panic!("{sql}: {error:?}"));
    }
    for (sql, code) in [
        ("SELECT * FROM assistant_context.invented", "42P01"),
        ("SELECT guessed_column FROM customers", "42703"),
        (
            "SELECT c.display_name FROM customers c JOIN customers other ON other.guessed_key = c.id",
            "42703",
        ),
        ("SELECT * FROM customers", "42P01"),
        ("SELECT 1; DELETE FROM assistant_context.customers", "42601"),
        (
            "CREATE TABLE assistant_context.unwanted (id integer)",
            "42601",
        ),
    ] {
        let search_path = if sql == "SELECT * FROM customers" {
            vec!["public".into()]
        } else {
            path.clone()
        };
        let error = service
            .validate_query(&info.session_id, &search_path, sql)
            .await
            .unwrap_err();
        assert_eq!(error.code.as_deref(), Some(code), "{sql}: {error:?}");
        println!("Rejected {sql}: {error:?}");
    }
    service
        .validate_query(
            &info.session_id,
            &path,
            "SELECT display_name FROM customers",
        )
        .await
        .unwrap();
    let result = service.execute("SELECT id, display_name FROM assistant_context.customers; SELECT is_called FROM assistant_context.preview_sequence; SELECT to_regclass('assistant_context.unwanted') IS NULL;".into()).await.unwrap();
    assert_eq!(
        result.statements[0].rows,
        vec![vec![json!("1"), json!("Ada")]]
    );
    assert_eq!(result.statements[1].rows, vec![vec![json!("f")]]);
    assert_eq!(result.statements[2].rows, vec![vec![json!("t")]]);
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn validation_preserves_user_transactions_and_rejects_replaced_sessions() {
    let (fixture, service) = PostgresFixture::start().await;
    let info = service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute("CREATE TABLE assistant_saved (id integer)".into())
        .await
        .unwrap();
    service
        .execute("BEGIN; INSERT INTO assistant_saved VALUES (42)".into())
        .await
        .unwrap();
    let observer = DatabaseService::default();
    observer.connect(fixture.config.clone()).await.unwrap();
    let path = vec!["public".into()];
    service
        .validate_query(&info.session_id, &path, "SELECT id FROM assistant_saved")
        .await
        .unwrap();
    assert!(
        service
            .validate_query(
                &info.session_id,
                &path,
                "SELECT invented FROM assistant_saved"
            )
            .await
            .is_err()
    );
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    let local = service
        .execute("SELECT id FROM assistant_saved".into())
        .await
        .unwrap();
    assert_eq!(local.statements[0].rows, vec![vec![json!("42")]]);
    let external = observer
        .execute("SELECT count(*) FROM assistant_saved".into())
        .await
        .unwrap();
    assert_eq!(external.statements[0].rows, vec![vec![json!("0")]]);
    service
        .execute("LOCK TABLE assistant_saved IN ACCESS EXCLUSIVE MODE".into())
        .await
        .unwrap();
    let locked = service
        .validate_query(&info.session_id, &path, "SELECT id FROM assistant_saved")
        .await
        .unwrap_err();
    assert_eq!(locked.code.as_deref(), Some("55P03"));
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    service.execute("ROLLBACK".into()).await.unwrap();
    let replacement = service.connect(fixture.config.clone()).await.unwrap();
    assert_ne!(info.session_id, replacement.session_id);
    assert!(service.check_session(&info.session_id).is_err());
    assert!(
        service
            .validate_query(&info.session_id, &path, "SELECT 1")
            .await
            .is_err()
    );
    service
        .validate_query(&replacement.session_id, &path, "SELECT 1")
        .await
        .unwrap();
    observer.disconnect().await.unwrap();
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn dropping_validate_query_mid_flight_releases_lease_for_subsequent_calls() {
    let (fixture, service) = PostgresFixture::start().await;
    let info = service.connect(fixture.config.clone()).await.unwrap();
    let blocker = DatabaseService::default();
    blocker.connect(fixture.config.clone()).await.unwrap();
    blocker
        .execute("CREATE TABLE val_cancel_t (id int)".into())
        .await
        .unwrap();
    blocker
        .execute("BEGIN; LOCK TABLE val_cancel_t IN ACCESS EXCLUSIVE MODE;".into())
        .await
        .unwrap();

    let path = vec!["public".into()];
    let timed_out = tokio::time::timeout(
        std::time::Duration::from_millis(120),
        service.validate_query(&info.session_id, &path, "SELECT id FROM val_cancel_t"),
    )
    .await;
    assert!(timed_out.is_err());

    blocker.finish_transaction(false).await.unwrap();
    blocker.disconnect().await.unwrap();

    service
        .validate_query(&info.session_id, &path, "SELECT id FROM val_cancel_t")
        .await
        .unwrap();
    service.disconnect().await.unwrap();
}
