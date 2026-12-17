# Portable projects

Use File → Export Project or the project selector’s Export action to save a versioned `.taube` package. Import Project previews its name and contents before creating a new project in this window or a separate window. Name conflicts receive a suggested suffix; existing projects are never overwritten.

## Moving from BirdSQL

In BirdSQL, export each project with **File → Export Project**. In Taube, choose **File → Import Project**, select the `.birdsql` file and review the preview. Taube accepts version 1 packages from BirdSQL, leaves the original file alone and writes future exports as `.taube`. Review the SQL and reconnect with your credentials. Finish any pending transactions in BirdSQL before switching.

## Contents

The package contains connection metadata, current SQL drafts, source/schema bindings, shared-session relationships and editor view state. Export captures the current project before opening the dialog. Optional attached SQL files are read from that captured project; unsaved open drafts take precedence over their disk copies. A truncated or partially unreadable file scan must be resolved before including those files.

Database passwords, SSH passwords/passphrases, local TLS certificate paths, SSH private-key, known-hosts and agent-socket paths, password-manager and DataGrip credential references, MCP access flags, query history, cached catalogs, result rows, pending transactions and recovery edits are excluded. File paths are detached, and pinned result recipes are not transferred or replayed. SQL text itself may contain sensitive values: review the selected project before sharing a package. Remaining connection and SSH host settings are imported as metadata; reconfigure local certificate/key files and credentials separately on the destination Mac.

Import allocates new project, source, tab and session IDs while preserving relationships within the package. Imported SQL opens as drafts and never runs automatically. Original Keychain credentials are not attached to the new source IDs. Set up the destination connection’s credentials separately, using the existing secure connection flow.

Appearance, editor font size, row density, initial page size and execution preference may be included. Applying them on import is optional and off by default; they are application-wide preferences. The import preview does not overwrite preferences until import succeeds.

Native validation rejects unsupported format versions, malformed or oversized files and ambiguous source identities. Packages are limited to 32 MiB and 256 SQL documents. Export writes a temporary file before replacing the chosen destination; malformed exports do not replace an existing file.

This is project transfer, not cloud synchronization or a database backup. Use Back Up Database for PostgreSQL data and DDL export for structure-only scripts.
