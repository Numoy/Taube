# SQL analysis and completion checks

BirdSQL reuses its document analysis, SQL scopes and loaded PostgreSQL catalog for completion, navigation and inline diagnostics. Candidate ranking uses local type and scope rules and persisted acceptance statistics.

## Inference and ranking

The type fixtures cover CTEs, recursive CTEs, derived unions, LATERAL correlation, scalar subqueries, window results, arrays, CASE, VALUES, coalesce, quoted aliases and nested correlated aggregates. The current update adds compatible ANY/ALL/SOME comparisons and timestamp AT TIME ZONE / AT LOCAL inference. PostgreSQL's own validation remains authoritative, especially for extension types, custom operators and overload resolution outside the modeled scope.

Completion ranks visible symbols by context and type compatibility. Accepted suggestions feed the existing local learning store and can improve ranking after an alias is renamed. Known type compatibility continues to take precedence over a learned preference. Preferences exposes enable/reset controls; stored learning uses opaque fingerprints rather than SQL text, literals, passwords or visible identifier names.

## Conservative inline diagnostics

The editor can warn about missing alias-qualified columns when the alias resolves to a real table whose column metadata is loaded. It also warns about ambiguous unqualified columns and argument counts for supported loaded routine signatures or a small built-in fallback set.

Diagnostics deliberately avoid negative claims about unloaded/stale catalogs, unresolved tables, CTE/derived outputs and ambiguous function syntax. USING/NATURAL joins and output aliases in ORDER/GROUP contexts receive conservative treatment. Named/decorated function arguments are skipped where the arity check would be uncertain. Semantic checks are bounded to 100,000 document characters, 100 statements and 100 warnings; lexical errors suppress the additional semantic pass. Warnings do not prevent SQL execution.

These checks are not a substitute for PostgreSQL's syntax/type checking. The absence of a warning does not prove a query is valid. Refresh schema metadata after changing database objects.

## Reproducible benchmark

Run:

```sh
yarn test tests/unit/sql-analysis-benchmark.test.ts --disableConsoleIntercept
```

There are 18 typed query fixtures and a separate set of 18 ranking contexts. Ranking contexts include incomplete prefixes/SQL, predicates, assignment/value positions, polymorphic/named arguments, correlated aliases, CTEs, derived aggregates, LATERAL output, overloads, quoted aliases and output ordering. Each ranking context is evaluated against the small synthetic catalog ten times with a fresh editor document: 180 requests per run.

One local run during this change reported top-1 **18/18**, top-3 **18/18**, and p95 **0.21 ms**. The assertions require top-3 18/18, at least 80% top-1, and p95 below 100 ms. The benchmark measures the small fixture catalog. Measure again against representative queries and catalog sizes when evaluating performance on a deployment. Timings vary by machine and concurrent load.

Separate tests exercise actual suggestion acceptance, ranking after alias changes, compatibility ahead of habit, and absence of raw SQL/identifier text in learned statistics. Editor WebKit tests check visible diagnostics, repair and metadata-arrival behavior while preserving selection and execution scope.
