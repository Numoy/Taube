# Table designer and schema comparison

Taube builds reviewable PostgreSQL DDL from fresh catalog snapshots. Neither workflow executes the generated SQL. Opening a proposal creates a new console bound to the captured target source and schema; execution remains an explicit action in that console.

## Fresh catalogs and session isolation

Every designer load/refresh and comparison reads PostgreSQL catalogs through separate connections. Each snapshot uses a repeatable-read, read-only transaction and a catalog-only search path. It cannot commit or roll back an editor's pending transaction. The command uses existing connection credentials and SSH/TLS settings. A changed project or source identity invalidates the result before it can be used.

Snapshots include exact quoted relation/column names, formatted types, nullability, defaults, identity options, generated expressions, collations, constraints, foreign-key details and indexes. Snapshot size is bounded to 500 relations and 16 MiB, with statement/lock/overall timeouts. Capture times appear in comparison details. Catalog reads are fresh, but the database can still change after capture; refresh and review before executing a proposal.

## Table designer and ER diagrams

Open **File → Table Designer…** (or right-click a table → **Modify Table…**) to alter an existing table, or **File → Create Table…** to design a new table from scratch. The designer supports:

- Creating new tables with primary key columns, CHECK/UNIQUE constraints, composite foreign keys, partial (`WHERE`) / non-btree (`hash`, `gin`, `gist`, `brin`) indexes, and table comments.
- Editing ordinary column names, types, nullability and defaults.
- Adding and removing columns, indexes, and constraints.
- Inspecting existing indexes and constraints as SQL.

Open **File → Schema Diagram…** (or right-click a schema/table → **Schema Diagram…**) to inspect an interactive pan/zoom Entity-Relationship diagram with foreign-key edges, schema/table search, focus filtering, and SVG/Mermaid ER export.

Identity/generated columns retain their catalog properties; unsupported changes are blocked with a reason. Existing indexes and constraints are displayed rather than offered as a general-purpose visual editor. Table selection stays fixed while there are pending form changes; **Reset changes** restores the snapshot and unlocks selection.

The SQL preview includes BEGIN/COMMIT and quotes identifiers exactly. Type conversions, nullability changes, dropped columns, locks and dependencies need review. A rename onto another existing column name is rejected instead of attempting a potentially incorrect operation order. Types and expressions are bounded SQL fragments, not a complete PostgreSQL expression editor.

**Open SQL in console** opens the proposal without running it. Read-only sources allow inspection and preview, but disable this action. Press Escape or Cancel to close without executing SQL.

## Comparing two schemas

Open **File → Compare Schemas…** or the database explorer's comparison action. Choose both the **Desired structure** and **Target to change**, including explicit data source and schema names. Both catalogs are loaded fresh. Changing either selection invalidates the previous comparison and SQL preview.

The comparison classifies additions, changes and removals for supported ordinary tables, columns, indexes and constraints. It treats renamed objects as removal plus addition; it does not infer renames. Non-destructive supported changes are selected initially, while destructive changes remain unchecked. You can clear the selection or select non-destructive changes again.

**Review selected SQL** displays the complete proposal for the captured target. Dependencies between selected new tables, columns, referenced keys, indexes and foreign keys are checked. Missing selections produce errors instead of an executable partial script. Selected destructive changes require an explicit acknowledgment before opening the console. Generated scripts do not use CASCADE.

Creation ordering puts ordinary tables and columns before keys/indexes and foreign keys. Referenced primary/unique key removal or replacement is deliberately unavailable: dependency-safe ordering requires manual SQL. External dependencies can still prevent a proposal from executing; the preview does not claim to be a complete migration planner.

## Supported scope and limits

Ordinary permanent tables, standard primary/unique/check/foreign-key constraints and simple indexes are supported. The comparison can preserve composite foreign keys, their actions and deferrability. Identity sequence options are captured and reproduced for supported new columns/tables. Existing identity/generated property changes that require more complex migration are marked unsupported.

Advanced indexes with expressions, predicates, INCLUDE columns, custom ordering/operator classes/collations/storage, invalid state or NULLS NOT DISTINCT are inspectable but not automatically migrated. Partitioned/inherited/temporary/unlogged relations, views, materialized views, foreign tables and unsupported constraints are not silently reconstructed as ordinary tables.

When source and target schema names differ, raw type/expression fragments can refer back to the source. Taube conservatively permits built-in column types with constant defaults and explicit foreign-key target mapping. Custom types, collations, generated expressions, nonconstant defaults and CHECK expressions that need namespace/dependency translation are marked unsupported. Their SQL is not rewritten with string replacement. Even when schema names match, extensions, functions, sequences and other external dependencies must already exist on the target or be handled manually.

This is structural comparison, not a full database clone. Rows, standalone sequences, privileges, owners, comments, routines, triggers, policies, row-level-security settings and storage configuration are outside automatic migration. Catalog warnings identify known table features such as triggers or row-level security. Use DDL export or the PostgreSQL backup/restore tools when a complete server-generated definition or backup is needed.

## Verification

Generator tests cover exact identifier quoting, SQL fragment validation, dependency selection, destructive changes, unsupported cross-schema expressions and referenced-key removal. Checked-in SQL fixtures must exactly match the TypeScript generator output. Isolated PostgreSQL tests execute those fixtures and reread catalogs to validate types, defaults, indexes, foreign keys and target-schema mapping; catalog loading also preserves an unrelated pending editor transaction. WebKit tests cover designer review, comparison selection/dependencies, explicit destructive acknowledgment, read-only preview and captured-source invalidation. No test uses saved user data sources.

## Compare table data

Choose **File → Compare Schemas**, pick two databases or schemas, then select **Compare**. This step only reads catalogs. Switch to **Table data** and choose a table present on both sides. Use its primary key (including composite keys) or a shared column with unique, non-null values. Select **Compare rows** to fetch the data. Expand any difference to see changed values side by side. NULL, empty text and an absent row are distinct.

Each connection takes its own read-only snapshot and sees only rows available to that PostgreSQL role. The snapshots may differ in time. Shared columns are matched by name and compared using PostgreSQL text output with UTC timestamps. Formatting differences can count as changes. Columns found on one side only are listed separately. Taube rejects partial results, duplicate keys and NULL keys. Each table must fit within 5,000 visible rows and the 32 MiB display budget. You can select individual diff rows and click **Preview sync SQL** to generate reviewable `BEGIN ... COMMIT` `INSERT`/`UPDATE`/`DELETE` SQL for the target database (with explicit destructive-delete acknowledgment and read-only enforcement); opening the SQL in a console never executes it automatically.
