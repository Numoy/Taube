use super::*;

#[test]
fn endpoint_enforces_https_no_credentials_no_redirect_targets() {
    for url in [
        "http://example.com/v1",
        "https://key@example.com/v1",
        "https://example.com/v1?key=secret",
        "file:///tmp/server",
        "https://example.com/v1#key",
    ] {
        assert!(endpoint(url).is_err(), "{url}");
    }
    for url in [
        "https://example.com/v1",
        "http://127.0.0.1:5123/v1",
        "http://[::1]:5123/v1",
        "http://localhost:5123/v1",
    ] {
        assert!(endpoint(url).unwrap().path().ends_with("/chat/completions"));
    }
}

#[test]
fn session_secret_is_never_persisted_and_is_cleared_on_target_change() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("ai.json");
    let state = CloudState::default();
    let mut config = CloudConfig {
        enabled: true,
        model: "fixture-model".into(),
        approved_for_sql_schema: true,
        ..CloudConfig::default()
    };
    let save = |config: &CloudConfig, key| {
        let revision = state.status_at(&path).unwrap().revision;
        state.configure_at(&path, config.clone(), key, revision)
    };
    assert!(
        save(&config, Some("fixture-secret-token".into()))
            .unwrap()
            .session_key_present
    );
    assert!(
        !std::fs::read_to_string(&path)
            .unwrap()
            .contains("fixture-secret-token")
    );
    assert!(
        !CloudState::default()
            .status_at(&path)
            .unwrap()
            .session_key_present
    );
    config.model = "another-model".into();
    assert!(save(&config, None).unwrap().session_key_present);
    assert!(
        !save(&config, Some(String::new()))
            .unwrap()
            .session_key_present
    );
    assert!(
        save(&config, Some("replacement-fixture-key".into()))
            .unwrap()
            .session_key_present
    );
    config.base_url = "https://another.example/v1".into();
    assert!(!save(&config, None).unwrap().session_key_present);
    config.approved_for_sql_schema = false;
    assert!(save(&config, None).is_err());
    config.enabled = false;
    save(&config, None).unwrap();
    assert!(state.snapshot(&path).is_err());
}

#[test]
fn stale_window_cannot_restore_revoked_consent_or_replace_a_session_key() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("settings.json");
    let state = CloudState::default();
    let initial = state.status_at(&path).unwrap();
    let mut approved = initial.config;
    approved.enabled = true;
    approved.model = "fixture".into();
    approved.approved_for_sql_schema = true;
    let saved = state
        .configure_at(&path, approved.clone(), None, initial.revision)
        .unwrap();
    let mut revoked = saved.config;
    revoked.enabled = false;
    revoked.approved_for_sql_schema = false;
    let latest = state
        .configure_at(&path, revoked, Some(String::new()), saved.revision)
        .unwrap();
    approved.model = "stale edit".into();
    let result = state.configure_at(&path, approved, Some("stale-key".into()), saved.revision);
    assert!(result.err().is_some_and(|error| error.contains("Reload")));
    let current = state.status_at(&path).unwrap();
    assert_eq!(current.revision, latest.revision);
    assert!(!current.session_key_present);
    assert!(state.snapshot(&path).is_err());
    let reloaded = CloudState::default().status_at(&path).unwrap();
    assert!(!reloaded.config.enabled && !reloaded.config.approved_for_sql_schema);
    assert_eq!(reloaded.config.model, "fixture");
}

#[test]
fn streaming_handles_fragmented_utf8_and_requires_completed_bounded_response() {
    let body = "data: {\"choices\":[{\"delta\":{\"content\":\"Ä 😀\"},\"finish_reason\":null}]}\r\n\r\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
    let mut stream = EventStream::default();
    let mut updates = vec![];
    for byte in body.as_bytes() {
        stream
            .push(&[*byte], |text| updates.push(text.to_string()))
            .unwrap();
    }
    assert_eq!(stream.finish(|_| {}).unwrap(), "Ä 😀");
    assert_eq!(updates, vec!["Ä 😀"]);
    assert!(EventStream::default().finish(|_| {}).is_err());
    let mut stream = EventStream::default();
    assert!(
        stream
            .push(
                b"data: {\"choices\":[{\"finish_reason\":\"length\"}]}\n",
                |_| {}
            )
            .is_err()
    );
}

async fn server(response: Vec<u8>) -> (url::Url, tokio::task::JoinHandle<Vec<u8>>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let worker = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut input = Vec::new();
        loop {
            let mut block = [0; 4096];
            let count = stream.read(&mut block).await.unwrap();
            if count == 0 {
                break;
            }
            input.extend_from_slice(&block[..count]);
            assert!(input.len() < 65536);
            if let Some(end) = input.windows(4).position(|value| value == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&input[..end]);
                let length = headers
                    .lines()
                    .find_map(|line| {
                        line.to_lowercase()
                            .strip_prefix("content-length:")
                            .map(|value| value.trim().parse::<usize>().unwrap())
                    })
                    .unwrap();
                if input.len() >= end + 4 + length {
                    break;
                }
            }
        }
        for bytes in response.chunks(17) {
            if stream.write_all(bytes).await.is_err() {
                break;
            }
            tokio::task::yield_now().await;
        }
        input
    });
    (endpoint(&format!("http://{address}/v1")).unwrap(), worker)
}

#[tokio::test]
async fn compatible_http_stream_preserves_authorization_and_cumulative_text() {
    let body = "data: {\"choices\":[{\"delta\":{\"content\":\"SELECT \"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"1;\"},\"finish_reason\":\"stop\"}]}\n\n";
    let response = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).into_bytes();
    let (url, worker) = server(response).await;
    let canceled = Cancellation::default();
    let mut updates = Vec::new();
    let result = request(
        CloudRequest {
            url,
            model: "fixture-model",
            key: Some("synthetic-key".into()),
            instructions: "Complete SQL",
            prompt: "SELECT",
            history: &[
                crate::ai::ChatMessage {
                    role: crate::ai::MessageRole::User,
                    content: "Read the user names".into(),
                },
                crate::ai::ChatMessage {
                    role: crate::ai::MessageRole::Assistant,
                    content: "SELECT \"name\" FROM \"public\".\"User\"".into(),
                },
            ],
            inline: false,
        },
        &canceled,
        || true,
        |value| updates.push(value.to_string()),
    )
    .await
    .unwrap();
    assert_eq!(result, "SELECT 1;");
    assert_eq!(updates, vec!["SELECT ", "SELECT 1;"]);
    let captured = String::from_utf8(worker.await.unwrap()).unwrap();
    assert!(
        captured
            .to_lowercase()
            .contains("authorization: bearer synthetic-key")
    );
    assert!(captured.starts_with("POST /v1/chat/completions "));
    let (_, body) = captured.split_once("\r\n\r\n").unwrap();
    let body: serde_json::Value = serde_json::from_str(body).unwrap();
    assert_eq!(body["model"], "fixture-model");
    assert_eq!(body["stream"], true);
    assert_eq!(body["messages"][0]["role"], "system");
    assert_eq!(body["messages"][1]["role"], "user");
    assert_eq!(body["messages"][1]["content"], "Read the user names");
    assert_eq!(body["messages"][2]["role"], "assistant");
    assert_eq!(
        body["messages"][2]["content"],
        "SELECT \"name\" FROM \"public\".\"User\""
    );
    assert_eq!(body["messages"][3]["role"], "user");
    assert_eq!(body["messages"][3]["content"], "SELECT");
}

#[tokio::test]
async fn cloud_failures_do_not_echo_response_secrets_or_follow_redirects() {
    for status in ["401 Unauthorized", "302 Found"] {
        let body = "provider-body-secret";
        let response = format!("HTTP/1.1 {status}\r\nLocation: http://127.0.0.1:1/do-not-follow\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).into_bytes();
        let (url, worker) = server(response).await;
        let error = request(
            CloudRequest {
                url,
                model: "fixture",
                key: Some("secret".into()),
                instructions: "SQL",
                prompt: "SELECT",
                history: &[],
                inline: false,
            },
            &Cancellation::default(),
            || true,
            |_| {},
        )
        .await
        .unwrap_err();
        assert!(!error.contains(body));
        assert!(!error.contains("secret"));
        assert!(error.contains(if status.starts_with("401") {
            "authorization"
        } else {
            "redirected"
        }));
        worker.await.unwrap();
    }
}

#[tokio::test]
async fn cancellation_interrupts_a_server_that_never_sends_headers() {
    use tokio::io::AsyncReadExt;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = endpoint(&format!("http://{}/v1", listener.local_addr().unwrap())).unwrap();
    let (sent, received) = tokio::sync::oneshot::channel();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buffer = vec![0; 4096];
        assert!(stream.read(&mut buffer).await.unwrap() > 0);
        sent.send(()).unwrap();
        let mut count = stream.read(&mut buffer).await.unwrap();
        while count > 0 {
            count = stream.read(&mut buffer).await.unwrap();
        }
    });
    let canceled = Arc::new(Cancellation::default());
    let worker_cancel = canceled.clone();
    let worker = tokio::spawn(async move {
        request(
            CloudRequest {
                url,
                model: "fixture",
                key: None,
                instructions: "SQL",
                prompt: "SELECT",
                history: &[],
                inline: false,
            },
            &worker_cancel,
            || true,
            |_| {},
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(2), received)
        .await
        .unwrap()
        .unwrap();
    canceled.cancel();
    let error = tokio::time::timeout(Duration::from_secs(1), worker)
        .await
        .unwrap()
        .unwrap()
        .unwrap_err();
    assert!(error.contains("canceled"));
    tokio::time::timeout(Duration::from_secs(1), server)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn changed_provider_context_cannot_publish_a_completed_stale_response() {
    let body = "data: {\"choices\":[{\"delta\":{\"content\":\"First\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\" stale\"},\"finish_reason\":\"stop\"}]}\n\n";
    let response = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).into_bytes();
    let (url, worker) = server(response).await;
    let current = std::sync::atomic::AtomicBool::new(true);
    let mut updates = Vec::new();
    let error = request(
        CloudRequest {
            url,
            model: "fixture",
            key: None,
            instructions: "SQL",
            prompt: "SELECT",
            history: &[],
            inline: false,
        },
        &Cancellation::default(),
        || current.load(Ordering::SeqCst),
        |text| {
            updates.push(text.to_string());
            current.store(false, Ordering::SeqCst);
        },
    )
    .await
    .unwrap_err();
    assert!(error.contains("settings changed"));
    assert_eq!(updates, vec!["First"]);
    worker.await.unwrap();
}

#[tokio::test]
async fn revoking_cloud_consent_interrupts_a_stalled_provider_immediately() {
    use tokio::io::AsyncReadExt;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("settings.json");
    let state = CloudState::default();
    let mut config = CloudConfig {
        base_url: format!("http://{}/v1", listener.local_addr().unwrap()),
        enabled: true,
        model: "fixture".into(),
        approved_for_sql_schema: true,
        ..CloudConfig::default()
    };
    let saved = state.configure_at(&path, config.clone(), None, 0).unwrap();
    let snapshot = state.snapshot(&path).unwrap();
    let (sent, received) = tokio::sync::oneshot::channel();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buffer = vec![0; 4096];
        assert!(stream.read(&mut buffer).await.unwrap() > 0);
        sent.send(()).unwrap();
        while stream.read(&mut buffer).await.unwrap() > 0 {}
    });
    let worker = tokio::spawn(async move {
        generate_snapshot(
            snapshot,
            "SQL",
            "SELECT",
            false,
            &[],
            &Cancellation::default(),
            |_| {},
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(2), received)
        .await
        .unwrap()
        .unwrap();
    config.enabled = false;
    config.approved_for_sql_schema = false;
    state
        .configure_at(&path, config, None, saved.revision)
        .unwrap();
    let error = tokio::time::timeout(Duration::from_secs(1), worker)
        .await
        .unwrap()
        .unwrap()
        .unwrap_err();
    assert!(error.contains("settings changed"));
    tokio::time::timeout(Duration::from_secs(1), server)
        .await
        .unwrap()
        .unwrap();
}
