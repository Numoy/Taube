use super::AppError;

fn skip_space(mut sql: &str) -> Option<&str> {
    loop {
        sql = sql.trim_start_matches(|c: char| c.is_ascii_whitespace());
        if sql.starts_with("--") {
            sql = &sql[sql.find(['\r', '\n'])?..];
        } else if let Some(body) = sql.strip_prefix("/*") {
            sql = body;
            let mut depth = 1;
            while depth > 0 {
                sql = &sql[sql.find(['/', '*'])?..];
                if let Some(body) = sql.strip_prefix("/*") {
                    depth += 1;
                    sql = body;
                } else if let Some(tail) = sql.strip_prefix("*/") {
                    depth -= 1;
                    sql = tail;
                } else {
                    sql = &sql[1..];
                }
            }
        } else {
            return Some(sql);
        }
    }
}

fn quoted_end(sql: &str, escaped: bool) -> Option<usize> {
    let bytes = sql.as_bytes();
    let quote = bytes[usize::from(escaped)];
    let mut end = usize::from(escaped) + 1;
    while let Some(&byte) = bytes.get(end) {
        end += 1;
        if escaped && byte == b'\\' {
            end += 1;
        } else if byte == quote {
            if bytes.get(end) == Some(&quote) {
                end += 1;
            } else if escaped
                && let Some(next) = skip_space(&sql[end..])
                && next.starts_with('\'')
                && sql[end..sql.len() - next.len()].contains(['\r', '\n'])
            {
                end = sql.len() - next.len() + 1;
            } else {
                return Some(end);
            }
        }
    }
    None
}

fn name_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte >= 128
}

fn next_token(rest: &str) -> Option<(&str, &str)> {
    let sql = skip_space(rest)?;
    let bytes = sql.as_bytes();
    let len = match *bytes.first()? {
        b'\'' | b'"' => quoted_end(sql, false)?,
        b'E' | b'e' if bytes.get(1) == Some(&b'\'') => quoted_end(sql, true)?,
        b'$' if !bytes.get(1).is_some_and(u8::is_ascii_digit) => {
            let tag_end = 1 + sql[1..].bytes().take_while(|&b| name_byte(b)).count();
            if bytes.get(tag_end) != Some(&b'$') {
                return None;
            }
            let delimiter = &sql[..=tag_end];
            delimiter.len() * 2 + sql[delimiter.len()..].find(delimiter)?
        }
        byte if name_byte(byte) => sql
            .bytes()
            .take_while(|&b| name_byte(b) || b == b'$')
            .count(),
        _ => 1,
    };
    Some(sql.split_at(len))
}

pub(super) fn validate(sql: &str) -> Result<(), AppError> {
    enum Phase {
        Start,
        Copy(usize),
        Endpoint,
        Other,
    }
    let mut phase = Phase::Start;
    let mut rest = sql;
    while let Some((token, tail)) = next_token(rest) {
        rest = tail;
        phase = match phase {
            _ if token == ";" => Phase::Start,
            Phase::Start if token.eq_ignore_ascii_case("COPY") => Phase::Copy(0),
            Phase::Copy(depth) if token == "(" => Phase::Copy(depth + 1),
            Phase::Copy(depth) if token == ")" => Phase::Copy(depth.saturating_sub(1)),
            Phase::Copy(0)
                if token.eq_ignore_ascii_case("FROM") || token.eq_ignore_ascii_case("TO") =>
            {
                Phase::Endpoint
            }
            Phase::Copy(depth) => Phase::Copy(depth),
            Phase::Endpoint
                if token.eq_ignore_ascii_case("STDIN") || token.eq_ignore_ascii_case("STDOUT") =>
            {
                let offset = sql.len() - rest.len() - token.len();
                return Err(AppError {
                    code: Some("UNSUPPORTED_COPY_STREAM".into()),
                    message: "The SQL console does not support COPY FROM STDIN or COPY TO STDOUT."
                        .into(),
                    detail: Some("No statements in this request were sent to PostgreSQL.".into()),
                    hint: Some(
                        "Use the grid’s import or export tools, or run the script with psql."
                            .into(),
                    ),
                    position: Some(sql[..offset].chars().count() as u32 + 1),
                });
            }
            _ => Phase::Other,
        };
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::validate;

    #[test]
    fn rejects_client_streams_at_statement_boundaries() {
        for sql in [
            "COPY t FROM STDIN",
            "COPY t TO STDOUT WITH (FORMAT CSV)",
            ";; -- test\rcoPY /* nested /* note */ */ \"s\".\"t\" (\"from\", id) FrOm-- input\nStDin;",
            "COPY (SELECT * FROM stdin WHERE id IN (SELECT 1)) TO /* output */ STDOUT",
            "COPY BINARY t TO STDIN",
            "COPY t FROM STDOUT",
            "SELECT $1; COPY t FROM STDIN;",
            "DO $f2$ BEGIN PERFORM ';'; END $f2$; COPY t FROM STDIN;",
            "SELECT $$;$$; SELECT $Тег$'$Тег$; COPY t TO STDOUT;",
            "COPY t FROM '/server/data'; COPY t FROM STDIN;",
            r#"SELECT E'x\'y;'; COPY U&"n\0061me" TO STDOUT"#,
        ] {
            let error = validate(sql).expect_err(sql);
            assert_eq!(error.code.as_deref(), Some("UNSUPPORTED_COPY_STREAM"));
        }
        let sql = "SELECT 'é🕊'; COPY t FROM STDIN;";
        assert_eq!(validate(sql).unwrap_err().position, Some(26));
    }

    #[test]
    fn leaves_server_transfers_and_quoted_copy_text_alone() {
        for sql in [
            "COPY public.t FROM '/tmp/STDIN.csv' WITH CSV",
            "COPY (SELECT * FROM stdin) TO '/server/data'",
            "COPY t TO PROGRAM 'cat > file'; COPY t FROM PROGRAM 'cat file'",
            "COPY t TO 'STDOUT'; COPY t FROM 'STDIN'",
            "SELECT copy FROM stdin; SELECT 'ok';",
            "SELECT 'it''s a test; COPY t FROM STDIN;'",
            "SELECT \"quoted\"\"; COPY t TO STDOUT;\" FROM t",
            "DO $$ BEGIN PERFORM '; COPY t TO STDOUT;'; END $$",
            "SELECT $tag$; COPY x FROM STDIN; $tag$",
            "SELECT E'hello'\n'escaped\\'; COPY t TO STDOUT; still quoted'",
            "SELECT $1, copy$tag$ FROM t; -- COPY x FROM STDIN",
            "/* outer /* nested */ ; COPY t FROM STDIN; */ SELECT 1",
            "COPY t TO '/tmp/data' /* missing end",
            "SELECT $unterminated$; COPY t FROM STDIN;",
            "SELECT 'unfinished; COPY t FROM STDIN;",
            "SELECT $",
        ] {
            assert!(validate(sql).is_ok(), "{sql}");
        }
    }
}
