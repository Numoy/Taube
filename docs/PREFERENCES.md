# Workspace preferences and connection context

Preferences stores appearance, editor font size, interface density, the initial result page size and default execution scope on this Mac. All project windows share the settings. Existing light/dark selection is migrated. Invalid values fall back to supported defaults; unavailable storage leaves the current window usable and reports that changes could not be saved.

Selected SQL always takes precedence over the execution preference. Without a selection, Run can open the existing scope chooser, execute the enclosing statement, or execute the whole script. Run All remains explicit. Existing and restored results keep their page size.

Completion personalization remains in its existing native store. Its enable/reset controls are available in Preferences; SQL text, literals and passwords are excluded from the learned statistics. The shortcut reference lists the existing bindings; custom shortcut rebinding is not included.

## Connection environments

Data Sources → General can label a connection Development, Staging or Production. The source picker displays and searches those labels. These labels are descriptive and do not change PostgreSQL permissions.

## Read-only connections

Read-only is a native connection policy. Changing it changes the session identity, so an existing session must reconnect before adopting the policy. The native connection response reports the policy actually in effect.

Protected connections run SQL reads in PostgreSQL read-only transactions. BirdSQL rejects direct mutations, writable transaction modes, configuration changes, writable grid submissions and database restores. Result grids retain their relation and result identity metadata for paging, sorting, filtering, pinning and related-row navigation, with an explicit read-only flag that prevents staging edits. Standalone BEGIN becomes BEGIN READ ONLY; COMMIT and ROLLBACK remain available. DataGrip read-only attributes and driver flags are imported into this policy instead of requiring a generic unsupported-setting acknowledgment.

The conservative SQL guard supports SELECT, WITH, VALUES, TABLE, SHOW and EXPLAIN, plus standalone transaction boundaries. It rejects dollar-quoted and escape-string input, SQL containing mutation keywords and scripts mixing transaction boundaries with queries. Execute supported reads separately or use an explicitly writable connection when those SQL forms are needed.

This is an application protection, not a replacement for PostgreSQL privileges. PostgreSQL read-only transactions do not prevent every possible side effect, including privileged external functions or writes to existing temporary tables inside functions. Use a database role with the required permissions for enforcement across clients. See [PostgreSQL transaction access modes](https://www.postgresql.org/docs/current/sql-set-transaction.html).

## Verification

The preference tests cover legacy migration, malformed storage, validated values and identity changes. WebKit checks exercise persistence, exact selection priority and visible environment/policy context. Isolated PostgreSQL tests cover direct writes, mutating CTEs, transaction overrides, hidden function writes, paging, and rejection of restores before reading backup files or resolving credentials.
