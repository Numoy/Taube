# PostgreSQL backup and restore

BirdSQL 0.1.13 supports PostgreSQL's local `pg_dump`, `pg_restore` and `psql` utilities. These are logical, per-database operations. The utilities are detected in Homebrew libpq/versioned PostgreSQL, Postgres.app and PATH, or supplied as absolute executable paths in the dialog. `brew install libpq` installs client tools without upgrading the database server.

## Back up

Choose **File → Back Up Database…** for the console's selected data source, or **Back Up…** from a data source, database, schema or table/view context menu. The context menu captures that source and exact object scope.

Choose schema and data, schema only, or data only. Formats are SQL (`.sql`), custom archive (`.dump`, compressed by PostgreSQL), tar (`.tar`) and directory archive (a folder). Custom is the default. A directory archive accepts 2–16 **Parallel jobs**; each job uses its own connection, so parallel jobs are refused for sources that use an SSH tunnel. It is written to a new folder and never replaces an existing file or folder. Select ownership for SQL and privileges when needed; archive ownership is controlled when restoring. Click **Back Up…** to select the destination in the native save dialog.

Backups use separate connections and only include committed changes. They do not submit grid edits or commit/roll back the query session. A schema/table scope can depend on objects outside the selection; use the entire database for its complete object dependencies. The destination is replaced atomically only after successful output and file synchronization. Canceled/failed backups leave an existing destination unchanged. The finished file is readable by its owner only (a directory archive's folder likewise). Output is written without a fixed size cap; available disk space and a 24-hour operation limit apply. **Cancel operation** interrupts the running utility. Cancel an open system save chooser within that chooser.

The **Roles and tablespaces (cluster globals)** scope runs `pg_dumpall --globals-only --no-role-passwords` and saves one SQL script. It contains roles, memberships and tablespaces for the whole server, no database contents and no password hashes; set role passwords again after replaying it. The connecting role needs permission to read the role catalogs.

**Export DDL…** remains a quick structure-only SQL export, with its existing two-minute/100 MiB limit.

## Restore

Choose **File → Restore Database…**, or **Restore…** on a source/database context menu. Select a backup file, or **Choose backup folder…** for a directory archive, review the displayed source and database/host/port, choose the options, then confirm that you trust the backup and want to restore it into that target. Nothing runs until **Restore** is clicked. Changing an option clears the confirmation.

The directory preview counts the regular files directly inside the selected folder, including its table of contents, table data and large objects. BirdSQL rechecks the format and byte count before restoring. Same-size changes require a separate checksum to detect.

Custom and tar archives run through `pg_restore --single-transaction --exit-on-error`. You can restore all available contents, schema only or data only. Ownership and grants default off. **Drop matching objects before restoring** explicitly enables `--clean --if-exists`; it replaces objects present in the archive, not unrelated objects. It is unavailable for data-only restore. Restoring data only requires the corresponding structure to exist, and existing constraints can reject duplicate/conflicting rows.

**Select objects to restore…** reads the archive's table of contents with `pg_restore --list` (no database connection) and restores only the checked entries through `--use-list`. A table's definition, its data, indexes and constraints are separate entries; dependencies are not added automatically, so PostgreSQL rejects a selection whose prerequisites are missing in the target. The entry list is read again from the file when the restore starts. Archives with more than 20,000 entries must be restored completely. Changing the selection clears the confirmation.

Custom and directory archives accept 2–16 **Parallel jobs**. PostgreSQL cannot combine parallel restore with `--single-transaction`: a parallel restore keeps `--exit-on-error` but a failure or cancellation leaves the objects restored so far. With one job the restore stays in one transaction.

SQL files run through `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1`. Archive-only controls are hidden: SQL runs as written. The transaction wrapper rolls back ordinary dump statements on errors, but scripts with explicit transaction commands, database switching or psql meta-commands can override it. Only restore trusted backups; both scripts and archives can execute code from their source database. Cancellation near completion or a lost connection cannot prove whether the server committed. Verify the destination before retrying. PostgreSQL sequence changes also have their normal nontransactional behavior.

Restore is blocked while this window has pending grid edits or an open transaction. Before starting, BirdSQL checks transaction status, disconnects its current query session and retains fetched rows as read-only snapshots. The native service prevents conflicting session operations during restore. Schema cache for the selected source is invalidated on completion or failure. Expand/refresh the source or reconnect and rerun queries afterward. Other project windows and applications are independent; close or finish their conflicting transactions yourself.

## Connections and compatibility

Saved Keychain credentials, external credential providers, SSH passwords/keys/agents, verified SSH host keys, TLS CA/hostname verification and channel binding follow the existing connection settings. Passwords go in the utility's environment, not command-line arguments, and diagnostics redact resolved secrets. SSH forwards to the original database host while retaining its hostname for TLS verification. Utilities use isolated PostgreSQL environment defaults and do not read the user's normal password/service files.

Use `pg_dump` at least as new as the source server. Use restore tools compatible with the archive, and a destination PostgreSQL version compatible with the emitted SQL. Dumping with a newer client does not promise restoration into an older server. Referenced roles, extensions and external dependencies must exist where required. Client paths apply to the current dialog and are not bundled into BirdSQL.

Complete `pg_dumpall` cluster dumps, database creation, scheduled backups and physical/WAL backups are not exposed. Restore targets an existing database. This feature does not replace a production backup/retention and recovery strategy.

References: [pg_dump](https://www.postgresql.org/docs/current/app-pgdump.html), [pg_restore](https://www.postgresql.org/docs/current/app-pgrestore.html), [psql](https://www.postgresql.org/docs/current/app-psql.html).
