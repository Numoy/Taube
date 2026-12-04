# Query parameters

When the SQL about to run contains named parameters such as `:customer_id`, BirdSQL asks for their values first. This applies to Execute, Execute All, the statement chooser, Explain and Analyze. Nothing is sent until **Run** is clicked; **Cancel** runs nothing.

Each parameter is one of:

- **Value** (default): inserted as a quoted string literal with quotes doubled, or as an `E'…'` literal when it contains a backslash. PostgreSQL converts the literal to the column type, so `42`, `2026-01-31` and UUIDs work as values. An empty value is the empty string.
- **SQL**: inserted exactly as typed, for lists (`1, 2, 3`), expressions or identifiers. This is not escaped.
- **NULL**.

A parameter used several times is asked once. **Run as written** sends the original text unchanged. Values are remembered per console tab until BirdSQL quits; they are not saved to the project.

## What counts as a parameter

A name starts with a colon followed by a letter or underscore, then letters, digits or underscores. Array constructors can contain parameters, as in `ARRAY[:first, :second]`. BirdSQL skips PostgreSQL array slices such as `a[1:n]` and `a[:n]`, casts (`::`), named argument assignments (`:=`), positional parameters (`$1`), string literals, quoted identifiers, comments and dollar-quoted bodies.

## Limits

The substituted SQL is what PostgreSQL receives and what history, result refresh and "all matching rows" export replay. Because it differs from the editor text, a server error after substitution is reported without moving the caret to the error position. Substitution is textual, not a server-side prepared statement. Detection uses its own small scanner in `sqlParameters.ts` rather than the editor's syntax tree, because it runs on the captured SQL string.

## Verification

`tests/unit/sqlParameters.test.ts` covers detection, skipped contexts and literal escaping. `tests/ui/query-parameters.spec.ts` covers prompting before execution, the three kinds, remembered values, cancel, and Run as written.
