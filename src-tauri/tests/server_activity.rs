#[allow(dead_code)]
mod support;

use fieldwork_lib::database::{BackendSignal, DatabaseService};
use std::time::Duration;
use support::PostgresFixture;

#[tokio::test]
async fn activity_lists_backends_and_signals_only_through_writable_sources() {
    let (fixture, holder) = PostgresFixture::start().await;
    for sql in ["CREATE TABLE watched(id int)", "BEGIN; LOCK TABLE watched"] {
        holder.execute(sql.into()).await.unwrap();
    }
    let sleeper = DatabaseService::default();
    sleeper.connect(fixture.config.clone()).await.unwrap();
    let running = tokio::spawn(async move { sleeper.execute("SELECT pg_sleep(60)".into()).await });
    let blocked = DatabaseService::default();
    blocked.connect(fixture.config.clone()).await.unwrap();
    let waiting =
        tokio::spawn(async move { blocked.execute("SELECT count(*) FROM watched".into()).await });

    let find = |query: &'static str| {
        let config = fixture.config.clone();
        async move {
            for _ in 0..50 {
                let activity = DatabaseService::server_activity(config.clone(), None)
                    .await
                    .unwrap();
                assert_eq!(activity.signalled, None);
                if let Some(backend) = activity
                    .backends
                    .into_iter()
                    .find(|backend| backend.query.contains(query) && backend.state == "active")
                {
                    return backend;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            panic!("{query} did not appear in server activity");
        }
    };
    let sleeping = find("pg_sleep(60)").await;
    let waiter = find("count(*) FROM watched").await;
    assert_eq!(waiter.blocked_by.len(), 1);
    let holder_pid = waiter.blocked_by[0];

    let mut read_only = fixture.config.clone();
    read_only.read_only = true;
    assert!(
        DatabaseService::server_activity(read_only.clone(), None)
            .await
            .is_ok()
    );
    let refused = DatabaseService::server_activity(
        read_only,
        Some(BackendSignal {
            pid: sleeping.pid,
            terminate: false,
        }),
    )
    .await
    .unwrap_err();
    assert!(refused.message.contains("read only"));

    let cancelled = DatabaseService::server_activity(
        fixture.config.clone(),
        Some(BackendSignal {
            pid: sleeping.pid,
            terminate: false,
        }),
    )
    .await
    .unwrap();
    assert_eq!(cancelled.signalled, Some(true));
    assert_eq!(
        running.await.unwrap().unwrap_err().code.as_deref(),
        Some("57014")
    );

    let terminated = DatabaseService::server_activity(
        fixture.config.clone(),
        Some(BackendSignal {
            pid: holder_pid,
            terminate: true,
        }),
    )
    .await
    .unwrap();
    assert_eq!(terminated.signalled, Some(true));
    let counted = waiting.await.unwrap().unwrap();
    assert_eq!(counted.statements[0].rows[0][0].as_str(), Some("0"));
}
