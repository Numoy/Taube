use super::support::PostgresFixture;
use serde_json::json;

#[tokio::test]
async fn normal_results_bound_bytes_across_statements_and_preserve_counts_and_transactions() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE byte_limited (id integer PRIMARY KEY, payload text); INSERT INTO byte_limited SELECT id, repeat('x', 1048576) FROM generate_series(1, 40) AS id".into()).await.unwrap();
    service.execute("BEGIN".into()).await.unwrap();
    let result = service
        .execute("SELECT id, payload FROM byte_limited ORDER BY id".into())
        .await
        .unwrap();
    let statement = &result.statements[0];
    assert_eq!(statement.row_count, 40);
    assert!(statement.truncated);
    assert!(!statement.rows.is_empty());
    assert!(statement.rows.len() < 32);
    assert!(statement.edit.is_none());
    assert!(statement.page.is_none());
    assert!(statement.export_token.is_some());
    assert!(
        statement
            .read_only_reason
            .as_ref()
            .unwrap()
            .contains("32 MiB")
    );
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    drop(result);
    service.execute("ROLLBACK".into()).await.unwrap();

    let result = service.execute("SELECT payload FROM byte_limited WHERE id <= 20; SELECT payload FROM byte_limited WHERE id > 20".into()).await.unwrap();
    assert_eq!(result.statements.len(), 2);
    assert_eq!(result.statements[0].rows.len(), 20);
    assert!(!result.statements[0].truncated);
    assert!(result.statements[1].truncated);
    assert!(
        result.statements[1]
            .read_only_reason
            .as_ref()
            .unwrap()
            .contains("32 MiB")
    );
    assert!(
        result
            .statements
            .iter()
            .map(|statement| statement.rows.len())
            .sum::<usize>()
            < 32
    );
    assert!(
        result
            .statements
            .iter()
            .all(|statement| statement.row_count == 20)
    );
    drop(result);
    let error = service
        .execute("SELECT payload FROM byte_limited; SELECT 1 / 0".into())
        .await
        .unwrap_err();
    assert_eq!(error.code.as_deref(), Some("22012"));
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    assert_eq!(
        service
            .execute("SELECT 42".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("42")]]
    );
}

#[tokio::test]
async fn ordinary_row_cap_keeps_safe_edit_and_export_capabilities() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE row_limited (id integer PRIMARY KEY, payload text); INSERT INTO row_limited SELECT id, 'small' FROM generate_series(1, 5001) AS id; BEGIN".into()).await.unwrap();
    let result = service
        .execute("SELECT id, payload FROM row_limited ORDER BY id".into())
        .await
        .unwrap();
    let statement = &result.statements[0];
    assert_eq!(statement.row_count, 5001);
    assert_eq!(statement.rows.len(), 5000);
    assert!(statement.truncated);
    assert!(statement.edit.is_some());
    assert!(statement.export_token.is_some());
    assert!(statement.read_only_reason.is_none());
    service.execute("ROLLBACK".into()).await.unwrap();
}

#[tokio::test]
async fn oversized_server_pages_leave_the_session_and_existing_page_usable() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE page_limited (id integer PRIMARY KEY, payload text); INSERT INTO page_limited SELECT id, 'small' FROM generate_series(1, 40) AS id".into()).await.unwrap();
    let result = service
        .open_table("public".into(), "page_limited".into())
        .await
        .unwrap();
    let page_token = result.statements[0].page.as_ref().unwrap().token.clone();
    service
        .execute("UPDATE page_limited SET payload = repeat('x', 1048576)".into())
        .await
        .unwrap();
    let error = service
        .grid_page(page_token.clone(), 0, 500, vec![])
        .await
        .unwrap_err();
    assert!(error.message.contains("32 MiB safe result limit"));
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    let smaller = service.grid_page(page_token, 0, 1, vec![]).await.unwrap();
    let statement = &smaller.statements[0];
    assert_eq!(statement.row_count, 40);
    assert_eq!(statement.rows.len(), 1);
    assert_eq!(statement.rows[0][0], json!("1"));
    assert_eq!(statement.rows[0][1].as_str().unwrap().len(), 1048576);
    assert!(statement.page.as_ref().unwrap().has_next);
    assert!(statement.edit.is_some());
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
}
