# Project MCP server

Taube exposes its projects to MCP clients such as Claude through a stdio server built into the application executable:

```sh
/Applications/Taube.app/Contents/MacOS/taube --mcp
```

Register it in Claude Code with:

```sh
claude mcp add taube -- /Applications/Taube.app/Contents/MacOS/taube --mcp
```

## Tools

| Tool | Effect |
| --- | --- |
| `list_projects` | Names, ids, counts and whether each project is open in a window. |
| `get_project` | Connection settings and SQL tabs of one project. |
| `create_project` | New project, optionally with connections and SQL tabs. |
| `rename_project` | Rename a project. |
| `save_connection` | Add a connection or change the given fields of one. |
| `save_tab` | Add a SQL draft tab or change the given fields of one. |
| `remove_tab` | Remove a SQL tab and its draft. |
| `list_tables` | Tables and views of a shared connection's database. |
| `describe_table` | Columns, types, defaults, constraints and comments of one table. |
| `run_query` | One read-only query; up to `maxRows` rows (default 200, at most 1,000) as text values, at most 1 MiB. |
| `explain_query` | PostgreSQL `EXPLAIN (FORMAT JSON)` query plan without executing `ANALYZE`. |
| `server_activity` | Active PostgreSQL client sessions and lock waiters via `pg_stat_activity`. |

Projects are addressed by id or exact name, connections by id or name, tabs by id.

## Boundaries

- The project tools execute no SQL and open no database connection. Only the three database tools below do.
- Passwords, SSH passwords, passphrases, key paths, certificate paths and credential-source references cannot be set and are never returned. A new connection requires its password in Taube. The `--mcp` process never calls the credential helper or Keychain.
- Tool results contain connection metadata and SQL drafts, which the MCP client sends to its model provider. History, cached catalogs, result recipes and recovered edits are not returned.
- New tabs are drafts without a file path.
- A project open in a Taube window is protected against conflicting edits by default. Pass `"liveSync": true` on `save_tab`, `save_connection`, or `rename_project` while Taube is running to merge newly added tabs, connections, or project renames into the open window without overwriting unsaved edits. Reading and creating projects always work.
- The TLS mode of an existing connection cannot be changed, its read-only or production marking cannot be lifted, and a connection that reads credentials from a password manager or environment variable cannot have its host, port or SSH tunnel changed. Saved Keychain passwords are already bound to host, port, database, user and tunnel.
- There is no tool to delete a project or a connection.

## Database tools

`list_tables`, `describe_table` and `run_query` are off for every connection until **Allow MCP clients to read this database** is enabled for it in Data Sources. The setting cannot be changed through MCP, is reported as `mcpAccess` by `get_project`, and is cleared in portable project packages. While it is on, `save_connection` cannot change that connection's host, port, database, user or SSH tunnel.

- They run only inside the running Taube application, which loads the saved credentials the same way it does for its own connections. Without a running application the `--mcp` process refuses them; it does not open connections or read credentials itself.
- Each call opens a separate connection and closes it afterwards. Console sessions, their transactions and uncommitted changes are not used or visible.
- The query runs as a cursor inside `BEGIN READ ONLY` with a 30-second statement timeout and a 5-second lock timeout, and the transaction is always rolled back. One statement is accepted: `SELECT`, `VALUES` or `WITH` without data-modifying parts. Scripts, writes and DDL are rejected by PostgreSQL.
- A read-only transaction does not stop functions with side effects outside the transaction, for example `pg_terminate_backend`, advisory locks, `dblink` or other untrusted functions. Share connections whose PostgreSQL role is itself limited to what a client may do.
- Returned rows go to the MCP client and its model provider. Any local process running as the same macOS user can reach the owner-only socket and therefore the shared connections.
- Calls are answered one at a time; a slow query delays other MCP calls until it finishes or times out.

## How it reaches the workspace

`src-tauri/src/mcp.rs` holds the tool logic, the stdio JSON-RPC loop and the local transport. While Taube runs it listens on `mcp.sock` in the application data directory (owner-only) and holds `mcp.lock`. The `--mcp` process forwards each tool call to that socket, where it runs under the same operation and window locks as the application's own project commands and emits `projects-changed`. When Taube is not running the process takes `mcp.lock` and edits `projects.json` through the normal validated atomic save. If the lock is held but the socket is unreachable, writes are refused instead of racing the application.

The protection requires that the running Taube contains this server. A Taube build without it holds neither the lock nor the socket, so quit an older running instance before using a newer `--mcp` executable, and do not point the server at a data directory used by an older running build. An older executable started with `--mcp` opens the normal application window instead.

Further limits: launching Taube in the same instant as a direct edit is not excluded, and a second simultaneously running Taube instance is not visible to the server.
