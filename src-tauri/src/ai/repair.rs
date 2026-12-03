use crate::database::AppError;

pub(crate) const REPAIR_GUIDANCE: &str = "Repair the diagnosed SQL error while preserving the requested result and all unrelated valid query structure. Keep CTEs, window ordering and partitions, joins, filters, thresholds, comparison direction and output columns unless the diagnostic requires changing them. Qualify ambiguous columns using an alias or relation visible in that SELECT's own FROM or JOIN scope. Outside a CTE or subquery, use its exposed columns and visible alias; its underlying tables are not in scope. Preserve literal double quotes around exact identifiers. Use the original query location below to identify the failing reference. Return one complete corrected PostgreSQL statement, not a patch, and do not execute it.";

fn bounded(value: &str, limit: usize) -> String {
    let mut chars = value.chars();
    let mut result: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        result.push('…');
    }
    result
}

fn query_location(sql: &str, position: u32) -> Option<String> {
    let offset = usize::try_from(position.checked_sub(1)?).ok()?;
    let byte = sql
        .char_indices()
        .nth(offset)
        .map(|(index, _)| index)
        .or_else(|| (sql.chars().count() == offset).then_some(sql.len()))?;
    let start = sql[..byte].rfind('\n').map_or(0, |index| index + 1);
    let end = sql[byte..]
        .find('\n')
        .map_or(sql.len(), |index| byte + index);
    let line = sql[..start].bytes().filter(|byte| *byte == b'\n').count() + 1;
    let column = sql[start..byte].chars().count() + 1;
    let excerpt_start = column.saturating_sub(121);
    let excerpt: String = sql[start..end]
        .chars()
        .skip(excerpt_start)
        .take(320)
        .collect();
    let suffix = if byte == sql.len() {
        " The position is at the end of input."
    } else {
        ""
    };
    Some(format!(
        "Query position: {position}; line {line}, column {column} (1-based Unicode characters).{suffix}\nSQL line excerpt starts at column {}. The error position is character {} in this excerpt:\n<sql-location>\n{excerpt}\n</sql-location>",
        excerpt_start + 1,
        column - excerpt_start,
    ))
}

pub(crate) fn diagnostic_context(sql: &str, error: &AppError) -> String {
    let mut parts = vec![format!("Message: {}", bounded(&error.message, 2048))];
    if let Some(code) = &error.code {
        parts.push(format!("SQLSTATE: {}", bounded(code, 32)));
    }
    if let Some(hint) = &error.hint {
        parts.push(format!("Hint: {}", bounded(hint, 1024)));
    }
    if let Some(position) = error.position {
        if let Some(location) = query_location(sql, position) {
            parts.push(location);
        } else {
            parts.push(format!(
                "Query position {position} is outside the supplied SQL; no source location is available."
            ));
        }
    }
    parts.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn error(position: Option<u32>) -> AppError {
        AppError {
            message: "column reference \"generalRank\" is ambiguous".into(),
            code: Some("42702".into()),
            detail: None,
            hint: Some("Use the visible relation alias.".into()),
            position,
        }
    }

    #[test]
    fn diagnostic_keeps_database_code_hint_and_exact_quoted_sql() {
        let sql = "SELECT recent.\"generalRank\" FROM recent";
        let context = diagnostic_context(sql, &error(Some(8)));
        assert!(context.contains("SQLSTATE: 42702"));
        assert!(context.contains("Message: column reference \"generalRank\" is ambiguous"));
        assert!(context.contains("Hint: Use the visible relation alias."));
        assert!(context.contains("line 1, column 8"));
        assert!(context.contains(&format!("<sql-location>\n{sql}\n</sql-location>")));
    }

    #[test]
    fn unicode_positions_count_scalars_instead_of_utf8_or_utf16_units() {
        let sql = "SELECT '🪶é';\nSELECT \"错\", missing;";
        let byte = sql.find("missing").unwrap();
        let position = u32::try_from(sql[..byte].chars().count() + 1).unwrap();
        let context = diagnostic_context(sql, &error(Some(position)));
        assert!(context.contains("line 2, column 13"));
        assert!(context.contains("error position is character 13"));
        assert!(context.contains("SELECT \"错\", missing;"));
        assert!(!context.contains("SELECT '🪶é'"));
    }

    #[test]
    fn combining_characters_and_crlf_retain_original_position_units() {
        let sql = "SELECT 'e\u{301}';\r\nSELECT missing;";
        let byte = sql.find("missing").unwrap();
        let position = u32::try_from(sql[..byte].chars().count() + 1).unwrap();
        let context = diagnostic_context(sql, &error(Some(position)));
        assert!(context.contains("line 2, column 8"));
        assert!(context.contains("<sql-location>\nSELECT missing;\n</sql-location>"));
    }

    #[test]
    fn accepts_eof_position_after_multibyte_text_and_trailing_newline() {
        for (sql, expected) in [
            ("SELECT 'é'", "line 1, column 11"),
            ("SELECT 1;\n", "line 2, column 1"),
            ("", "line 1, column 1"),
        ] {
            let position = u32::try_from(sql.chars().count() + 1).unwrap();
            let context = diagnostic_context(sql, &error(Some(position)));
            assert!(context.contains(expected), "{context}");
            assert!(context.contains("at the end of input"));
        }
    }

    #[test]
    fn absent_internal_or_invalid_positions_never_claim_a_source_location() {
        let context = diagnostic_context("SELECT 1", &error(None));
        assert!(!context.contains("Query position"));
        assert!(!context.contains("<sql-location>"));
        for position in [0, 10, u32::MAX] {
            let context = diagnostic_context("SELECT 1", &error(Some(position)));
            assert!(context.contains("outside the supplied SQL"));
            assert!(!context.contains("<sql-location>"));
        }
    }

    #[test]
    fn clips_long_unicode_line_around_error_without_losing_location() {
        let sql = format!(
            "SELECT '{}' missing {}",
            "🪶".repeat(1000),
            "x".repeat(1000)
        );
        let byte = sql.find("missing").unwrap();
        let position = u32::try_from(sql[..byte].chars().count() + 1).unwrap();
        let context = diagnostic_context(&sql, &error(Some(position)));
        let excerpt = context
            .split_once("<sql-location>\n")
            .unwrap()
            .1
            .split_once("\n</sql-location>")
            .unwrap()
            .0;
        assert_eq!(excerpt.chars().count(), 320);
        assert_eq!(excerpt.chars().nth(120), Some('m'));
        assert!(context.contains("error position is character 121"));
        assert!(context.contains(&format!("column {position}")));
    }

    #[test]
    fn bounds_database_text_independently_of_location() {
        let mut error = error(Some(1));
        error.message = "🪶".repeat(8000);
        error.hint = Some("é".repeat(8000));
        error.code = Some("x".repeat(8000));
        let context = diagnostic_context("SELECT 1", &error);
        assert!(context.chars().count() < 3500);
        assert_eq!(context.matches('…').count(), 3);
        assert!(context.contains("line 1, column 1"));
    }
}
