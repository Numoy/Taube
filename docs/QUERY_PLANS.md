# PostgreSQL query plans

Use **Explain** above the SQL editor or **Run → Explain Plan** to request `EXPLAIN (FORMAT JSON)` for the selected statement, or the statement containing the cursor. The macOS shortcut is **⌘⌥Return**. Explain accepts one statement; selecting several statements, a transaction command, or an existing EXPLAIN produces an actionable error. Normal Run selection and execution preferences are unchanged.

The plan result replaces the ordinary result grid with a tree of PostgreSQL operations. Selecting an operation shows its complete JSON attributes, including conditions, costs, loops, buffer statistics and other fields returned by the server. Raw JSON remains available, together with the SQL that produced the result.

## Estimates and measurements

Ordinary Explain provides estimates and does not request ANALYZE. Planner cost is not elapsed time. The view explicitly labels plans without execution measurements and leaves unavailable metrics blank.

**Run → Analyze Query…** is separate. Its confirmation shows the captured statement and data source. Cancel performs no execution. Confirming opens an independent console/session and sends `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` once. The source and schema are captured before confirmation; a changed project or connection invalidates the request.

ANALYZE executes the statement. Writes and function side effects can commit, locks can be acquired, and the query can be expensive. The independent session does not see uncommitted changes or temporary objects in another console. No automatic rollback is promised. Read-only data sources keep their native read-only policy in the new session.

Actual rows and operation time are averages per loop. Parent timings include child work; the interface does not sum nested operation costs or timings into a misleading total. Planning and execution times are shown only when PostgreSQL returns them.

The view highlights these observations:

- Row estimates differing by at least 10×, with at least ten rows on one side.
- Disk-based sorts and hash operations with multiple batches.
- Operations with zero actual loops, which were never executed.

These are observations, not automatic tuning recommendations. Different data, cache state, parameters and server load can change the result.

## Navigation and comparison

Focus the plan tree and use Up/Down to move between visible operations, Right to expand or enter children, Left to collapse or move to a parent, and Home/End to reach the first/last visible operation. Clicking selects; double-clicking an operation with children toggles expansion.

Choose **Use as baseline**, then explain another query and open **Compare**. The explicit baseline stays available across result tabs in the current project. It resets when a project is restored and is not persisted across restarts. Comparison uses metrics present in both plans: root estimated cost/output rows and overall planning/execution time. Operation lists show structural differences without claiming a node-by-node semantic match. Clearing or saving a baseline does not execute SQL.

## Scope and verification

The parser accepts PostgreSQL FORMAT JSON results, including JSON cells returned by the Rust driver. Automatic display recognizes a single row with a `QUERY PLAN` column containing the expected structure; it does not infer arbitrary JSON columns. A result with verified table-edit metadata retains the ordinary grid, even if its data contains a stored plan. Text/XML/YAML plans and malformed structures stay outside this viewer. Input is bounded to 8 MiB of JSON text, 100 top-level plans, depth 100 and 10,000 operations.

Unit tests cover parsing, estimates versus measurements, bounded malformed input, observations and comparison. WebKit tests cover tree keyboard navigation, JSON inspection, original SQL for pinned results, isolated view state between plan tabs, editable stored-plan rows, baselines across result tabs, and Analyze confirmation/cancellation with a distinct session and exactly one execution. These checks validate BirdSQL's rendering and execution contract; PostgreSQL supplies the planner itself.

See [PostgreSQL EXPLAIN](https://www.postgresql.org/docs/current/sql-explain.html) for server options and execution semantics.
