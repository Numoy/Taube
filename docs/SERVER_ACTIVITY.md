# Server activity

**File → Server Activity…** (also in Find Action) opens the Server activity view in the Services dock. You can edit or run SQL above it and switch between Query results and Server activity. The monitor stays bound to the source you opened it for. Its table lists the client backends of the selected data source's server from `pg_stat_activity`: process ID, user, database, application, state, time in that state, transaction age, wait event, blocking process IDs from `pg_blocking_pids`, and the query text. Blocked sessions are highlighted. The list is bounded to 500 backends and 4,000 characters per query.

Each read uses a separate connection with the source's saved credentials, SSH and TLS settings, and closes it afterwards. It does not use or change a console's query session or transaction. Refresh manually or every five seconds while the monitor is visible. Automatic refresh opens a new connection (and SSH tunnel, where configured) each time. A failed read shows the error with **Retry**.

PostgreSQL shows other users' query text only to superusers and members of `pg_read_all_stats`; other rows report insufficient privilege.

## Cancel and terminate

Select a backend, then:

- **Cancel query** calls `pg_cancel_backend`. The session stays connected.
- **Terminate session…** needs a second confirming click and calls `pg_terminate_backend`. The session is closed and its open transaction rolled back.

Both need the PostgreSQL privileges for the target backend (same role, `pg_signal_backend`, or superuser). Taube enforces the source’s read-only setting in PostgreSQL session management and disables both controls in the monitor. The list is read again after each signal. A signal can target one of Taube's own console sessions; that console then reports its lost query or connection in the usual way.

## Health tabs and live LISTEN / NOTIFY channels

The Database Monitor dock includes five views:

- **Sessions:** `pg_stat_activity` backends with cancel/terminate controls.
- **Locks:** Active relation locks and waiting sessions from `pg_locks` and `pg_blocking_pids`.
- **Slow Queries:** Top statements by total execution time from `pg_stat_statements` (when installed), with one-click Open in Console.
- **Storage & Health:** Buffer cache hit ratio, largest tables with dead-tuple bloat ratios, unused non-unique indexes (with `DROP INDEX CONCURRENTLY` helper SQL), and live `pg_stat_progress_*` maintenance operations (`VACUUM`, `CREATE INDEX`, `ANALYZE`).
- **Channels:** Dedicated live PostgreSQL `LISTEN`/`NOTIFY` inspector to subscribe to channels, stream incoming notifications with formatted JSON payloads, filter or pause the stream, and send test `NOTIFY` payloads on writable sources.

## Verification

`src-tauri/tests/server_activity.rs` and `src-tauri/tests/monitor_and_channels.rs` run against isolated PostgreSQL clusters: verifying sessions, lock waiters, health snapshots (storage, unused indexes, cache ratio), and live `LISTEN`/`NOTIFY` delivery with read-only enforcement. `tests/ui/server-activity.spec.ts` and `tests/ui/database-monitor-channels.spec.ts` cover all monitor tabs in WebKit.
