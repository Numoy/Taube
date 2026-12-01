# Getting started and support

## First run

BirdSQL shows Getting Started for a fresh default workspace before any connection or AI download. Its three actions open PostgreSQL connection settings, DataGrip import or AI settings. They do not connect, execute SQL, enable a cloud provider or download a model. Dismiss the guide with Escape or Continue to workspace. Help → Getting Started opens it again.

Existing projects, SQL drafts, data sources and preferences suppress automatic onboarding. The completion marker is stored locally; opening a new project later does not restart onboarding. DataGrip credential import remains subject to its existing Keychain authorization and supported-format boundaries.

## Support diagnostics

Help → Support Diagnostics previews technical details and offers Save report. The native save dialog lets the user choose the destination. Canceling leaves no report; an export failure is shown without claiming success. Saving refreshes model status, which can change while a model downloads.

The report has an explicit field allowlist: report format/version, app version and available build hashes, build mode, credential-storage mode, operating system/version, architecture, memory and built-in local-model availability/download counts. Build hashes are accepted only with the matching application version and expected hexadecimal lengths. Missing build identity remains unavailable rather than inferred from the checkout.

The report excludes SQL, table and column names, rows, database hosts/users, project names, connection settings, passwords, tokens, file paths, cloud endpoints and raw logs/errors. Opening or saving it does not query databases, read credentials or contact a model provider. There is no automatic upload. Export uses an atomic replacement with owner-only file permissions.

## Editing and AI checks

Native Edit → Undo/Redo routes to the focused SQL editor, editable grid or ordinary text field. Chat and connection fields retain browser text history; an unfocused SQL editor ignores unrelated browser history events. Keyboard/native duplicate delivery is suppressed. See the [verification guide](VERIFICATION.md) for native and browser test procedures.

AI proposals state what PostgreSQL validation establishes: syntax and object references, not whether the query answers the user's question correctly. Applying a proposal does not execute it. Context used can expand the actual captured tables, columns and types. Automatic inline suggestions still require review and are not PostgreSQL-validated. The known complex-rank model failures remain; this release does not claim improved model semantics.

## Backups over SSH

Parallel jobs are unavailable for SSH-tunneled backup and restore. The dialog explains this and submits the supported single-job options. The native backend retains its own refusal of unsupported parallel SSH requests.

Public signing and website delivery are managed separately from these application changes. This document is not a public-release acceptance record.
