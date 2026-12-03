# Records and relationships

## Record inspector

Open the **Record inspector** from the result toolbar or **Inspect Row** in a result cell's context menu. The grid shortcut is **Option-Command-I** on macOS. The inspector displays the active row vertically, including columns hidden in the grid. Each field shows its database type when available, full value, Copy action and an Edit action when writable. SQL NULL and database DEFAULT stay distinct from text with those names.

Editing opens the same typed value editor used by the grid, including JSON/array validation, enum choices and temporal controls. Apply Value changes the existing local row draft. It does not submit or commit. Grid and inspector edits share Undo, Submit, Commit and Rollback behavior. Canceling the value dialog preserves an earlier draft. Generated columns, deleted rows, disconnected results, failed transactions and read-only sources show their reason and cannot be edited through the inspector.

Previous/Next moves through rows on the current loaded page without executing a query. **Option-Up/Down** does the same while the inspector has focus. **Escape** closes the inspector and returns focus to the selected grid cell. Changing rows or switching result tabs retains existing drafts. The inspector's open state is kept with that result's in-memory view; it is not a separately persisted record snapshot.

## Related records

The result toolbar and cell context menu offer **Related Records**. The inspector lists **Referenced rows** and **Rows referencing this record** with the participating columns. For example, an order's `customer_id` can open its customer; a customer can open matching orders. Composite foreign keys include every participating column in their declared order.

Choosing a relationship creates a separate console/result using the captured source and database session. Initial navigation opens the target relation through the native API and applies equality filters with native parameters. Key values are not concatenated into the executed browsing request. The console also contains equivalent reviewable SQL with quoted identifiers and PostgreSQL escape-string literals so an explicit later rerun retains its relationship conditions. Sorting, filtering and paging use the target result's server capabilities. Pinning preserves the captured related SQL separately from the native browsing recipe. After restart, Load Result reapplies the saved grid filters, sorting and page size; Open Original SQL keeps the original relationship conditions. Later manual grid-filter changes remain in the browsing recipe and do not rewrite that original SQL. The existing navigation Back/Forward actions return to prior consoles without overwriting their drafts.

Navigation derives relation and column identities from PostgreSQL's verified result descriptor. Display labels and aliases are not used to guess a source table. The source result and target result currently need a supported direct single-table mapping and complete primary key. A read-only connection retains this descriptor, so its records remain browsable while row mutation stays blocked. Join/aggregate results, disconnected snapshots and tables without the required mapping remain inspectable but do not offer inferred relationships.

A composite key containing SQL NULL has no usable reference. Missing key columns, unsubmitted changes to relationship keys, new unsent rows, deleted rows and unrepresentable key values disable the affected action with a reason. Commit or roll back an open transaction before browsing related rows. Native session/result guards still apply if the connection changes while navigation is pending.

Incoming and outgoing links reflect the foreign keys in the loaded catalog. With incremental schema loading, the inspector explicitly says that the relationship list is partial. Refresh schema structure to discover additional links. BirdSQL does not infer undeclared relationships from column names or sample database rows.

## Verification

`tests/unit/relatedRecords.test.ts` covers outgoing/incoming and self-referencing relationships, composite ordering, aliased projections, NULL/default/draft rules, duplicate/missing mappings, read-only descriptors and safe repeatable SQL literals. `tests/ui/record-inspector.spec.ts` checks shared drafts, hidden fields, typed validation, cancel/focus behavior, read-only copy and mutation blocking. App/controller navigation tests additionally verify captured ownership and native parameterized filters. Use synthetic databases for mutation verification; do not use saved user databases as fixtures.
