use super::{AppError, QueryResult};

#[derive(Debug, PartialEq, Eq)]
pub(super) enum SqlMode {
    Query,
    Begin,
    Boundary,
}

pub(super) fn denied() -> AppError {
    AppError {
        code: Some("25006".into()),
        message: "This connection is read only.".into(),
        detail: Some("BirdSQL blocks SQL writes, transaction-mode changes, row edits and restores for this data source.".into()),
        hint: Some("Use a writable data source for changes. PostgreSQL role privileges remain the database-wide permission boundary.".into()),
        position: None,
    }
}

pub(super) fn validate(sql: &str) -> Result<SqlMode, AppError> {
    let tokens = crate::grid::words(sql).ok_or_else(denied)?;
    let statements: Vec<_> = tokens
        .split(|token| token == ";")
        .filter(|statement| !statement.is_empty())
        .collect();
    if statements.is_empty() {
        return Err(denied());
    }
    if statements.len() == 1 {
        let words: Vec<_> = statements[0].iter().map(String::as_str).collect();
        if matches!(
            words.as_slice(),
            ["BEGIN"]
                | ["BEGIN", "WORK"]
                | ["BEGIN", "TRANSACTION"]
                | ["BEGIN", "READ", "ONLY"]
                | ["BEGIN", "WORK", "READ", "ONLY"]
                | ["BEGIN", "TRANSACTION", "READ", "ONLY"]
                | ["START", "TRANSACTION"]
                | ["START", "TRANSACTION", "READ", "ONLY"]
        ) {
            return Ok(SqlMode::Begin);
        }
        if matches!(
            words.as_slice(),
            ["COMMIT"]
                | ["COMMIT", "WORK"]
                | ["COMMIT", "TRANSACTION"]
                | ["END"]
                | ["ROLLBACK"]
                | ["ROLLBACK", "WORK"]
                | ["ROLLBACK", "TRANSACTION"]
                | ["ABORT"]
        ) {
            return Ok(SqlMode::Boundary);
        }
    }
    for statement in statements {
        let unicode_identifier = statement
            .windows(3)
            .any(|window| window[0] == "U" && window[1] == "&" && window[2].starts_with('"'));
        if unicode_identifier
            || !matches!(
                statement.first().map(String::as_str),
                Some("SELECT" | "WITH" | "VALUES" | "TABLE" | "SHOW" | "EXPLAIN")
            )
            || statement.iter().any(|token| {
                if token.starts_with('"') {
                    token.trim_matches('"').eq_ignore_ascii_case("SET_CONFIG")
                } else {
                    matches!(
                        token.as_str(),
                        "INSERT"
                            | "UPDATE"
                            | "DELETE"
                            | "MERGE"
                            | "INTO"
                            | "CALL"
                            | "DO"
                            | "CREATE"
                            | "ALTER"
                            | "DROP"
                            | "TRUNCATE"
                            | "COPY"
                            | "LOCK"
                            | "GRANT"
                            | "REVOKE"
                            | "SET_CONFIG"
                            | "EXECUTE"
                            | "PREPARE"
                            | "RESET"
                            | "DISCARD"
                    )
                }
            })
        {
            return Err(denied());
        }
    }
    Ok(SqlMode::Query)
}

pub(super) fn result(mut result: QueryResult) -> QueryResult {
    for statement in &mut result.statements {
        if let Some(descriptor) = &mut statement.edit {
            descriptor.read_only = true;
        }
        if !statement.columns.is_empty() {
            statement.read_only_reason.get_or_insert_with(|| {
                if statement.page.is_some() {
                    "This data source is configured as read only. Sorting, filtering and paging remain available."
                } else {
                    "This data source is configured as read only."
                }.into()
            });
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_and_transaction_boundaries_are_explicit() {
        for sql in [
            "SELECT * FROM public.items",
            "WITH items AS (SELECT 1) SELECT * FROM items",
            "VALUES ('DELETE; COMMIT;')",
            "SHOW transaction_read_only",
            "EXPLAIN (ANALYZE, FORMAT JSON) SELECT 1",
            "SELECT 1; SELECT 2",
            "/* nested /* note */ note */ SELECT 1",
        ] {
            assert_eq!(validate(sql).unwrap(), SqlMode::Query, "{sql}");
        }
        assert_eq!(validate("BEGIN;").unwrap(), SqlMode::Begin);
        assert_eq!(
            validate("START TRANSACTION READ ONLY").unwrap(),
            SqlMode::Begin
        );
        assert_eq!(validate("ROLLBACK;").unwrap(), SqlMode::Boundary);
    }

    #[test]
    fn write_and_policy_escape_attempts_fail_closed() {
        for sql in [
            "DELETE FROM items",
            "WITH changed AS (DELETE FROM items RETURNING *) SELECT * FROM changed",
            "SELECT * INTO new_table FROM items",
            "SET transaction_read_only = off",
            "BEGIN READ WRITE",
            "BEGIN; SELECT 1",
            "COMMIT; SELECT 1",
            "COMMIT AND CHAIN",
            "SELECT set_config('transaction_read_only', 'off', true)",
            "SELECT pg_catalog.\"set_config\"('default_transaction_read_only', 'off', false)",
            "EXPLAIN ANALYZE UPDATE items SET id = 1",
            "SELECT $unsafe$payload$unsafe$",
            "SELECT E'\\'; COMMIT; DELETE FROM items; --'",
            "SELECT 1 /* unterminated",
        ] {
            assert!(validate(sql).is_err(), "{sql}");
        }
    }
}
