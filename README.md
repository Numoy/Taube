# BirdSQL

BirdSQL is a PostgreSQL desktop client for macOS. Browse your schema, write SQL with completion, and edit query results in a transaction. The app uses Rust, Tauri, React and CodeMirror.

[Download BirdSQL for Apple Silicon Macs](https://marvinmaerz.com/projects/birdsql/)

## Working with PostgreSQL

- Connect directly or through an SSH tunnel. Configure TLS, store credentials in macOS Keychain, or use supported 1Password and environment references. You can also import supported connection and SSH settings from DataGrip. [Connections](docs/CONNECTORS.md) · [Credentials](docs/PASSWORD_MANAGERS.md)
- Open multiple projects or SQL consoles. Run the selection, choose a statement at the caret, or run a whole script. Completion uses the PostgreSQL catalog, query scope and the suggestions you’ve accepted. Navigate to definitions and find usages across project SQL files. [SQL editor](docs/SQL_INTELLIGENCE.md)
- Filter, sort and page through eligible table results on the server. Stage row updates, additions and deletions, then submit, commit or roll back. Follow foreign keys, inspect query plans and compare schemas. [Working with data](docs/DATA_WORKFLOWS.md) · [Query plans](docs/QUERY_PLANS.md) · [Schema design](docs/SCHEMA_DESIGN.md)
- Export DDL, create or restore PostgreSQL backups, and monitor server activity. Long-running jobs expose progress and cancellation. [DDL export](docs/DDL_EXPORT.md) · [Backup and restore](docs/POSTGRES_TOOLS.md) · [Server activity](docs/SERVER_ACTIVITY.md)
- Use optional AI completion and chat alongside the query. A local model runs on your Mac after you download it. Cloud providers require explicit configuration. You can inspect the database definitions used for a response and review proposed SQL before execution. [AI workspace](docs/AI_WORKSPACE.md)

## Build from source

On a Mac, install the Xcode Command Line Tools, Node 24, Corepack, Rust and CMake. The setup guide includes the tested toolchain and Homebrew commands. A development build can run without release signing credentials. [macOS setup](docs/NEW_MAC.md)

```sh
corepack enable
yarn install --immutable
yarn start
```

## Tests

With PostgreSQL 17 installed through Homebrew, run the source checks and isolated database integration tests, then run WebKit separately.

```sh
FIELDWORK_POSTGRES_BIN="$(brew --prefix postgresql@17)/bin" RUST_TEST_THREADS=2 CARGO_BUILD_JOBS=2 yarn verify
yarn exec playwright install webkit
yarn test:ui
```

The Rust integration tests create temporary PostgreSQL clusters and exercise SQL, transactions, TLS and SSH. WebKit uses synthetic database and native-command fixtures. Native Keychain, installed-app and signed updater checks have separate opt-in procedures. [Verification guide](docs/VERIFICATION.md)

## Contributing

The interface lives in `src/renderer`, shared contracts in `src/shared`, and the Rust backend in `src-tauri/src`. Changes to query execution, result ownership, or credentials should preserve the invariants in the architecture guide. To report a vulnerability privately, follow the security policy. [Architecture](docs/CONTINUING.md) · [Security policy](SECURITY.md)

Maintainers can build the notarized Apple Silicon installer and signed update archive with the release procedures. [Distribution](docs/DISTRIBUTION.md) · [Updates](docs/UPDATES.md)

## License

BirdSQL’s own code is available under the [MIT License](LICENSE). Dependencies, icons from third-party libraries and optional model weights retain their respective licenses. See [Third-party notices](THIRD_PARTY_NOTICES.md).
