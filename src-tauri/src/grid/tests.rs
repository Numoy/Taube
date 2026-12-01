use super::read_result;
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
