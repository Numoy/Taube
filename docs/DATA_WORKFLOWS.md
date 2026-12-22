# Query sessions and data workflows

Taube keeps query execution, result capabilities and transactions attached to their owning PostgreSQL session.

## Sessions and execution

An ordinary new console shares its originating console's session. File → New → Console with Independent Session creates a separate connection and transaction. Independent sessions can execute queries concurrently; one session executes one operation at a time. Grid submission, transaction transitions and project changes retain additional coordination guards.

Running SQL connects the selected source when needed. A nonempty editor selection executes that exact text. With no selection, execution uses the caret's statement and the existing statement/subquery chooser. Run All is explicit. Switching an executing console to a different server isolates it when other consoles still own its previous session. Changing schemas on the same server preserves result ownership and requires an idle transaction.

The transaction controls show the number of pending rows in this result and any additional rows staged in other results sharing the session. **Submit** sends this result’s edits to PostgreSQL and leaves the transaction open. A submitted change and a new local edit can coexist, so the toolbar shows both states. **Commit** submits pending grid changes across this session and commits the transaction. **Roll back** discards its local edits and rolls back the transaction. Independent sessions keep their own edits and transactions. Project changes and quit inspect every session for pending work.

Execution checks connection health before sending SQL. An idle connection can reconnect for the requested execution. A lost transaction or uncertain write is never automatically replayed. After connection loss, recovered unsent changes remain available for review; review and explicit re-execution are required. Result handles from an earlier connection become read-only snapshots.

### When Run is disabled

The activity strip shows the elapsed time and the tab using the current session, even with Services hidden. **Show** takes you to the busy tab. **Independent console** opens a different session and transaction so you can keep working without interrupting the first query.

- **Preparing query** or **Connecting** means the editor is checking the connection or preparing results. **Cancel** or ⌘. stops the queued SQL. The console waits for the current check to finish before accepting another query.
- **Running query** means Taube is waiting for the result. Cancel asks PostgreSQL to stop the statement. A write may still finish. If a normal cancellation has returned and the same query remains stuck for at least five seconds after the request, **Disconnect…** offers a final choice. **Keep waiting** leaves the session alone. **Disconnect session** closes the local database connection for all sharing tabs. Uncommitted changes may be lost, and the server may still finish a write. Verify its outcome before retrying.
- **Updating session** means execution finished and Taube is refreshing transaction or result details. If the check fails, use **Check transaction** to read the session state without executing the SQL again. An idle transaction does not prove that a write committed.

The SQL console rejects scripts containing client-stream `COPY FROM STDIN` or `COPY TO STDOUT` before dispatch. Use the grid import or export tools, or run the script with `psql`.

### Query history and SQL snippets

In Explorer, choose **Query History** to search past SQL (including source/database metadata and row counts), star important queries, and filter to starred items. Switch to **Snippets** to create, tag, search, and insert reusable project SQL templates (supporting `:named_parameters`). Snippets are saved with the project and preserved in portable `.taube` project exports.

`SessionController` owns the database API, connection state, transaction state, query lifecycle and serialized result-retention operations. Project operations and session database operations have separate TypeScript interfaces. Explicit session IDs are passed through native database commands.

## Database filters and loaded-row search

When you run a query or script, Taube retains up to 5,000 rows per statement within a shared 32 MiB display budget. The grid shows how many rows fit and how many PostgreSQL returned. If a server page exceeds the budget, choose a smaller page size or select fewer columns.

The result toolbar's **Database row filters** button opens column conditions for results that support server paging. Conditions support equality, inequality, comparisons, inclusive ranges, literal contains, IS NULL and IS NOT NULL. All conditions are combined with AND. Contains is case-sensitive and treats SQL-pattern characters as ordinary text. Values are parameters cast to the actual database column type; the filter UI does not accept SQL expressions.

PostgreSQL applies these conditions to the original query result before counting, sorting and paging. Paging, changing page size, counting, reloading and changing sorting retain the active conditions. Applying or clearing conditions returns to the first page. Pinned results retain their filters by column name along with their sorting and page size.

The adjacent text search remains a separate **loaded-page search**. It searches fetched rows in the client and does not change database counts, later pages or complete exports. Pending edits remain visible during this search. The active database-filter count appears above the grid.

Server filtering/paging is available for the existing supported single-table, uniquely identified results. Unsupported results explain their limitation and retain local searching/sorting. Finish pending edits and transactions before requesting a different server page or filter. Filter values are bounded to 64 KiB each; the backend accepts at most 64 conditions. PostgreSQL remains authoritative for type-specific comparison support.

## Result exports, extractors, analytics, and bulk COPY import

Use the result toolbar's **Export data** button or the grid context menu's **Export Data…** action. Choose **CSV**, **JSON**, **NDJSON**, **SQL INSERT**, **Markdown**, **Excel (.xlsx)**, or **GeoJSON** for spatial results and select a scope.

The grid clipboard menu supports eight data extractors (**CSV**, **TSV**, **JSON**, **NDJSON**, **SQL INSERT**, **SQL UPDATE**, **SQL IN (...)**, and **Markdown**). Use **Column statistics** for per-column distributions and live selection quick-stats in the footer, or switch to the **Chart** view for interactive SVG bar, line, scatter, and histogram visualizations. In the Record Inspector and Cell Dialog, JSON/JSONB cells render a collapsible searchable tree and `bytea` cells offer hex dump, UTF-8 text, and image previews.

For large table loads beyond the 5,000-row staged-edit importer, open **File → Bulk Import (COPY)…** (or right-click a table → **Bulk Import (COPY)…**) to stream CSV, TSV, or NDJSON files directly via PostgreSQL `COPY FROM STDIN` inside a single transaction, with an optional **Dry run** mode that validates all types and constraints and rolls back cleanly.

| Scope | Data exported |
| --- | --- |
| Selected rows | All columns of the selected loaded rows, including hidden columns. A cell selection selects its containing rows for this export. |
| Loaded rows | All currently loaded rows, including rows hidden by the client text search or local display pagination. |
| All matching rows | Re-executes the original supported query against current database data and streams the complete result, retaining its original SQL LIMIT, database filters and sorting. The fetched-page limit and client text search do not restrict it. |

Selected and loaded exports include local cell edits and inserted rows, omit locally deleted rows, and represent pending DEFAULT values as the literal text `DEFAULT`. They can be saved without committing a transaction. Their native input limit is 10,000 rows and 32 MiB.

All matching rows requires a live export capability from the owning session, no pending grid edits, and an idle transaction. It supports captured read queries, including eligible joins and CTEs beyond the narrower server-paging subset. Mutating statements, scripts and other unsupported results cannot be replayed through this action. Loaded-page search and local sorting on results without server paging do not affect this export. Results can change between the original execution and export. The original query's search path is retained; other settings and session state use their current values in that console.

The native exporter runs an explicit repeatable-read, read-only transaction in the owning idle query session, preserving that console's role, authorization and custom settings. It applies the captured search path locally, uses bounded cursor fetches, then rolls that transaction back before finishing the file. Other operations in that session wait until export finishes. It does not commit another transaction or restore data. It streams rather than accumulating the complete result in the webview. An individual encoded row is limited to 32 MiB; database statements have a 30-second timeout and complete exports a 30-minute timeout.

CSV has a header row, escapes commas/quotes/newlines, writes SQL NULL as an unquoted empty field and an empty string as a quoted empty field. JSON uses a `{"columns":[...],"rows":[...]}` envelope, preserving duplicate column names and SQL NULL values. PostgreSQL values are exported in their text representation rather than converted into JavaScript numbers; this preserves large integer/decimal precision. Arrays and JSON database values therefore remain PostgreSQL text values in complete JSON exports.

For **GeoJSON**, select the geometry column. Taube writes a FeatureCollection with the other columns as properties. **All matching rows** uses PostGIS to transform EWKB or EWKT with a known SRID to WGS84. **Selected rows** and **Loaded rows** stay local. For projected data, first run a query such as `SELECT id, ST_Transform(geom, 4326) AS geom FROM places`. Changing the map projection only affects the preview.

Taube requires SRID 4326 for local EWKB and EWKT. Plain WKT lacks an SRID. GeoJSON input must already use longitude and latitude without a custom CRS. Invalid coordinates, unreadable shapes and failed transformations stop the export. SQL NULL produces a null geometry. A standalone empty point has an empty coordinate array. Z values are preserved and M measures are omitted.

The dialog reports exported row/byte counts and supports cancellation. A temporary file in the destination directory is atomically moved into place only after success. Cancellation or failure preserves an existing destination. Use the save chooser's Cancel button to cancel before selecting a path.

## Typed cell editing

Double-click or F2 edits an editable cell. Standard text remains an inline editor; the context menu's **Edit in Dialog…** opens a multiline editor. JSON and array columns use a dialog with validation and formatting. Enum columns offer their actual labels. Date/time columns offer textual editing and native date/time controls. Choosing a new time retains an existing explicit time-zone suffix; input is not implicitly converted into the browser's time zone.

Value, SQL NULL and database DEFAULT remain separate intents. An empty string is a value. NULL is disabled for non-nullable columns. PostgreSQL applies DEFAULT only when changes are submitted. Generated columns remain read-only.

JSON formatting preserves duplicate keys and the exact spelling of numbers. Array editing accepts PostgreSQL literals and JSON arrays, including integers and decimals beyond JavaScript's numeric precision. Nested arrays must have consistent dimensions. Null elements, the string `NULL`, and empty strings are distinct. To keep explicit PostgreSQL subscripts such as `[0:1]={a,b}`, edit or import the literal directly.

Local validation checks recognized integer ranges, numeric/boolean/UUID forms, enum membership, array elements, and ISO date/time ranges. Other PostgreSQL/custom types and database constraints are still validated by PostgreSQL at submission. Cells are limited to 2 MB and cannot contain a zero byte. Validation failures retain the input for correction; canceling a dialog does not stage its contents.

## CSV/TSV import and bulk paste

Use **Import data** in the result toolbar or **Import CSV / TSV…** in the grid context menu. The importer reads a local file and opens a preview. Multi-cell or multi-row pastes also open this preview. A single-cell paste keeps the direct editing workflow.

Choose comma, tab or semicolon separation, whether the first row contains names, and the destination mapping for every source column. Matching header names can be mapped automatically. Generated columns cannot be destinations. Duplicate destination mappings are rejected. Skipping source columns requires an explicit checkbox confirmation. New rows use DEFAULT for unmapped destination columns; required columns without a default must be mapped.

Choose **Add new rows** or, for clipboard data, **Replace cells from selection**. Replacing cells must fit the available loaded rows and columns and cannot target a deleted row. Excess rows are never silently dropped: switch to Add new rows or select a suitable destination. The preview displays the first ten rows but validates and stages the entire accepted input.

An unquoted NULL marker defaults to `\N`; an optional unquoted DEFAULT marker can be configured. Quoted markers remain literal strings. Empty fields default to empty strings. Enable **Unquoted empty fields are SQL NULL (Taube CSV exports)** when importing Taube's CSV null/empty convention; quoted empty fields still remain empty strings.

Malformed quoting, unequal field counts, invalid mapped values and limit violations reject the import before any rows are staged. Limits are 32 MiB of input, 500,000 fields, 5,000 imported data rows and 5,000 total changed rows in one submission, including existing drafts. Use smaller files or PostgreSQL backup/restore tools for larger data transfers.

**Stage rows** only changes local drafts. Submit, Commit and Rollback retain their normal transaction semantics. The whole staging action participates in local undo/redo. No file is executed as SQL. Foreign keys, uniqueness, check constraints, privileges and concurrent changes are validated by PostgreSQL when submitted.

## Incremental metadata

Connecting or expanding a source first loads schema and relation names. Table columns and foreign keys load when tables are expanded or referenced by the active SQL. Routine/type details load for relevant schemas. Requests are coalesced, serialized per source/version, and bounded to 32 tables and 16 schemas per request; additional needed details load in later batches. Explorer loading indicators and the status bar distinguish partial/loading metadata from a complete catalog.

Responses are scoped to the source identity, project generation and catalog version. Refresh invalidates older requests. Saved catalog caches are marked stale after restart and refreshed before live details are added. Recognized DDL marks the catalog stale; refresh waits until the transaction finishes. Imported sources with unresolved connection settings require review before metadata connections.

Autocomplete can initially offer relation names while columns are still loading. Explorer search can search loaded column/routine details; it is not a server-wide search across every unloaded column. The query assistant still requests complete metadata when needed for its schema context. External schema changes are discovered by an explicit refresh or a later relevant metadata load; Taube does not subscribe to PostgreSQL DDL notifications.

The shared SQL document analysis provides statement boundaries, scope information and lexical diagnostics to editor features. It combines the PostgreSQL grammar with the loaded catalog to resolve supported SQL scopes and names.

## Verification and implementation

Relevant automated checks include `tests/unit/gridImport.test.ts`, `tests/unit/pinnedResults.test.ts`, `tests/unit/catalogCache.test.ts`, `tests/unit/sessionController.test.ts`, `tests/ui/grid-data-tools.spec.ts`, existing grid/session/catalog UI suites, and native PostgreSQL filter/export tests. See [Verification](VERIFICATION.md) for the release's actual executed gates, and [Native smoke checks](NATIVE_SMOKE.md) for the isolated native workflow.

Primary implementation files are `EditableGrid.tsx`, the `Grid*Dialog.tsx` components, `gridImport.ts`, `gridCellTypes.ts`, `catalogCache.ts`, `sessionController.ts`, `databaseSessionApi.ts`, and the Rust `grid.rs`, `result_export.rs`, `catalog.rs` and `database.rs` modules.
