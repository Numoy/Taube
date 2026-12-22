# Taube Documentation

Guides are organized by user workflow and contributor engineering area.

## Using Taube

- [Getting started](GETTING_STARTED.md): First connection, query execution, and project basics
- [Connections and SSH](CONNECTORS.md): Direct TCP, Unix sockets, TLS/mTLS certificates, SSH tunnels, local discovery, and client imports (DataGrip, TablePlus, DBeaver, pgAdmin, `.pgpass`, `pg_service.conf`)
- [Password managers and Keychain](PASSWORD_MANAGERS.md): macOS Keychain storage, environment variables, custom CLI credential commands, and 1Password CLI integration
- [SQL intelligence](SQL_INTELLIGENCE.md): Schema-aware completion, definitions, usages, and formatting
- [Query parameters](QUERY_PARAMETERS.md): Named parameter prompts and value types
- [Data workflows](DATA_WORKFLOWS.md): Result grid editing, extractors, column stats, SVG charts, rich cell viewers, SQL snippets, streaming exports (CSV/JSON/NDJSON/SQL/Markdown/XLSX), and bulk `COPY` import
- [PostGIS maps](POSTGIS.md) covers layers, styling, spatial filters, drawing and reprojection.
- [pgvector](PGVECTOR.md) covers embedding inspection, similarity charts and nearest-neighbor SQL.
- [Related records](RELATED_RECORDS.md): Following foreign keys across tables and result tabs
- [Query plans](QUERY_PLANS.md): `EXPLAIN` / `ANALYZE`, plan comparison, and bottleneck inspection
- [Schema design and comparison](SCHEMA_DESIGN.md): Creating/modifying tables, interactive ER diagrams, comparing schemas and table data with reviewable sync SQL
- [DDL export](DDL_EXPORT.md): Structure-only SQL script export
- [Backup and restore tools](POSTGRES_TOOLS.md): `pg_dump` / `pg_restore` directory backups and selective restores
- [Server activity](SERVER_ACTIVITY.md): Monitoring sessions, locks, slow queries, storage bloat, unused indexes, progress views, and live `LISTEN`/`NOTIFY` channels
- [Activity and diagnostics](ACTIVITY.md): Application diagnostics and support reports
- [Portable projects](PORTABLE_PROJECTS.md): Importing BirdSQL projects and transferring sanitized `.taube` packages
- [Preferences](PREFERENCES.md): Workspace appearance, font sizing, row density, and execution settings

## AI & Automation

- [AI workspace](AI_WORKSPACE.md): Inline suggestions, SQL chat, schema discovery, installed CLI providers, and cloud configuration
- [Local AI](LOCAL_AI.md): Local GGUF model downloads, hardware sizing, inference limits, and SQL validator constraints
- [MCP server](MCP.md): Opt-in read-only database and project tools for Model Context Protocol clients

## Building, Testing & Releasing

- [macOS setup](NEW_MAC.md): Toolchains (Node, Yarn, Rust, PostgreSQL 17) and local startup
- [Architecture](ARCHITECTURE.md): Window, project, session, and result-tab ownership
- [Interface design](INTERFACE_DESIGN.md): Dialog structure, CSS ownership, and layout verification
- [Verification](VERIFICATION.md): Static checks, disposable PostgreSQL integration suites, WebKit tests, and coverage gates
- [Native smoke checks](NATIVE_SMOKE.md): Isolated installed-app verification checklist
- [Signing and state transfer](SIGNING_AND_STATE.md): Credential helper architecture and signing-machine state
- [Distribution](DISTRIBUTION.md): Developer ID signing, notarization, third-party notices, and website assets
- [Installer design](INSTALLER.md): DMG Finder layout and preview verification
- [In-app updates](UPDATES.md): Signed Minisign updater feeds, preparation, and hosting
