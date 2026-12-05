# BirdSQL architecture

BirdSQL uses a Rust/Tauri backend and a React/CodeMirror interface. On macOS, each project window owns its SQL documents and database sessions. For the development toolchain, see [macOS setup](NEW_MAC.md).

When a user runs a query, the renderer captures the SQL, source and session before an asynchronous connection or credential prompt can change focus. The Rust backend executes the request for that window and session. The renderer attaches returned rows and edit capabilities to the originating result. These identities also govern cancellation, paging and transaction controls. [Interface layout](INTERFACE_DESIGN.md) · [Data workflows](DATA_WORKFLOWS.md)

## Architecture map

| Area | Main files and responsibility |
| --- | --- |
| Workspace | `src/renderer/app/App.tsx` assembles the editor and panes. `useWorkbenchState.ts` groups their shared state. `useWorkbenchProject.ts`, `useDataSourceActions.ts` and `useConsoleExecution.ts` coordinate project changes, connection requests and execution. `useWorkbenchLayout.ts` owns pane sizing and visibility. `useWorkspaceShortcuts.ts` dispatches keyboard shortcuts and native menu actions. |
| Query execution | `useQueryActions.tsx` captures the target console and SQL for the execution chooser, parameters and plan dialogs. `sessionController.ts`, `consoleSessions.ts` and `databaseSessionApi.ts` own session selection, connection transitions, result lifetimes and transaction guards. |
| Editor | `Editor.tsx`, `editorViewState.ts`, `sqlAnalysis.ts`, `sqlDiagnostics.ts`, `sqlStatements.ts`, `ExecutionChooser.tsx`: CodeMirror sessions, persisted selection/scroll, exact selections, statement ranges, chooser and error positions. |
| Result views | `EditableGrid.tsx`, `ResultTabs.tsx`, `gridDrafts.ts`, `gridSelection.ts`, `gridView.ts` and `pinnedResults.ts` keep drafts and view state by result identity. `gridImport.ts` stages imported cells against the captured row order. |
| Recovery | `gridRecovery.ts`, `RecoveryDialog.tsx`, `src/shared/recovery.ts`; Rust `projects.rs`: bounded unsent-edit snapshots for review/copy, without live grid capabilities or automatic SQL execution. |
| Explorer | `DatabaseExplorer.tsx`, `explorerTree.ts`, `catalogCache.ts`; Rust `catalog.rs`: summary/detail loading, metadata revision invalidation, catalog indexing and visible-row windowing. |
| Completion | `completion.ts`, `completionScope.ts`, `completionContext.ts`, `completionJoins.ts`, `sqlTypeInference.ts`, `completionLearning.ts`: scope/type heuristics, candidates and local accepted-choice ranking. |
| SQL navigation | `sqlNavigation.ts`, `definitionNavigation.ts`, `sqlUsages.ts`; Rust `definitions.rs` and `project_sql.rs`: server DDL, local declarations and project-folder usages. `useWorkspaceNavigation.ts` coordinates navigation history, target lookup and project-file navigation. |
| Native API | `src/shared/types.ts`, renderer `api.ts`, native command registration in `src-tauri/src/lib.rs` and handlers under `src-tauri/src/ipc/`. `build.rs` and the capability manifest declare which commands each window may invoke. |
| SQL files | [sql_files.rs](../src-tauri/src/sql_files.rs) reads scripts and atomically replaces saved files. The native commands own the file choosers. Saving compares the on-disk text with the version the editor opened or last saved. If another writer changed the file, **Save As** keeps the draft in a separate file. |
| Database | The `database/` and `grid/` modules and `result_export.rs` handle connections, transactions, editable results and exports. [grid/results.rs](../src-tauri/src/grid/results.rs) streams query results and server pages within the display budget. |
| SSH | `ssh.rs`: forwarded connections, authentication and host-key verification. |
| Projects | renderer `useWorkspace.ts`; Rust `projects.rs`, `windows.rs`: atomic project storage, multiwindow ownership, merged saves and all-session transition guards. Project creation returns the saved workspace and an optional window warning so opening can be retried independently. |
| External credentials | `secret_sources.rs`, renderer `SecretInput.tsx`: typed secret references, signed 1Password CLI calls, bounded metadata/secret resolution and environment sources. |
| Credentials | `credentials.rs`, `credential_broker.rs`, `broker/BirdSQLCredentials.swift`: target-bound Keychain entries and verified helper IPC. |
| Updates | renderer `useUpdates.ts`, `UpdateDialog.tsx`; Rust `updates.rs`, `shutdown.rs`: signed packages, exact helper/signature checks and coordinated save/restart; `scripts/release/updater.mjs`: post-stapling archive/feed generation. |
| AI workspace | `AssistantPanel.tsx`, `inlineCompletion.ts`, `aiContext.ts`, `AiSettings.tsx`, `useAiWorkspace.ts`; Rust `ai.rs`, `ai/cloud.rs`, `assistant.rs`, `local_inference.rs`: automatic completion, captured contextual chat, provider consent, warm local inference and scoped cancellation. `QueryAssistant.tsx` retains the explicit Build Query workflow. |
| Installed assistants | `ai/grants.rs` stores per-provider consent. `ai/installed.rs` routes SQL chat to Claude Code, OpenAI Codex or Google Antigravity. `ai/chat/external.rs` supplies bounded schema context and validates proposed SQL. |
| DataGrip import | `datagrip.rs`, `datagrip/batch.rs`, `datagrip/credentials.rs`: XML/ZIP/project discovery, SSH references and bounded Keychain migration. |
| Project MCP | `mcp.rs`, `ProjectWindows::with_open_projects`, `main.rs --mcp`: stdio tools for creating and editing projects, routed through the running application; see [Project MCP server](MCP.md). |
| Build | `scripts/tauri.mjs`, `scripts/release/signing.mjs`, `scripts/release/credential-broker.mjs`, `scripts/toolchain.mjs`: persistent local signing, frozen helper and optional local Rust caches. |

## Session and editing invariants

- A result belongs to its originating console and stable result ID. Do not use the active tab as the owner of an asynchronous response.
- Check project generation, database session and connection identity, original tab/source/schema and original result identity before applying delayed responses.
- Grid drafts are keyed by edit token; grid view sessions are keyed by console/result identity. Switching tabs must retain independent filters, local sort/page settings, hidden columns, selection and scroll. A new row set must not inherit stale cell selections.
- Same-server console schema changes use `set_search_path`; reconnecting for a schema change previously erased sibling results. The setter rejects active transactions, uses parameters and preserves backend result handles.
- A project window has a default shared database session and explicitly identified independent sessions. A tab's optional `databaseSessionId` selects its owner; absent/null preserves legacy shared-session behavior. Ordinary new consoles inherit their originating session, while the independent-console action creates a separate owner. Cross-server execution moves the requesting console to an appropriate session without disconnecting other owners.
- Grid drafts, result leases, transaction status and cancellation belong to the captured session. Native IPC resolves that session within the requesting window. A project change, restore or quit must check all owned sessions, including inactive consoles; one idle active console does not prove the window has no pending work.
- Results from a disconnected or lost session lose their edit/page capabilities and can remain read-only snapshots. Never send stale handles to a replacement connection. Independent live sessions can keep their own handles while another console runs.
- Paging and sorting use PostgreSQL for supported direct single-table results, preserving the original relation/query context. Loaded-page text filtering remains explicitly local.
- Commit/rollback operate on real PostgreSQL transactions. Preserve original keys and relation metadata, protect pending work, and reject stale or changed result capabilities.
- Execute captures the exact SQL/source/schema before connecting or opening a credential prompt. It must not run whatever happens to be active when the prompt finishes.
- Check connection health before execution. An idle lost connection can be recreated for the captured, unsent request; an uncertain transaction blocks execution. Do not retry SQL automatically after it was sent, including writes whose outcome is unknown.
- PostgreSQL error positions count Unicode characters; CodeMirror positions count UTF-16 code units. The conversion also checks that the executed source slice is unchanged before moving the caret.
- `ProjectTab.editorView` stores UTF-16 selection ranges, their primary index and both scroll axes. Optional malformed view metadata is discarded without losing SQL; offsets and sizes are bounded. In-memory `EditorSession` state takes precedence on tab switches so undo history survives, and its retained callback reference must follow current props.
- `ProjectTab.recoveredEdits` contains unsent changes and affected original row values for review/copy only. It has no reusable database edit token and must never be automatically submitted. `transactionInterrupted` records that server-side transaction state was lost, not that an uncertain commit is known to have rolled back. Keep these private workspace files out of Git.
- Keep `local.fieldwork.postgres`, the `fieldwork` executable/crate and existing application storage names unless implementing an explicit data/credential migration.

## Verification

Run the frontend, Rust, PostgreSQL and WebKit checks using the [verification guide](VERIFICATION.md). For installed-app checks with a disposable PostgreSQL fixture, see [Native smoke checks](NATIVE_SMOKE.md).
