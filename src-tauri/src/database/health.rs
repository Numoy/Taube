use super::{AppError, ConnectionConfig, DatabaseService, METADATA_TIMEOUT};
use serde::Serialize;
use tokio::time::timeout;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LockEntry {
    pub pid: i32,
    pub blocked_by: Vec<i32>,
    pub user: String,
    pub database: String,
    pub relation: String,
    pub mode: String,
    pub lock_type: String,
    pub granted: bool,
    pub wait_seconds: i64,
    pub query: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlowQueryEntry {
    pub query_id: String,
    pub query: String,
    pub calls: i64,
    pub total_time_ms: f64,
    pub mean_time_ms: f64,
    pub rows: i64,
    pub shared_hit_ratio: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableStorageEntry {
    pub schema: String,
    pub name: String,
    pub total_bytes: i64,
    pub table_bytes: i64,
    pub index_bytes: i64,
    pub live_tuples: i64,
    pub dead_tuples: i64,
    pub dead_ratio: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnusedIndexEntry {
    pub schema: String,
    pub table: String,
    pub index: String,
    pub size_bytes: i64,
    pub scans: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationProgressEntry {
    pub kind: String,
    pub pid: i32,
    pub database: String,
    pub relation: String,
    pub phase: String,
    pub percent: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseHealthSnapshot {
    pub locks: Vec<LockEntry>,
    pub slow_queries: Vec<SlowQueryEntry>,
    pub slow_queries_available: bool,
    pub slow_queries_note: Option<String>,
    pub storage: Vec<TableStorageEntry>,
    pub unused_indexes: Vec<UnusedIndexEntry>,
    pub cache_hit_ratio: Option<f64>,
    pub progress: Vec<OperationProgressEntry>,
}

const LOCKS_SQL: &str = "SELECT l.pid, pg_catalog.pg_blocking_pids(l.pid), coalesce(a.usename::text, ''), coalesce(a.datname::text, ''), coalesce(n.nspname::text || '.' || c.relname::text, l.locktype::text), coalesce(l.mode::text, ''), coalesce(l.locktype::text, ''), l.granted, coalesce(floor(extract(epoch FROM clock_timestamp() - a.state_change))::bigint, 0) AS wait_seconds, left(coalesce(a.query, ''), 1000) FROM pg_catalog.pg_locks l LEFT JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid LEFT JOIN pg_catalog.pg_class c ON c.oid = l.relation LEFT JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE l.pid <> pg_catalog.pg_backend_pid() AND (NOT l.granted OR pg_catalog.cardinality(pg_catalog.pg_blocking_pids(l.pid)) > 0 OR l.relation IS NOT NULL) ORDER BY l.granted ASC, wait_seconds DESC, l.pid LIMIT 200";

const STORAGE_SQL: &str = "SELECT s.schemaname::text, s.relname::text, pg_catalog.pg_total_relation_size(s.relid), pg_catalog.pg_table_size(s.relid), pg_catalog.pg_indexes_size(s.relid), coalesce(s.n_live_tup, 0), coalesce(s.n_dead_tup, 0) FROM pg_catalog.pg_stat_user_tables s WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_locks l WHERE l.relation = s.relid AND l.mode = 'AccessExclusiveLock') ORDER BY pg_catalog.pg_total_relation_size(s.relid) DESC LIMIT 50";

const UNUSED_INDEXES_SQL: &str = "SELECT s.schemaname::text, s.relname::text, s.indexrelname::text, pg_catalog.pg_relation_size(s.indexrelid), coalesce(s.idx_scan, 0) FROM pg_catalog.pg_stat_user_indexes s JOIN pg_catalog.pg_index i ON i.indexrelid = s.indexrelid WHERE NOT i.indisprimary AND NOT i.indisunique AND coalesce(s.idx_scan, 0) = 0 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_locks l WHERE l.relation IN (s.relid, s.indexrelid) AND l.mode = 'AccessExclusiveLock') ORDER BY pg_catalog.pg_relation_size(s.indexrelid) DESC LIMIT 50";

const CACHE_HIT_SQL: &str = "SELECT CASE WHEN blks_hit + blks_read > 0 THEN (blks_hit::double precision / (blks_hit + blks_read)::double precision) * 100.0 END FROM pg_catalog.pg_stat_database WHERE datname = pg_catalog.current_database()";

const PROGRESS_SQL: &str = "SELECT 'VACUUM'::text, p.pid, coalesce(p.datname::text, ''), coalesce(p.relid::regclass::text, ''), coalesce(p.phase, ''), CASE WHEN p.heap_blks_total > 0 THEN (p.heap_blks_scanned::double precision / p.heap_blks_total::double precision) * 100.0 END FROM pg_catalog.pg_stat_progress_vacuum p UNION ALL SELECT 'CREATE INDEX'::text, p.pid, coalesce(p.datname::text, ''), coalesce(p.relid::regclass::text, ''), coalesce(p.phase, ''), CASE WHEN p.blocks_total > 0 THEN (p.blocks_done::double precision / p.blocks_total::double precision) * 100.0 END FROM pg_catalog.pg_stat_progress_create_index p UNION ALL SELECT 'ANALYZE'::text, p.pid, coalesce(p.datname::text, ''), coalesce(p.relid::regclass::text, ''), coalesce(p.phase, ''), CASE WHEN p.sample_blks_total > 0 THEN (p.sample_blks_scanned::double precision / p.sample_blks_total::double precision) * 100.0 END FROM pg_catalog.pg_stat_progress_analyze p LIMIT 50";

impl DatabaseService {
    pub async fn database_health(
        config: ConnectionConfig,
    ) -> Result<DatabaseHealthSnapshot, AppError> {
        let (_, connection) = Self::connect_one_shot(config, "Inspect Database Health").await?;
        let client = &connection.control.client;
        timeout(METADATA_TIMEOUT, async {
            client
                .batch_execute(
                    "BEGIN READ ONLY; SET LOCAL statement_timeout = '8s'; SET LOCAL lock_timeout = '2s'",
                )
                .await?;
            let result = collect_health(client).await;
            let _ = client.batch_execute("ROLLBACK").await;
            result
        })
        .await
        .map_err(|_| AppError::message("Reading database health metrics timed out."))?
    }
}

async fn collect_health(
    client: &tokio_postgres::Client,
) -> Result<DatabaseHealthSnapshot, AppError> {
    let locks = client
        .query(LOCKS_SQL, &[])
        .await?
        .into_iter()
        .map(|row| LockEntry {
            pid: row.get(0),
            blocked_by: row.get(1),
            user: row.get(2),
            database: row.get(3),
            relation: row.get(4),
            mode: row.get(5),
            lock_type: row.get(6),
            granted: row.get(7),
            wait_seconds: row.get(8),
            query: row.get(9),
        })
        .collect();

    let storage = client
        .query(STORAGE_SQL, &[])
        .await?
        .into_iter()
        .map(|row| {
            let live: i64 = row.get(5);
            let dead: i64 = row.get(6);
            let total_tup = live + dead;
            let dead_ratio = if total_tup > 0 {
                (dead as f64 / total_tup as f64) * 100.0
            } else {
                0.0
            };
            TableStorageEntry {
                schema: row.get(0),
                name: row.get(1),
                total_bytes: row.get(2),
                table_bytes: row.get(3),
                index_bytes: row.get(4),
                live_tuples: live,
                dead_tuples: dead,
                dead_ratio,
            }
        })
        .collect();

    let unused_indexes = client
        .query(UNUSED_INDEXES_SQL, &[])
        .await?
        .into_iter()
        .map(|row| UnusedIndexEntry {
            schema: row.get(0),
            table: row.get(1),
            index: row.get(2),
            size_bytes: row.get(3),
            scans: row.get(4),
        })
        .collect();

    let cache_hit_ratio = client
        .query_opt(CACHE_HIT_SQL, &[])
        .await?
        .and_then(|row| row.get::<_, Option<f64>>(0));

    let progress = client
        .query(PROGRESS_SQL, &[])
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|row| OperationProgressEntry {
            kind: row.get(0),
            pid: row.get(1),
            database: row.get(2),
            relation: row.get(3),
            phase: row.get(4),
            percent: row.get(5),
        })
        .collect();

    let (slow_queries, slow_queries_available, slow_queries_note) =
        collect_slow_queries(client).await;

    Ok(DatabaseHealthSnapshot {
        locks,
        slow_queries,
        slow_queries_available,
        slow_queries_note,
        storage,
        unused_indexes,
        cache_hit_ratio,
        progress,
    })
}

async fn collect_slow_queries(
    client: &tokio_postgres::Client,
) -> (Vec<SlowQueryEntry>, bool, Option<String>) {
    let ext_schema: Option<String> = client
        .query_opt(
            "SELECT n.nspname::text FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_stat_statements'",
            &[],
        )
        .await
        .ok()
        .flatten()
        .map(|row| row.get(0));
    let Some(schema) = ext_schema else {
        return (
            Vec::new(),
            false,
            Some("Install the pg_stat_statements extension to inspect slow queries.".into()),
        );
    };
    collect_slow_queries_from(client, &schema).await
}

async fn collect_slow_queries_from(
    client: &tokio_postgres::Client,
    schema: &str,
) -> (Vec<SlowQueryEntry>, bool, Option<String>) {
    let view = format!(
        "{}.{}",
        crate::grid::quote(schema),
        crate::grid::quote("pg_stat_statements")
    );
    let sql = format!(
        "SELECT coalesce(queryid::text, ''), left(coalesce(query, ''), 2000), calls::bigint, total_exec_time::double precision, mean_exec_time::double precision, rows::bigint, CASE WHEN shared_blks_hit + shared_blks_read > 0 THEN (shared_blks_hit::double precision / (shared_blks_hit + shared_blks_read)::double precision) * 100.0 END FROM {view} ORDER BY total_exec_time DESC LIMIT 50"
    );
    let _ = client.batch_execute("SAVEPOINT taube_slow_q").await;
    match client.query(&sql, &[]).await {
        Ok(rows) => {
            let _ = client.batch_execute("RELEASE SAVEPOINT taube_slow_q").await;
            let entries = rows
                .into_iter()
                .map(|row| SlowQueryEntry {
                    query_id: row.get(0),
                    query: row.get(1),
                    calls: row.get(2),
                    total_time_ms: row.get(3),
                    mean_time_ms: row.get(4),
                    rows: row.get(5),
                    shared_hit_ratio: row.get(6),
                })
                .collect();
            (entries, true, None)
        }
        Err(error) => {
            let _ = client
                .batch_execute("ROLLBACK TO SAVEPOINT taube_slow_q")
                .await;
            (
                Vec::new(),
                false,
                Some(format!(
                    "pg_stat_statements could not be read: {}",
                    AppError::from(error).message
                )),
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn slow_queries_reader_parses_rows_and_rolls_back_savepoint_on_errors() {
        let (fixture, db) = crate::postgres_fixture::PostgresFixture::start().await;
        db.execute(
            "CREATE VIEW public.pg_stat_statements AS
             SELECT 77::bigint AS queryid, 'SELECT * FROM orders'::text AS query,
                    12::bigint AS calls, 120.5::double precision AS total_exec_time,
                    10.04::double precision AS mean_exec_time, 50::bigint AS rows,
                    90::bigint AS shared_blks_hit, 10::bigint AS shared_blks_read;"
                .into(),
        )
        .await
        .unwrap();
        let (_, connection) =
            DatabaseService::connect_one_shot(fixture.config.clone(), "Test Slow Queries")
                .await
                .unwrap();
        let client = &connection.control.client;
        client.batch_execute("BEGIN READ ONLY").await.unwrap();
        let (entries, available, note) = collect_slow_queries_from(client, "public").await;
        assert!(available);
        assert!(note.is_none());
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].query_id, "77");
        assert_eq!(entries[0].calls, 12);

        let (empty, err_available, err_note) =
            collect_slow_queries_from(client, "missing_schema").await;
        assert!(empty.is_empty());
        assert!(!err_available);
        assert!(
            err_note
                .unwrap()
                .contains("pg_stat_statements could not be read")
        );
        client.batch_execute("ROLLBACK").await.unwrap();
    }
}
