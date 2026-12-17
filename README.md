# Taube

Taube is a PostgreSQL desktop client for macOS. Write SQL against a live catalog, keep several consoles open, and edit query results in a transaction. An optional assistant can use the current query and table definitions to suggest SQL.

[Download for Apple Silicon](https://marvinmaerz.com/projects/taube/) · [Run your first query](docs/GETTING_STARTED.md) · [Build from source](docs/NEW_MAC.md) · [Contribute](CONTRIBUTING.md)

The signed installer is for Apple Silicon Macs running macOS 12 or later. Open the disk image, drag Taube to Applications and launch it. The download page lists the published version and its checksum. This README describes the source on `main`, which can include changes for the next release.

![Taube displaying a customer query, its table definition in the sidebar, an AI explanation, and two result rows with an edit awaiting commit](docs/images/workspace.png)

The screenshot uses a sample database. The selected query has run, and the edited customer name has been submitted to PostgreSQL. **Commit** saves the change. **Roll back** restores the previous value.

## Working in Taube

- **Connect and browse.** Connect directly or through an SSH tunnel, configure TLS, and store credentials in macOS Keychain. You can import supported DataGrip connections and SSH settings. [Connections](docs/CONNECTORS.md) · [Credentials](docs/PASSWORD_MANAGERS.md)
- **Write SQL.** Run a selection, the statement at the caret, or a script. Completion follows table aliases and query scope. Jump to an object's definition or find its usages across project files. [SQL editor](docs/SQL_INTELLIGENCE.md)
- **Work with results.** Sort and page eligible queries on the server. Stage row changes, inspect a query plan, follow a foreign key, or export DDL. [Data workflows](docs/DATA_WORKFLOWS.md) · [Query plans](docs/QUERY_PLANS.md) · [DDL export](docs/DDL_EXPORT.md)
- **Explore PostgreSQL extensions.** [Map PostGIS results](docs/POSTGIS.md), overlay layers, filter shapes and sketch geometries. [Inspect pgvector embeddings](docs/PGVECTOR.md) and rank nearest neighbors.
- **Compare environments.** [Review schema and table differences](docs/SCHEMA_DESIGN.md) on separate read-only connections. [Import existing BirdSQL projects](docs/PORTABLE_PROJECTS.md) with a preview.
- **Maintain a database.** Back up with `pg_dump`, restore a dump or selected archive objects, and inspect active server sessions. [Backup and restore](docs/POSTGRES_TOOLS.md) · [Server activity](docs/SERVER_ACTIVITY.md)
- **Ask about a schema.** Use a downloaded model for completion and chat. Inspect the definitions behind an answer and review the proposed SQL before running it. [AI workspace](docs/AI_WORKSPACE.md)

## Development

The source supports installed Claude Code, OpenAI Codex and Google Antigravity as SQL chat providers. You can review which SQL and schema information will go to the selected provider before sending and pin table structures for external chat. [Assistant sharing settings](docs/AI_WORKSPACE.md#chat-with-an-installed-assistant)

The desktop shell and PostgreSQL backend use Rust and Tauri. The editor uses React and CodeMirror. Follow the macOS setup guide to select Node 24, the pinned Yarn and Rust toolchains, and PostgreSQL 17. Then run these commands from the checkout. [macOS setup](docs/NEW_MAC.md)

```sh
yarn install --immutable
yarn start
```

`yarn verify` runs the frontend checks, Rust checks, and integration tests against disposable PostgreSQL servers. `yarn test:ui` exercises the editor and workspace in WebKit. The contributor guide maps each part of the application to its tests. [Contributing](CONTRIBUTING.md) · [Verification](docs/VERIFICATION.md) · [Architecture](docs/ARCHITECTURE.md)

## License and security

Taube’s own code uses the MIT License. Dependencies and optional model weights have their own terms. Please report security issues through the private reporting channel. [License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Changelog](CHANGELOG.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Security policy](SECURITY.md) · [Documentation](docs/README.md)
