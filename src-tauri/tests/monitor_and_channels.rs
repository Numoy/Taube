#[allow(dead_code)]
mod support;

use std::sync::{Arc, Mutex};
use std::time::Duration;
use support::PostgresFixture;
use taube_lib::database::{
    ChannelListeners, DatabaseService, PgChannelNotification, send_notification,
};

#[tokio::test]
async fn database_health_reports_storage_unused_indexes_cache_ratio_and_locks() {
    let (fixture, db) = PostgresFixture::start().await;
    db.execute(
        "CREATE TABLE items(id int primary key, tag text);
         CREATE TABLE empty_items(id int primary key);
         CREATE INDEX items_unused_tag_idx ON items(tag);
         INSERT INTO items SELECT g, 'tag-' || g FROM generate_series(1, 50) g;
         ANALYZE items; ANALYZE empty_items;"
            .into(),
    )
    .await
    .unwrap();

    db.execute("BEGIN; LOCK TABLE empty_items".into())
        .await
        .unwrap();
    let waiter = DatabaseService::default();
    waiter.connect(fixture.config.clone()).await.unwrap();
    let waiting_task = tokio::spawn(async move {
        waiter
            .execute("SELECT count(*) FROM empty_items".into())
            .await
    });
    tokio::time::sleep(Duration::from_millis(200)).await;

    let locked_snapshot = DatabaseService::database_health(fixture.config.clone())
        .await
        .unwrap();
    db.execute("ROLLBACK".into()).await.unwrap();
    let _ = waiting_task.await;
    assert!(!locked_snapshot.locks.is_empty());

    let snapshot = DatabaseService::database_health(fixture.config.clone())
        .await
        .unwrap();
    assert!(
        snapshot.storage.iter().any(|entry| entry.schema == "public"
            && entry.name == "items"
            && entry.total_bytes > 0)
    );
    assert!(
        snapshot
            .storage
            .iter()
            .any(|entry| entry.name == "empty_items" && entry.dead_ratio == 0.0)
    );
    assert!(snapshot.unused_indexes.iter().any(|entry| {
        entry.schema == "public" && entry.index == "items_unused_tag_idx" && entry.scans == 0
    }));
    assert!(snapshot.cache_hit_ratio.is_some());
    assert!(!snapshot.slow_queries_available || snapshot.slow_queries_note.is_none());
}

#[tokio::test]
async fn channel_listener_receives_live_notify_and_respects_read_only() {
    let (fixture, _db) = PostgresFixture::start().await;
    let listeners = ChannelListeners::default();
    let received: Arc<Mutex<Vec<PgChannelNotification>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = received.clone();

    let active = listeners
        .listen(
            "win-1",
            fixture.config.clone(),
            "taube_events".into(),
            move |note| {
                sink.lock().unwrap().push(note);
            },
        )
        .await
        .unwrap();
    assert_eq!(active, vec!["taube_events".to_string()]);

    let mut read_only = fixture.config.clone();
    read_only.read_only = true;
    let refused = send_notification(read_only, "taube_events".into(), "blocked".into())
        .await
        .unwrap_err();
    assert!(refused.message.contains("read only"));

    send_notification(
        fixture.config.clone(),
        "taube_events".into(),
        r#"{"orderId":99}"#.into(),
    )
    .await
    .unwrap();

    let mut matched = None;
    for _ in 0..30 {
        if let Some(found) = received
            .lock()
            .unwrap()
            .iter()
            .find(|item| item.channel == "taube_events" && item.payload == r#"{"orderId":99}"#)
            .cloned()
        {
            matched = Some(found);
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(matched.is_some(), "expected live NOTIFY event to arrive");

    let remaining = listeners
        .unlisten("win-1", Some("taube_events".into()))
        .await
        .unwrap();
    assert!(remaining.is_empty());

    assert!(
        listeners
            .listen("win-1", fixture.config.clone(), "   ".into(), |_| {})
            .await
            .is_err()
    );
    assert!(
        send_notification(fixture.config.clone(), "ch".into(), "x".repeat(8001))
            .await
            .is_err()
    );
    let active_two = listeners
        .listen("win-2", fixture.config.clone(), "chan_a".into(), |_| {})
        .await
        .unwrap();
    assert_eq!(active_two, vec!["chan_a".to_string()]);
    let active_two = listeners
        .listen("win-2", fixture.config.clone(), "chan_b".into(), |_| {})
        .await
        .unwrap();
    assert_eq!(active_two, vec!["chan_a".to_string(), "chan_b".to_string()]);
    assert!(listeners.unlisten("win-2", None).await.unwrap().is_empty());
    assert!(
        listeners
            .unlisten("missing-window", Some("chan_a".into()))
            .await
            .unwrap()
            .is_empty()
    );
    listeners.close_window("win-2");
}
