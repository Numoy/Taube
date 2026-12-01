# Export DDL

Use **File → Export DDL…** for the data source selected in the current console, or right-click a data source, database, schema, table or view in Database Explorer and choose **Export DDL…**. The context menu preselects the object you clicked. You can change the scope before exporting.

Choose **Entire database**, **Schema**, or **Table or view**, then click **Export…** and pick a `.sql` destination in the native save dialog. BirdSQL reports the saved path when the export finishes. Canceling the save dialog keeps your options available.

Exports contain structure only: no table rows or sequence values. PostgreSQL's `pg_dump` generates the SQL, including supported constraints, indexes, routines, triggers, policies, types, comments and dependencies within the selected scope. Ownership and grants are omitted by default for portability; turn on their checkboxes to include them. The receiving server needs any referenced roles when those options are enabled. Database creation, cluster-wide roles and tablespaces are outside this export.

A table-only export can reference a schema, type or table outside the selection. A schema-only export can have dependencies in other schemas. Use the entire database scope when you need its complete set of object dependencies. Extension binaries and compatible PostgreSQL versions must still be available on the receiving server. For table rows, archive formats and restoration, use [Back Up Database and Restore Database](POSTGRES_TOOLS.md).

## PostgreSQL client tools

Install `pg_dump` at least as new as your database server. BirdSQL checks Homebrew's libpq and versioned PostgreSQL directories, Postgres.app and the application's PATH. For Homebrew, `brew install libpq` supplies the client tools without installing a database server. If the wrong version is found, expand **PostgreSQL client tools** and enter the absolute path to the desired `pg_dump` executable. This path is used only for the current dialog.

## Connections and files

The export uses saved database credentials and SSH settings, including host-key verification, configured TLS verification, channel binding and external credential providers. Database passwords are passed only to the child process environment, never in command-line arguments. SSH forwarding preserves the original database hostname for TLS verification. The export opens its own connection; it does not reconnect the query session, execute console SQL, commit pending writes or include uncommitted schema changes.

The destination is replaced only after `pg_dump` exits successfully and the temporary file is flushed. Authentication, missing-object, version, timeout and write failures leave an existing destination untouched. Exports have a two-minute timeout and a 100 MiB limit. A selected object is matched by its exact quoted name, not a wildcard pattern.

To restore a script, choose **File → Restore Database…**, or use PostgreSQL's `psql` (for example, `psql -X --set=ON_ERROR_STOP=1 --dbname=TARGET --file=schema.sql`). Review the script and select the intended target before applying it. BirdSQL never executes the exported file automatically.

PostgreSQL references: [pg_dump options and scope limits](https://www.postgresql.org/docs/current/app-pgdump.html), [libpq connection parameters](https://www.postgresql.org/docs/current/libpq-connect.html).
