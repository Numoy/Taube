use super::{read_result, results::read_result_with_limit};
use crate::database::{AppError, QueryResult};
use futures_util::{future::poll_fn, poll};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
use tokio_postgres::{AsyncMessage, Config, NoTls, config::SslMode};

async fn packet(stream: &mut DuplexStream, tag: u8, body: &[u8]) {
    stream.write_u8(tag).await.unwrap();
    stream.write_u32(4 + body.len() as u32).await.unwrap();
    stream.write_all(body).await.unwrap();
}

async fn read_body(stream: &mut DuplexStream) -> Vec<u8> {
    let mut body = vec![0; stream.read_u32().await.unwrap() as usize - 4];
    stream.read_exact(&mut body).await.unwrap();
    body
}

#[tokio::test]
async fn simple_query_error_waits_for_ready_or_disconnect_and_preserves_sqlstate() {
    for disconnect in [false, true] {
        let (transport, mut server) = tokio::io::duplex(8192);
        let mut config = Config::new();
        config
            .user("fixture")
            .dbname("fixture")
            .ssl_mode(SslMode::Disable);
        let (session, ()) = tokio::join!(config.connect_raw(transport, NoTls), async {
            read_body(&mut server).await;
            packet(&mut server, b'R', &0u32.to_be_bytes()).await;
            packet(&mut server, b'Z', b"T").await;
        });
        let (client, mut connection) = session.unwrap();
        let (observed, processed_error) = tokio::sync::oneshot::channel();
        let driver = tokio::spawn(async move {
            let notice = poll_fn(|cx| connection.poll_message(cx)).await;
            assert!(matches!(notice, Some(Ok(AsyncMessage::Notice(_)))));
            observed.send(()).unwrap();
            let _ = connection.await;
        });
        let query = read_result(&client, "SELECT 1 / 0");
        tokio::pin!(query);
        assert!(poll!(query.as_mut()).is_pending());
        assert_eq!(server.read_u8().await.unwrap(), b'Q');
        assert_eq!(read_body(&mut server).await, b"SELECT 1 / 0\0");
        packet(&mut server, b'E', b"SERROR\0C22012\0Mdivision by zero\0\0").await;
        packet(&mut server, b'N', b"SNOTICE\0C00000\0Mfixture marker\0\0").await;
        processed_error.await.unwrap();
        assert!(
            poll!(query.as_mut()).is_pending(),
            "query returned before ReadyForQuery"
        );
        if !disconnect {
            packet(&mut server, b'Z', b"E").await;
        }
        drop(server);
        let error = tokio::time::timeout(Duration::from_secs(2), query)
            .await
            .unwrap()
            .unwrap_err();
        assert_eq!(error.code.as_deref(), Some("22012"));
        driver.await.unwrap();
    }
}

async fn bounded_results(
    limit: usize,
    columns: usize,
    statements: &[(Option<&str>, usize)],
    sqlstate: Option<&str>,
) -> Result<QueryResult, AppError> {
    let (transport, mut server) = tokio::io::duplex(8192);
    let mut config = Config::new();
    config
        .user("fixture")
        .dbname("fixture")
        .ssl_mode(SslMode::Disable);
    let (session, ()) = tokio::join!(config.connect_raw(transport, NoTls), async {
        read_body(&mut server).await;
        packet(&mut server, b'R', &0u32.to_be_bytes()).await;
        packet(&mut server, b'Z', b"I").await;
    });
    let (client, connection) = session.unwrap();
    let driver = tokio::spawn(connection);
    let query =
        tokio::spawn(async move { read_result_with_limit(&client, "fixture", limit).await });
    assert_eq!(server.read_u8().await.unwrap(), b'Q');
    read_body(&mut server).await;
    for (value, count) in statements {
        if columns > 0 {
            let mut description = (columns as u16).to_be_bytes().to_vec();
            for index in 0..columns {
                description.extend(format!("column_{index}\0").as_bytes());
                description.extend(0u32.to_be_bytes());
                description.extend(0u16.to_be_bytes());
                description.extend(25u32.to_be_bytes());
                description.extend((-1i16).to_be_bytes());
                description.extend((-1i32).to_be_bytes());
                description.extend(0u16.to_be_bytes());
            }
            packet(&mut server, b'T', &description).await;
        }
        let mut row = (columns as u16).to_be_bytes().to_vec();
        for _ in 0..columns {
            if let Some(value) = value {
                row.extend((value.len() as i32).to_be_bytes());
                row.extend(value.as_bytes());
            } else {
                row.extend((-1i32).to_be_bytes());
            }
        }
        for _ in 0..*count {
            packet(&mut server, b'D', &row).await;
        }
        packet(&mut server, b'C', format!("SELECT {count}\0").as_bytes()).await;
    }
    if let Some(code) = sqlstate {
        packet(
            &mut server,
            b'E',
            format!("SERROR\0C{code}\0Mfixture failure\0\0").as_bytes(),
        )
        .await;
    }
    packet(&mut server, b'Z', b"I").await;
    let result = query.await.unwrap();
    drop(server);
    let _ = driver.await.unwrap();
    result
}

#[tokio::test]
async fn result_byte_budget_is_shared_across_statements_without_changing_row_counts() {
    let text = "x".repeat(4096);
    let result = bounded_results(32768, 1, &[(Some(&text), 4), (Some(&text), 4)], None)
        .await
        .unwrap();
    assert_eq!(result.statements.len(), 2);
    assert_eq!(result.statements[0].rows.len(), 4);
    assert!(!result.statements[0].truncated);
    let second = &result.statements[1];
    assert!(second.rows.len() < 4);
    assert!(second.truncated);
    assert!(second.read_only_reason.as_ref().unwrap().contains("32 MiB"));
    for statement in &result.statements {
        assert_eq!(statement.row_count, 4);
        assert!(statement.edit.is_none());
    }
}

#[tokio::test]
async fn empty_cells_and_nulls_consume_the_result_byte_budget() {
    for value in [Some(""), None] {
        let result = bounded_results(32768, 128, &[(value, 100)], None)
            .await
            .unwrap();
        let statement = &result.statements[0];
        assert_eq!(statement.columns.len(), 128);
        assert_eq!(statement.row_count, 100);
        assert!(statement.truncated);
        assert!(!statement.rows.is_empty());
        assert!(statement.rows.len() < 100);
        assert!(statement.read_only_reason.is_some());
    }
}

#[tokio::test]
async fn metadata_exhaustion_preserves_prior_results_and_summarizes_the_remaining_counts() {
    let text = "x".repeat(4096);
    let mut statements = vec![(Some(text.as_str()), 6)];
    statements.extend(std::iter::repeat_n((Some(""), 0), 100));
    statements.push((Some("last"), 7));
    let result = bounded_results(32768, 1, &statements, None).await.unwrap();
    assert_eq!(result.statements[0].row_count, 6);
    assert!(!result.statements[0].rows.is_empty());
    assert!(result.statements.len() < statements.len());
    let summary = result.statements.last().unwrap();
    assert!(summary.command.contains("statement results omitted"));
    assert!(summary.truncated);
    assert!(summary.columns.is_empty());
    assert!(summary.rows.is_empty());
    assert_eq!(summary.row_count, 7);
    assert_eq!(
        result
            .statements
            .iter()
            .map(|result| result.row_count)
            .sum::<u64>(),
        13
    );
    let empty = bounded_results(4096, 0, &vec![(None, 0); 100], None)
        .await
        .unwrap();
    assert!(empty.statements.len() < 10);
    assert!(
        empty
            .statements
            .last()
            .unwrap()
            .command
            .contains("results omitted")
    );
}

#[tokio::test]
async fn result_budget_limits_never_hide_later_postgres_errors() {
    let text = "x".repeat(65536);
    for statements in [vec![(Some(text.as_str()), 1)], vec![(None, 0); 100]] {
        let error = bounded_results(4096, 1, &statements, Some("22012"))
            .await
            .unwrap_err();
        assert_eq!(error.code.as_deref(), Some("22012"));
        assert_eq!(error.message, "fixture failure");
    }
}
