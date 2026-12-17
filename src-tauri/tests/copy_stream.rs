#[allow(dead_code)]
mod support;

use serde_json::json;
use std::time::Duration;
use support::PostgresFixture;
use tokio::time::timeout;

#[tokio::test]
async fn client_copy_rejects_the_whole_batch_and_preserves_the_open_transaction() {
    let (_fixture, service) = PostgresFixture::start().await;
    service
        .execute("CREATE TEMP TABLE birds (id integer)".into())
        .await
        .unwrap();
    service
        .execute("BEGIN; INSERT INTO birds VALUES (1)".into())
        .await
        .unwrap();
    for sql in [
        "INSERT INTO birds VALUES (2); COPY birds FROM STDIN",
        "INSERT INTO birds VALUES (3); COPY (SELECT * FROM birds) TO STDOUT",
    ] {
        let error = timeout(Duration::from_secs(5), service.execute(sql.into()))
            .await
            .expect("client COPY must not wait for a data stream")
            .unwrap_err();
        assert_eq!(error.code.as_deref(), Some("UNSUPPORTED_COPY_STREAM"));
    }
    let count = || service.execute("SELECT COUNT(*) FROM birds".into());
    let result = timeout(Duration::from_secs(5), count())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("1")]]);
    service.execute("ROLLBACK".into()).await.unwrap();
    assert_eq!(
        count().await.unwrap().statements[0].rows,
        vec![vec![json!("0")]]
    );
    service.disconnect().await.unwrap();
}
