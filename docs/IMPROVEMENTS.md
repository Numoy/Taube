# Improvement roadmap

This historical roadmap groups 20 proposed improvements into four batches. The first batch is implemented to the scope below in 0.1.14. All automated gates, signed local packaging, installation and native session/grid/SQL checks passed. The [verification guide](VERIFICATION.md) describes the checks used today. The follow-up delivery implements items 6–9 and the incremental-loading part of item 5, refactors shared SQL analysis, adds a repeatable completion benchmark and lexical/server diagnostics for item 11. Broader parser/type inference, visual plans, schema editing and the later distribution/workflow items remain separate work.

## Batch 1: sessions, execution and recovery

| # | Improvement | Current delivery and remaining scope |
| --- | --- | --- |
| 1 | Independent console sessions | Optional independent consoles own separate database sessions and transactions. Automatic execution against another server isolates the requesting console, preserving other consoles' live results. Ordinary new consoles can still share their originating session. Session ownership is explicit in native commands; project changes and shutdown must inspect every owned session. The first delivery passed automated and native session/transaction checks; 0.1.15 also makes renderer ownership explicit. |
| 2 | SQL execution consistency | Exact selections, caret-based statement choice, nested queries and explicit Run All retain the existing behavior. The chooser now includes nested `VALUES` result expressions, preserves the enclosing statement as its default and keeps completed choices when another statement is unfinished. |
| 3 | Workspace recovery | Project tabs save selections, the primary caret and both scroll axes. Live tab switching retains undo history. Unsent grid changes can be restored for review and copying as JSON, with affected original row values and their query context. They are never automatically reapplied to a database. Interrupted transactions produce a warning; server transactions and live result capabilities cannot survive an application restart. |
| 4 | Connection resilience | Execute checks the current session before sending SQL. An idle lost session can reconnect for the captured execution request; an uncertain transaction blocks that request and requires review. A failed or cancelled SQL statement is never automatically replayed. This is a pre-execution recovery path, not a claim that every sleep, network or SSH failure is transparently recoverable. |
| 5 | Faster database explorer | Metadata indexing and visible-row windowing reduce repeated client work and DOM size. Expansion, selection and scroll state are retained per project, and individual tables can be refreshed. The follow-up adds summary-first server introspection and selected table/schema details, revision-safe cache merging and an explicit full-catalog path for AI context. |

### First-batch acceptance checks

| Area | Required result | Automated coverage to include |
| --- | --- | --- |
| Session ownership | Two synthetic console sessions retain independent transactions and live result handles. Commit, rollback, cancellation and close act on the intended owner. Switching sources preserves the other console; changing project or quitting cannot silently discard another session's pending work. | `src-tauri/tests/console_sessions.rs`, `tests/ui/console-sessions.spec.ts`, existing live-result and grid-tab isolation tests. |
| Execution | The exact selected fragment is captured before any connection prompt. Empty selections follow the caret rules. Nested `VALUES`/SELECT choices retain ordering and default selection; malformed neighboring statements do not expand an explicit selection. | `tests/sqlStatements.test.ts`, `tests/sqlExecutionOptions.test.ts`, `tests/ui/execution-parity.spec.ts`, `tests/ui/execution-connection.spec.ts`. |
| Editor recovery | Restart restores reversed selections and both scroll axes. Repeated tab switches preserve live undo and current callbacks. Malformed or stale optional view metadata is bounded without discarding the SQL document. | `tests/editorViewState.test.ts`, native project storage tests, `tests/ui/editor-recovery.spec.ts`. |
| Grid recovery | Saved unsent edits and affected original values remain available for review/copy after restart. Recovery has no live edit token, does not execute SQL and does not bypass transaction checks. A server transaction is reported as interrupted rather than restored. | Native project recovery validation, `tests/ui/grid-recovery.spec.ts`, existing grid transaction tests. |
| Reconnection | Loss detected before execution sends no SQL to the old session. Recovery uses the captured console/source/query. Lost transactions stop execution; failures after dispatch are surfaced without replay. | Console-session and execution-connection tests, plus isolated PostgreSQL/SSH checks. |
| Explorer | Large fixture catalogs render a bounded visible window; keyboard navigation, context menus, filtering, expansion and retained selection continue to address the correct object. Table refresh updates only its intended metadata. | `tests/explorerTree.test.ts`, `tests/ui/explorer-performance.spec.ts`, existing explorer navigation/refinement tests. |

The final release gate also includes typecheck, ESLint, frontend tests/build, Rust formatting, strict Clippy and relevant Rust integration tests. Run WebKit separately from heavy native compilation with bounded concurrency. Native macOS verification must use synthetic databases and preserve the user's projects, pending work, Keychain entries, signing identity and frozen credential helper. Installation and commit/push are completion steps; passing isolated tests alone does not establish that they happened.

### Native session acceptance procedure

Use a disposable local PostgreSQL cluster and a temporary project. Create `session_review(id integer PRIMARY KEY, note text NOT NULL)` with `(1, 'original')` and `(2, 'second')`. Retain a separate observer connection to verify committed rows. Do not use a saved working database for this procedure.

1. Open the table in console A, edit row 1 and submit without committing. Open the same table in an independent console B; it must still show `original`.
2. Edit row 2 in B and commit. The observer must see B's edit and the original value for row 1. Returning to A must retain A's pending transaction and result.
3. Roll back A. Refresh both results; both must show the original value for row 1 and B's committed value for row 2.
4. Add row 3 and delete row 2 through the grid, then commit. Confirm the exact final rows with the observer.
5. Verify the native independent-console menu, selection/caret execution, tab switching and close/reopen. Finish all fixture transactions before quitting normally.
6. Remove only the temporary review project, restore the prior active project, stop the disposable cluster, and confirm the original profiles and SQL remain intact. Verify the canonical installed app, original signer and frozen helper; unregister/remove generated duplicate app bundles.

## Follow-up engineering scope

The eight follow-up areas are session-controller/API extraction, server filters, streaming exports, typed editors/import, incremental catalogs, shared SQL analysis/benchmark/diagnostics, CI/native smoke tooling, and consistent version/build provenance. [Data workflows](DATA_WORKFLOWS.md) records user behavior and limits. These changes do not mark all remaining roadmap items complete. Use the [verification guide](VERIFICATION.md) to reproduce the checks.

## Batch 2: working with data and completion

| # | Improvement | Acceptance target |
| --- | --- | --- |
| 6 | Server-side grid filters | Build and parameterize filters that compose with PostgreSQL sorting, paging and counts. Clearly distinguish database filtering from searching only loaded rows. |
| 7 | Typed cell editors | Add appropriate JSON, date/time, enum, array and multiline editors. Preserve the difference between NULL, an empty value and a database default; validate errors before submission where possible. |
| 8 | CSV import and bulk paste | Preview input, map columns and validate types before applying changes in a controlled transaction. Report failing rows without silently dropping data. |
| 9 | Complete result exports | Stream CSV/JSON exports for either the loaded rows or all matching rows, with explicit scope, cancellation and consistent headers/encoding. |
| 10 | Stronger autocomplete | Expand supported CTEs, nested scopes, aliases, function types and join suggestions. Use repeatable query fixtures and measured ranking examples to evaluate improvements in local suggestions. |

## Batch 3: SQL assistance and PostgreSQL tools

| # | Improvement | Acceptance target |
| --- | --- | --- |
| 11 | Inline SQL diagnostics | Show precise error ranges and useful corrections for supported SQL, preserving PostgreSQL-to-editor Unicode position mapping and avoiding stale-document highlights. |
| 12 | More reliable AI generation | Detect incomplete output, distinguish requests for database roles from application records, and validate supported statements. Keep generated SQL reviewable and require an explicit execution action. |
| 13 | Visual query plans | Render PostgreSQL plans with costs and operation details. Run `EXPLAIN ANALYZE`, which executes the statement, only through an explicit user action. |
| 14 | Schema editing and comparison | Compare supported schema objects and produce reviewable DDL before applying changes. Account for dependencies and report unsupported differences. |
| 15 | PostgreSQL tool management | Discover installed tool versions, allow explicit paths and explain compatibility with the selected server before backup or restore. Preserve existing credential, SSH and TLS handling. |

## Batch 4: workflows, fidelity and distribution

| # | Improvement | Acceptance target |
| --- | --- | --- |
| 16 | Advanced backup and restore | Add archive contents browsing and selected restore, directory archives and parallel operations where supported, and an explicit `pg_dumpall` globals workflow. Keep destination confirmation and cancellation semantics. **Implemented after 0.3.5:** contents listing with selected-entry restore, directory archives, parallel jobs (not through SSH tunnels; parallel restore is not one transaction) and a `pg_dumpall --globals-only` script without role passwords. Complete `pg_dumpall` cluster dumps remain out of scope. See [PostgreSQL tools](POSTGRES_TOOLS.md). |
| 17 | Background jobs in Services | Present long-running jobs with progress, timing, cancellation and bounded diagnostics; maintain the originating project and source context. |
| 18 | Desktop usability | Check menu discoverability, focus restoration, keyboard shortcuts and control spacing in Services, project dialogs and results. Cover both supported window sizes and themes. |
| 19 | Portable project configuration | Export/import project configuration with clear conflict handling. Keep credential transfer a separate explicit operation using the established security boundaries. |
| 20 | Public installation and updates | Produce the current notarized installer, publish a website download and signed update feed, and verify installation/update on a clean Mac. Reuse the documented public signing and frozen-helper channel. Creating or pushing a Git tag requires fresh approval. |

For each batch, update this document with the implemented scope and remaining gaps, add reproducible tests, perform an independent review, complete the relevant native checks, and record the actual release outcome. Do not mark the entire roadmap complete when only one batch has shipped.
