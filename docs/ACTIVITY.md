# Services activity

The Activity view in Services keeps exports, DDL exports, backups, restores and model downloads together with their captured project and data source. Entries show state, elapsed time, available byte/row progress, the destination path after completion, and bounded error details. The existing query-session tree remains available under Queries.

Run in background closes an operation's dialog while the application retains its promise and cancellation handle. Closing a grid export normally retains its original cancellation behavior; only the explicit background action transfers visibility to Services. Active operations continue to guard project switches and application shutdown. The native session still controls which SQL operations can run alongside an export or restore.

Cancellation requests stay in a canceling state until the native operation actually settles. A late successful completion is reported as completed, even if cancellation was requested. Rejected cancellation requests keep the job active and allow retrying. This matters particularly for restores: canceling near commit cannot prove that the destination stayed unchanged.

Result exports and model downloads publish numeric progress. PostgreSQL client-tool operations currently provide running state and elapsed time without a completion percentage. DDL export has no native cancellation command, so Activity does not invent a cancel control for it.

Activity is ephemeral per window, with up to 100 finished entries retained, including failures and cancellations. It does not store connection configuration, passwords, SQL text or retryable commands, and it never replays work after restart. Project and source labels are captured at start; later selection changes do not relabel an existing job. Error text applies an additional credential-pattern redaction and length limit on top of native redaction.
