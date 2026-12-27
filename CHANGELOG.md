# Changelog

Notable changes for each Taube release. The signed update feed reads the per-version notes under [docs/releases](docs/releases).

## 1.3.1

- Fix macOS in-app updates opening a second unpinned Dock icon by waiting for the exiting process to finish, refreshing LaunchServices on the replaced app bundle, and relaunching cleanly from `RunEvent::Exit`.
- Upgrade `russh` to `0.67.1`, resolving upstream SSH client security advisories (`GHSA-2g9f-8rqf-xc75`, `GHSA-m769-ww2m-fh88`, `GHSA-m368-c43x-645j`).
- Update Rust (`tauri 2.13.1`, `tokio 1.55.0`, `serde 1.0.230`, `zip 9.10.1`, `tar 0.4.47`, `roxmltree 0.21.3`), JavaScript, Yarn (`4.19.0`), and GitHub Actions (`codeql-action` `v4.39.7`, `osv-scanner-action` `v2.8.1`) dependencies, clearing all yanked crate warnings.

## 1.3.0

- Expand grid copy extractors (TSV, CSV, SQL INSERT, SQL UPDATE, SQL IN, Markdown, JSON, NDJSON) and add streaming exports to XLSX, NDJSON, SQL INSERT, and Markdown.
- Add client-side column statistics, selection quick stats, and an interactive SVG Result Chart View (bar, line, scatter, histogram with aggregation and SVG export).
- Improve editable result grids with an inline bottom quick-add row, clearer row checkboxes and full-row selection styling, Select All toggle, row-mode Backspace/Delete, and contextual Delete, Duplicate, Form View, and Undo Delete actions.
- Expand Database Explorer with indexes, constraints, triggers, RLS policies, partitions, table sizes and row estimates, materialized view refresh, sequences, roles, and publications.
- Add searchable JSONB tree and bytea hex/UTF-8/image previews in Record Inspector, plus reviewable INSERT/UPDATE/DELETE sync SQL generation in Table Data Comparison.
- Add an interactive Schema ER Diagram with pan/zoom, neighborhood hops, search, and SVG export, and extend the Visual Table Designer with Create New Table mode, CHECK/UNIQUE constraints, composite foreign keys, partial and non-btree indexes, and table comments.
- Expand Server Activity into a Database Monitor with Locks, Slow Queries (`pg_stat_statements`), Storage/Bloat/Unused Indexes/Cache Hit/maintenance progress views, and a live `LISTEN`/`NOTIFY` Channels inspector.
- Add six native PostgreSQL extension plugins (`timescaledb`, `pg_cron`, `ltree`, `hstore`, `pg_trgm`, and `pg_stat_statements`).
- Add project SQL snippets with `:named_parameters`, starred query history with execution metadata, and transactional streaming `COPY FROM STDIN` bulk import (CSV/TSV/NDJSON with dry-run rollback).
- Add mTLS client certificates, Unix domain socket connections, custom CLI credential commands, local PostgreSQL auto-discovery, external client importers (TablePlus, DBeaver, pgAdmin, `.pgpass`, `pg_service.conf`), and expanded MCP tools (`explain_query`, `server_activity`, and `liveSync`).

## 1.2.0

- See which tab is using a shared session, how long it has been busy, and open an independent console without interrupting it.
- Stop queued SQL before it is sent, retry cancellation, or explicitly disconnect a stalled session after cancellation. Check uncertain transaction state without repeating the query.
- Search full SQL in project history and reopen a match for review. Keep the active tab visible when resizing the window.
- Keep keyboard and clipboard actions away from hidden grid cells in Map and Neighbors, and limit offline grid drawing at extreme zoom levels.
- Import version 1 BirdSQL project exports with a preview and fresh project identities.
- Reproject complete PostGIS pages, validate GeoJSON exports, and transform known spatial projections when streaming through PostGIS. Explore multiple layers, style by column, filter with a box and draw shapes to copy as WKT or EWKT.
- Inspect pgvector embeddings, rank neighbors on the current page and prepare nearest-neighbor queries in Explorer.
- Compare visible table rows by key across databases or schemas using separate read-only snapshots.
- Give SQL chat clearer guidance about historical comparisons and matching event ownership from catalog keys.
- Update the build and lint dependency `semver` to 7.8.6.

## 1.1.0

Adds a declarative PostgreSQL extension plugin architecture (`src/renderer/extensions`, `src-tauri/src/extensions`) with an Extensions preferences tab and Explorer plugin badges.

Adds native PostGIS support: EWKB/EWKT/WKT/GeoJSON codecs and copy conversions, a spatial cell editor with live length/area metrics and map point picking, inspector geometry previews, streaming GeoJSON export, Explorer PostGIS SQL helper menus, and `ST_Transform` SRID reprojection.

Adds an interactive Map result view with both a 2D map (Web Mercator and Cartesian modes, offline world coastline atlas, and proxied CARTO/OSM basemaps) and a 3D orthographic globe with great-circle horizon clipping, backside indicator, and scale bar.

## 1.0.1

Updates locked Rust dependencies to resolve security advisories in `p521` (0.14.1) and `serde_json` (1.0.157).

Fixes CI Corepack setup for Yarn verification and updates CodeQL and OSV-Scanner configuration.

## 1.0.0

First public release as Taube, formerly BirdSQL, with a new pigeon-and-key identity, updated macOS installer artwork, and a dedicated Taube update channel.

Connect to PostgreSQL directly or over SSH with custom TLS roots, DataGrip import, and credentials stored in macOS Keychain, 1Password, or process environment variables. Keep separate projects with their own connections, saved SQL files, and query history.

Write SQL with schema-aware completion, multi-console sessions, visual query plans, schema inspection, and migration diffs. Edit query results in place with explicit Submit, Commit, and Roll back controls, plus pg_dump backups, pg_restore restores, DDL export, and Server Activity monitoring.

Optional AI assistance supports on-device local models for inline SQL suggestions and schema-grounded chat, alongside installed Claude Code, OpenAI Codex, and Google Antigravity with explicit recipient and context review and table pinning.

Includes updated JavaScript and Rust dependencies, including tokio-postgres 0.7.19.

Users moving from BirdSQL 0.3.x should install the Taube 1.0.0 DMG manually once to switch to the Taube application and update feed.

## 0.3.9

Installed Claude Code now uses the SQL chat panel alongside Codex and Antigravity. Review the recipient and shared context before sending, and pin table structures for an external assistant.

Database operations handle cancellation and concurrent sessions more reliably. Backup and restore validate selected files and PostgreSQL tool paths, and connections with a custom certificate authority trust only the supplied roots.

Dialogs, query plans and workspace loading handle failures more clearly. Keyboard focus, accessibility and update progress reporting have been improved.

This release also includes the SQL editor, result copying, schema comparison and portable project fixes prepared for 0.3.8.

## 0.3.8

Copying a selection as CSV now preserves the difference between a database NULL and an empty string. Single-cell TSV copies preserve tabs, quotes and line breaks. You can paste a JSON array into a PostgreSQL array column.

The SQL editor handles large scripts more efficiently, recognizes more PostgreSQL type casts and follows procedure calls with variadic arguments. Schema comparison orders dependent table and index changes before generating the migration SQL.

Canceling an assistant SQL check releases its database session for the next operation. The catalog can load while a query transaction is in an error state. Closing a dialog with Escape returns keyboard focus to the control that opened it.

Portable project exports omit local certificate paths, SSH key and agent paths, and password-manager references.

The embedded Claude terminal has been replaced with unified installed Claude Code SQL chat alongside table pinning in the AI composer.

## 0.3.7

The left tool rail has been removed to give SQL and results more room. Explorer sits beside the project name, AI chat opens from the upper right, and Services reopens from the bottom edge. Use the Explorer heading for Query History and Data Sources, and the menu beside AI chat for Files and Structure.

The SQL workspace gives a fresh console more room. Results open when needed and Taube remembers explicit dock choices for each project. Run shows its scope beside the database target. The grid shows staged rows and the PostgreSQL transaction state beside Submit, Commit and Roll back.

Closing a query tab preserves the selected result in other consoles. Large result grids keep their scroll position when you jump to the bottom of a page. Tables with extra columns included in their primary-key index now use the actual key columns for paging and grid editing.

Restore previews show the total size of a directory backup, including table and large-object files. If the total changes before restore, Taube asks you to review the backup again.

Verified references in an AI answer open the matching column or table. Saved connections open on endpoint and authentication settings. Server Activity can stay open in Services while you edit SQL.

Tool and settings windows now have more consistent spacing, readable controls and aligned action bars. Import, export, filters, cell editing, backups and DDL tools keep their actions visible while content scrolls. Preferences stay the same size when switching categories, and server activity has a clearer selected-query inspector.

AI chat can revisit real tables from an earlier answer. Open Definitions for this answer to find a column, inspect its type or mention its table in your next question. Explore schema and Explain query plan prepare an editable question for the current console. Formatted explanations and syntax highlighting make proposed SQL easier to review.

AI settings can use your installed Codex, Google Antigravity or Claude Code. Review the recipient and context before sending from the SQL chat panel, or type directly into a Claude Code session. Each assistant has its own permission. Typing suggestions continue to use your downloaded model when an installed assistant handles chat.

Changing the cloud AI endpoint clears the previous provider’s credential selection. AI settings can also remove a saved session key. If another window changes the provider settings, you can review your draft and reload the latest settings before saving.

The macOS installer has a new Taube design, a crisp Retina background, aligned app and Applications icons, a custom disk icon and clear drag-to-install instructions.

Saving a SQL file keeps the previous copy intact if the write fails. Approving an installed assistant preserves its chat draft and earlier turns. Large query results share a 32 MiB display budget across statements, and the grid reports when only part of a result fits.

Grid paste uses the row order shown in the preview, including filtered and sorted results. If a new project is saved but its window cannot open, reopen it from the project switcher.

## 0.3.6

Getting Started guides new workspaces through PostgreSQL connections, DataGrip import and optional AI setup. Reopen it from Help at any time.
Support Diagnostics previews and saves a technical report without SQL, database contents, connection details, passwords, paths or logs. Reports stay local until you share them.
Native Undo and Redo follow the focused SQL editor or text field, including AI chat and connection dialogs.
AI proposals distinguish PostgreSQL syntax/reference checks from unverified query logic, and their captured context exposes the actual included columns and types.
Backup and restore explain that parallel jobs are unavailable over SSH and use a single job for tunneled connections.
Includes directory and parallel backups, selected-object restores, server activity, named query parameters and opt-in read-only MCP database tools from the latest source work.

## 0.3.5

Projects can be listed, created and edited through the bundled MCP server; passwords stay in Taube.
Production connections default to read-only.
The Database Explorer groups data sources of the same server under one entry and lists them by database. Each database keeps its own user and saved password. View Options can turn the grouping off per project.

## 0.3.4

AI chat can inspect relevant database metadata in bounded steps, searching table names, column names and descriptions before preparing a query.
Schema context includes available table/column comments, enum values and complete composite unique keys. A compact list highlights columns matching the request, and clarification replies name real columns without inventing SQL.
Connected chat drafts receive a bounded logic review against the original request and verified schema before PostgreSQL validation.
SQL repair uses the original query's precise PostgreSQL error location and preserves unrelated query structure, with bounded retries.
Qwen3-Coder 30B-A3B is available as an optional 18 GB local model, with verified downloads and an app-scoped Metal loading fix.
The assistant still prepares SQL for explicit review and execution. Local inference remains the default, and metadata inspection does not read table rows.
Acceptance results and remaining model-quality limitations are recorded in docs/VERIFICATION.md.

## 0.3.3

AI chat now discovers the selected database’s actual schema when you send, including tables you have not expanded. Disconnected sources use a temporary connection with saved credentials while existing query sessions stay unchanged.

The chat shows its schema context and preparation, generation and validation stages. For a selected database, supported SQL proposals are checked against PostgreSQL, with one repair attempt for validation failures. Failed proposals are not reused as evidence of real tables.

SQL selections are preserved when focus returns from a dialog, while pointer clicks still move the caret normally.

Schema and model limits still apply. The local 7B model remains unreliable on the tested complex rank-history comparison, including a syntactically valid query with incorrect results. Ambiguous requests may need a time period, baseline or ranking direction; the assistant does not execute SQL. Local inference remains the default, and cloud access requires explicit configuration and consent.

## 0.3.2

- Suppress automatic SQL suggestions that repeat a recognized clause opener already present immediately before the cursor, such as ORDER BY followed by another ORDER BY.
- Reject contiguous unquoted angle-bracket identifier placeholders such as <some_column> in automatic suggestions while preserving quoted SQL text and ordinary comparison operators.
- Keep the existing value and threshold guard for local and cloud inline completion. These checks can withhold useful suggestions and do not establish SQL correctness; review accepted SQL before running it.

## 0.3.1

- Suppress automatic SQL suggestions that introduce numeric or string literals unsupported by the captured SQL or comments.
- Preserve recognized comparison thresholds such as “greater than one”; reject a suggestion that changes the value or comparison operator.
- Apply the conservative check to local and cloud inline completion. It can withhold useful suggestions and does not guarantee SQL correctness; review accepted SQL before running it.

## 0.3.0

- Automatic SQL suggestions while typing, with Tab acceptance, Escape dismissal and one-step undo.
- A resizable AI chat beside the query, captured selection/schema context and streamed responses.
- Review and selectively apply SQL proposals, or open them in a separate console without executing.
- Warm local model reuse, bounded cancellation and priority for explicit chat requests.
- Optional explicitly configured cloud models using a compatible streaming API, with session-only keys or environment/1Password references.
- Guarded conversation and completion ownership across query tabs, sources and projects.

## 0.2.0

Browse referenced and referencing rows through database filters, including composite foreign keys. Inspect rows vertically and use the same typed editing, draft and transaction controls.

Keep application preferences for appearance, editor font, row density, initial page size and SQL execution. Label development, staging and production sources and use a native read-only connection policy.

Inspect visual PostgreSQL query plans, navigate operations by keyboard, compare with a baseline and explicitly confirm measured ANALYZE execution. SQL completion gains broader type-inference and ranking fixtures plus conservative semantic diagnostics.

Track exports, backups, restores and model downloads in Services Activity with captured source context, progress where available and supported cancellation.

Use local AI to explain SQL, fix a captured database error or modify selected SQL. Review individual changes before applying them to the unchanged original selection or opening a new console. Suggestions never execute automatically.

Inspect table columns, defaults, keys and indexes using fresh catalog snapshots. Compare two schema structures, select supported differences and review generated migration SQL in a console before executing anything.

Export and import portable projects with current SQL drafts, connection metadata and optional preferences. Credentials, result rows and live transactions stay separate; imported SQL is never replayed automatically.

Improve asynchronous result cleanup, read-only pinned result retention, modal command ownership and regression coverage. Add a verified static download-page bundle for the public-release workflow.

## 0.1.21

A redesigned workspace puts Database, History, Services, Files and Structure in one labeled navigation rail. Action search has a dedicated place in the titlebar, document tabs have clearer active states, and database/schema selection sits beside SQL execution controls.

Database Explorer has a visible search action and labeled Add control. Connection settings, project selection and the query assistant use clearer headings, grouped fields and distinct action areas.

Services and results have clearer session identity, grouped editing and transaction commands, and stronger active/pinned tab states. Dense table rows and existing SQL, project and credential behavior are retained.

## 0.1.20

A more unified desktop workspace with neutral light/graphite surfaces, flatter SQL and result tabs, quieter project navigation, and clearer independent tool-window toggles.

The result grid uses softer rules and simpler transaction, filter and paging controls. Data Sources, project and local-AI dialogs use fewer nested frames, clearer headings and consistent focus indicators.

SQL execution, editor selection, result ownership, row density and database/credential behavior are preserved.

## 0.1.19

Opening a toolbar menu with the mouse keeps keyboard focus on its opener, so Escape, arrow keys and Tab work reliably in the native macOS app.

## 0.1.18

SQL tab navigation keeps keyboard focus through repeated arrows, Home and End.
Compact Services empty states keep their actions reachable in short panes.
Data source search includes connection endpoints and users, displays SSH context and keeps keyboard choices visible.
Action search keeps its highlighted choice visible and offers clear keyboard hints and search recovery.
Toolbar menus support keyboard opening, navigation and dismissal.

## 0.1.17

Modernize the workspace with coordinated graphite and soft-white themes, a restrained teal accent, clearer tabs, and more legible toolbars.
Make Run and wide-layout transaction actions explicit while preserving compact grid density and keyboard workflows.
Unify connection, project, AI, completion, and data dialogs with consistent controls, clearer hierarchy, and viewport-safe layouts.
Give the AI request priority over model configuration and retain visible focus, selection, and transaction states.

## 0.1.16

Fix native macOS enum cell selection so popup confirmation does not discard the chosen value.
Retain explicit acceptance, Escape cancellation and the correct edited row across native popup focus changes.
Includes the 0.1.15 data workflow improvements and native verification follow-up.

## 0.1.15

Independent query sessions now track their own operations and cancellation.
Filter supported table results in PostgreSQL with consistent sorting, paging and counts.
Export selected, loaded or all matching rows as CSV or JSON with progress and cancellation.
Edit JSON, arrays, enums, dates and multiline values with typed controls.
Preview CSV/TSV imports and bulk paste before staging grid changes.
Load table names first and fetch catalog details as needed.
Share SQL analysis across execution, completion and navigation, with inline lexical and server diagnostics.
Add macOS CI, repeatable native smoke fixtures, synchronized versions and signed build provenance.

## 0.1.14

Open a console with its own PostgreSQL session and transaction from File > New or Editor tab options. Switching a console to another server preserves other consoles' live results. Commit, rollback, cancellation, project changes and quit respect every session's pending work.

Execution retains exact selections and caret-based statement choices, including nested VALUES expressions. Closing and reopening a console cannot revive a canceled connection-time execution request.

Restore editor selections and scroll positions after restart. Review and copy recovered unsent row changes without applying them automatically. Interrupted transactions are reported for review.

Execution checks connection health before sending SQL. Idle sessions can reconnect for the requested query; lost transactions and uncertain writes are never silently replayed. Failed replacement connections preserve the previous working session.

Large database trees render a bounded visible window and retain expansion, selection and scroll per project. Full backend catalog introspection remains unchanged.

## 0.1.13

Back up PostgreSQL databases, schemas and tables with schema/data selection and SQL, custom or tar output. Back Up Database is available in File and Database Explorer context menus.

Restore custom/tar archives with pg_restore and SQL backups with psql. Review the target and explicitly confirm before restoring; pending grid edits and transactions block restore. Archive restore supports schema/data selection and optional dropping of matching objects.

Operations reuse saved credentials and SSH/TLS settings. Backups stream to atomic destination files, and running tools can be cancelled. Compatible PostgreSQL client tools are required and automatically detected or explicitly selected.

## 0.1.12

Export PostgreSQL DDL to a SQL file from File → Export DDL… or a data source, database, schema, table or view context menu.

Choose the whole database or an exact schema/table selection, with optional ownership and grants. Exports reuse saved credentials and SSH/TLS settings through a separate connection, preserve pending query transactions, and replace the destination only after success.

Requires a compatible pg_dump executable. Taube detects common PostgreSQL client installations and accepts an explicit path. Exports contain structure only, with no table rows.

## 0.1.11

These notes preserve separate builds that used the same version on parallel branches. Both changes are included in the merged source; historical artifacts contain only their branch’s changes.

Public distribution branch:

The result grid keeps its row-number gutter and column widths stable during window resizing. A legacy minimum-width rule no longer stretches fixed columns while viewport measurements update.

The statement chooser preserves its default SQL selection when it opens beneath a stationary mouse pointer. Moving the mouse still selects the pointed statement.

Local development branch:

Connect a selected data source directly inside Build query without closing the dialog or losing your request.
Keep password, SSH approval and schema-read failures retryable, then enable Generate SQL after the connection is ready.

## 0.1.10

These notes preserve separate builds that used the same version on parallel branches. Both changes are included in the merged source; historical artifacts contain only their branch’s changes.

Public distribution branch:

Large query results scroll more smoothly in both directions. The grid renders nearby rows and columns, retains the active cell while scrolling and keeps column widths stable. Filtering, sorting, copying and exporting still use every loaded row.

Keyboard navigation and editing reach off-screen cells, and each result retains its own horizontal and vertical scroll position.

Local development branch:

Show model clarification responses directly instead of reporting PostgreSQL syntax errors for comment-only output.
Keep the original AI request available to refine, and distinguish generated SQL syntax failures from missing schema context.

## 0.1.9

The tool-window sidebars now have more space around their buttons. Database, History and Data Sources icons are centered, with matching spacing for Files and Structure on the right.

## 0.1.8

The on-device query assistant now finds relevant tables and columns automatically. It reads the connected database catalog and uses the local model to choose the schema needed for your request, including relationships for joins. Table rows are never sampled or sent to the model.

Automatic discovery is on by default. The preview lists the schema used, and manual table selection remains available as an override. PostgreSQL validation still checks connected suggestions before accepting a preview, without running the generated query.

## 0.1.7

Generated queries are checked by PostgreSQL for real table and column references before becoming accepted previews. Validation uses the captured connection and schema, without running the generated query or changing active query transactions.

Large schemas require an explicit table selection. Small schemas select their tables when they fit the model context. Cached database context requires its live connection; general SQL drafted without a connection is clearly marked as unverified. Model instructions also reject guessed identifiers.

## 0.1.6

Fix SQL selection highlighting on the current line. Select All now stays visible for single-line queries and on the final line of multi-line selections, in both themes and while the editor is unfocused.

The current-line highlight returns when the selection collapses. SQL text and execution behavior are unchanged.

## 0.1.5

The workspace now gives the SQL editor and database explorer more room by default. Toolbars adapt to narrow panes, connection names stay readable, and empty states explain the next step.

Dark and light themes have clearer text, panel boundaries, selected tabs and keyboard focus. Completion help no longer covers the SQL editor.

The local query assistant and update dialogs keep their titles and actions visible in smaller windows. Table context has separate rows, column counts and search feedback.

The 1Password chooser now includes Back navigation, vault/item breadcrumbs and search recovery. Quick connect includes a Clear URL action and clearer validation.

Go to Line, Find Action, About and unsaved SQL dialogs keep keyboard focus inside the dialog. Existing projects, SQL drafts, saved credentials and downloaded models are preserved.

## 0.1.4

Adds guided PostgreSQL connections for Supabase, Neon and Railway. Choose a service, paste its connection string, review the filled settings and connect. Generic PostgreSQL connections remain available.

Recognizes Supabase password placeholders, copied Neon psql examples and Railway DATABASE_PUBLIC_URL values. Database passwords can be entered separately or linked through the existing 1Password and environment sources.

Preserves required TLS channel binding from Neon connection strings. Explains how to replace incompatible transaction-pooler or private-network endpoints, while retaining SSH routing and SSH credential references.

Provider account login is not required. Website and update-feed hosting remain deferred.

## 0.1.3

Adds 1Password-backed database and SSH credentials, with a vault/item/field chooser and saved secret references. Passwords resolve when connecting and stay out of Taube workspace files and the webview.

Adds a 1Password SSH-agent preset and process-environment credential sources for other password managers and launchers. Existing manual macOS Keychain credentials are retained when linking a provider, and remain available when switching back.

1Password password integration requires the official 1Password CLI 2 and desktop authorization. SSH-agent integration works independently of the CLI. Setup links are available in Data Sources.

## 0.1.2

Adds an on-device query builder with a one-time Qwen coding-model download. Choose a compact 1.1 GB model or a higher-quality 4.7 GB model.

Select table context, optionally include the current SQL draft, and review generated SQL before opening it in a separate query console. The original draft is retained, and generated SQL is never run automatically.

Prompts and selected schema stay on this Mac. No separate model server, account or API key is required.

## 0.1.1

Adds signed in-app macOS updates with optional startup checks, release notes, verified downloads, and an explicit Restart and Install action.

Installation waits for all project windows to save and stops when queries, grid edits, transactions or dialogs need attention.

Users of 0.1.0 should install this DMG once to receive the updater. The update service becomes available after its feed files are hosted.
