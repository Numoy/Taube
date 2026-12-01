# On-device query assistant

For automatic inline completion and the nonmodal chat panel introduced in 0.3.0, see [AI workspace](AI_WORKSPACE.md). This document describes the existing local Build Query dialog and its discovery/validation workflow. Both surfaces share downloaded models and the warm inference runtime.

Use **Build query** in the editor toolbar, or **Run > Build Query with Local AI**. The Run menu also offers Explain SQL, Fix SQL Error and Modify SQL actions. No separate server, account or API key is required. BirdSQL runs a statically linked llama.cpp runtime, using Metal on Apple Silicon.

## First use

Choose and explicitly download a model:

| Model | Download | Recommended memory |
| --- | ---: | ---: |
| Qwen2.5-Coder 1.5B Instruct, Q4_K_M | 1.1 GB | 8 GB |
| Qwen2.5-Coder 7B Instruct, Q4_K_M | 4.7 GB | 16 GB |
| Qwen3-Coder 30B-A3B Instruct, Q4_K_M | 18.0 GB | 32 GB |

BirdSQL initially prefers an already-downloaded model. Otherwise it selects the 7B model on Macs with at least 16 GB memory, and the compact model on smaller or unknown configurations. Your explicit model selection is remembered. Memory figures are recommendations, not a guarantee of capacity alongside other applications.

Qwen2.5 downloads come from Qwen's public Hugging Face repositories; Qwen3-Coder uses the llama.cpp team's `ggml-org` conversion. Downloads use HTTPS. Each model is pinned to an immutable repository revision, exact byte length and SHA-256. A partial download is not usable; Cancel removes its temporary file. Only a verified completed file becomes available. The model is checked before its first load and when its file identity changes. Subsequent requests reuse the verified warm model. Use Remove Model to reclaim its space or recover from a changed checksum, then download again if needed.

While downloading, **Run in background** closes the assistant and keeps the owned download visible in **Services > Activity** with progress and cancellation. A completed job records that verification finished. Cancel an active generation before closing its dialog; only an explicitly backgrounded model download continues after the dialog closes. Project switches, quit and installation wait for active background activity to finish or be canceled.

Weights are stored in `~/Library/Application Support/local.fieldwork.postgres/local-models/`, outside the signed app bundle. They are not included in the DMG or updater archive, and ordinary app updates preserve them. The models use Apache 2.0; the original license is in `src-tauri/models/LICENSE-QWEN.txt` and the release notices. Runtime libraries are statically linked, with embedded Metal shader source; no additional helper executable or permission weakening is required.

On macOS, BirdSQL sets `GGML_METAL_NO_RESIDENCY=1` for its own launch to avoid a model-loading stall observed inside Metal's residency request under memory pressure. Metal acceleration remains enabled. The bundled `Info.plist` applies this before Finder, Dock or `open` launches; the Yarn development and Rust-test launchers supply the same child-process environment. This does not change system memory limits or the user's shell environment. A direct invocation of `Contents/MacOS/fieldwork` or a compiled test binary bypasses Launch Services and must supply the variable explicitly. Any value, including `0`, disables residency sets in the pinned runtime; it is a presence flag, not a Boolean preference. Model capacity and speed still depend on available memory.

## Build and review SQL

1. Select the query console's data source and schema. If it is disconnected, use **Connect data source** inside Build query. BirdSQL uses its saved database/SSH settings and the normal password or SSH verification dialogs, keeping your AI request in place. Once connected and its schema is available, **Generate SQL** becomes available. Connecting alone never generates or executes SQL. Automatic discovery reads current schema metadata when generating. An unbound console can also draft general PostgreSQL SQL while disconnected; those previews are marked as unverified.
2. Open Build query and describe the result you need. **Find relevant tables automatically** is on by default. The local model searches current table names, column names and reference links, then builds SQL using the matched tables' real columns, types, keys and relationships. No manual table selection is required. Turn automatic discovery off to choose tables yourself; manual mode uses the captured cached structure. Hover a table name to inspect its columns.
3. Optionally include the current SQL draft or editor selection. It is excluded by default. Table rows, passwords, connection configuration and query history are never part of the model request.
4. Generate SQL and review the preview. Expand **Schema used** to inspect the tables and columns supplied to generation. For a connected source, PostgreSQL checks table and column references before BirdSQL accepts the suggestion. Unknown identifiers show the actual server error and SQLSTATE; refresh the schema or adjust table context and retry. Disconnected general SQL is explicitly marked as unverified. Open in New Console creates a separate console bound to the captured data source/schema, preserving the original draft. It does not execute SQL.
5. Edit and run the query yourself through BirdSQL's normal execution controls.

## Explain, fix and modify existing SQL

Opening an assistant action captures the current console, its entire document, the exact nonempty editor selection (or the whole draft when nothing is selected), the project and data source/schema. The dialog shows whether its input is **Selected SQL** or **Current SQL draft**. These inputs do not follow later editor changes.

- **Explain** returns a plain-text explanation from the local model. It has no SQL acceptance or execution buttons, and its prose is not sent through PostgreSQL PREPARE. An offline explanation can use the captured SQL without connecting. It is a model interpretation, not a measured query plan or database validation.
- **Fix error** includes the captured console's database diagnostic. It requires a database error and a SQL draft. BirdSQL keeps SQLSTATE and error wording while omitting detail/hint fields, quoted values and recognized credential forms. The included diagnostic is visible for review; it is not a dump of connection settings or database rows.
- **Modify** accepts an instruction describing the desired change to the captured SQL.

Fix and Modify use the same schema discovery, cancellation and PostgreSQL validation as Generate. Their previews show independent line-change groups. Select or deselect each change, then inspect the combined SQL before choosing **Apply Selected Changes** or **Open in New Console**. Large comparisons fall back to one bounded change group. When only some changes are selected, that combined preview is explicitly marked **not checked against PostgreSQL**; the validation result applies to the complete generated proposal only.

Apply Selected Changes replaces only the captured range and preserves surrounding SQL and editor undo history. It refuses to apply if the document, active console, project or source/schema changed. Open in New Console remains available to preserve a proposal without overwriting a changed document. Neither action executes SQL. The current validator accepts one statement; explaining or modifying arbitrary multi-statement scripts is not claimed as equivalent to an IDE refactoring engine.

If the model needs more information, BirdSQL displays its explanation directly and keeps your request available to refine. Comment-only replies are never sent to PostgreSQL or offered as executable SQL. A request such as creating a user may need the actual user table and values. Syntax failures in actual generated SQL ask you to rephrase and regenerate; missing table/column diagnostics retain the schema-refresh guidance.

Prompts and context are processed on this Mac. This dialog has no cloud fallback. Optional cloud inference is separately configured for inline completion and the new chat panel; see AI workspace. Prompts/previews are held only in the dialog; accepting a suggestion creates a normal saved workspace draft. The existing app updater can still make its own configured update checks.

One model operation runs at a time across project windows. A cancellation belongs to its originating window/request, and a late canceled response cannot become an accepted suggestion. Closing, quitting or installing an update requires finishing or closing the assistant dialog first, and an explicitly backgrounded model download must finish or be canceled in Services. Model weights remain cached while active and are evicted after the idle timeout or model/file changes; prompt processing is chunked to allow cancellation, and generation has a three-minute limit.

Automatic discovery scans the catalog in bounded chunks, retaining every table and column name within those chunks. The model returns table IDs that are checked against the real catalog; invalid selections fail with an option to refine the request or choose manually. Catalogs exceeding 16 chunks of 8,000 bytes are rejected instead of silently truncated. Selected query context is bounded to 24 tables / 400 columns and an 8,192-token model context, with a smaller input budget reserved for output. Discovery and SQL generation share one three-minute limit. Excessive context produces an actionable error instead of silently dropping table information. Connected suggestions are checked using PREPARE on the existing control session, in a bounded read-only transaction with the captured search path. The generated statement is never executed, and the separate query session and its transaction are preserved. The check accepts one SELECT/VALUES or data manipulation statement; DDL and multiple-statement scripts are rejected. Temporary objects and uncommitted schema changes in the query session are outside the control session's catalog view. A replaced connection invalidates the request. Automatic mode performs read-only catalog introspection through the existing connected source, with a session check before and after the metadata request. There are no model tools, table-row sampling or automatic connection attempts. Parsing checks identifiers and syntax, not whether the query answers the request, returns the expected data or has permission to execute. Review remains necessary.

## Development and verification

Use the ordinary gates in [New Mac setup](NEW_MAC.md). Unit tests cover pinned downloads, request boundaries, file integrity, scoped cancellation, bounded line diffs, captured-range replacement and diagnostic redaction. WebKit fixtures cover explicit/background downloads, checksum failure, cancellation including late completion, schema/draft selection, source-bound new consoles, exact-selection partial changes, stale-document refusal, prose rendering, captured diagnostics and dialog focus/size.

The real-model probe is opt-in and uses a previously downloaded model plus an isolated synthetic PostgreSQL cluster. It does not download weights or query saved user databases. Select a model whose bytes match the pinned catalog:

```sh
BIRDSQL_TEST_LOCAL_MODEL="$HOME/Library/Application Support/local.fieldwork.postgres/local-models/qwen2.5-coder-7b-instruct-q4_k_m.gguf" BIRDSQL_TEST_LOCAL_MODEL_ID=qwen-coder-7b FIELDWORK_POSTGRES_BIN="$(brew --prefix postgresql@17)/bin" CARGO_BUILD_JOBS=2 yarn rust test --release --manifest-path src-tauri/Cargo.toml --test local_model --test local_model_profile -- --ignored --nocapture
```

Run that exact probe; do not enable every ignored test. It checks joins/aggregation, missing related rows, draft changes, correction of invented draft columns and automatic discovery among unrelated/ambiguous tables against PostgreSQL validation and fixture results. A passing fixture is a limited quality sample, not full SQL equivalence or a correctness guarantee for arbitrary schemas. Older macOS versions and Intel remain outside native validation.

The profile/training probe uses four synthetic tables with current and pre-event rank fields. It checks that the initial reply identifies the actual baseline column, then verifies latest completed-event selection, matching user identities, status, NULLs, duplicates and changed thresholds against exact rows. The history probe uses irregular dates to detect comparisons that mix different entities. See Verification for each model’s actual results.

The focused `real_local_model_explains_modifies_and_fixes_captured_sql` probe performs three real inferences with the existing model: one prose explanation, one modification and one error correction. The SQL outputs are validated and executed only against owned synthetic data inside read-only transactions. Run it by adding its exact name before `-- --ignored --nocapture` in the command above.

Model sources: [Qwen 1.5B](https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF), [Qwen 7B](https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF). [Qwen3-Coder conversion](https://huggingface.co/ggml-org/Qwen3-Coder-30B-A3B-Instruct-GGUF). Runtime: [llama-cpp-2](https://github.com/utilityai/llama-cpp-rs).
