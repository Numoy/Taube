use std::collections::HashSet;

#[derive(Clone, PartialEq, Eq, Hash)]
enum Kind {
    Number(String),
    String(String),
    Word(String),
    Operator(String),
}

struct Token {
    start: usize,
    end: usize,
    kind: Kind,
}

struct Tokens {
    values: Vec<Token>,
    comments: Vec<String>,
}

fn number(value: &str) -> Option<String> {
    let negative = value.starts_with('-');
    let unsigned = value.trim_start_matches(['-', '+']);
    let (mantissa, exponent) = unsigned
        .split_once(['e', 'E'])
        .map_or(Some((unsigned, 0)), |(mantissa, exponent)| {
            Some((mantissa, exponent.parse::<i64>().ok()?))
        })?;
    let decimals = mantissa.split_once('.').map_or(0, |(_, tail)| tail.len());
    let mut digits = mantissa.replace('.', "");
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    digits = digits.trim_start_matches('0').to_owned();
    if digits.is_empty() {
        return Some("0".into());
    }
    let mut scale = exponent.checked_sub(decimals as i64)?;
    while digits.ends_with('0') {
        digits.pop();
        scale = scale.checked_add(1)?;
    }
    if scale.unsigned_abs() > 10000 {
        return None;
    }
    Some(format!(
        "{}{digits}e{scale}",
        if negative { "-" } else { "" }
    ))
}

fn number_end(bytes: &[u8], mut index: usize) -> usize {
    if matches!(bytes.get(index), Some(b'-' | b'+')) {
        index += 1;
    }
    while bytes.get(index).is_some_and(u8::is_ascii_digit) {
        index += 1;
    }
    if bytes.get(index) == Some(&b'.') {
        index += 1;
        while bytes.get(index).is_some_and(u8::is_ascii_digit) {
            index += 1;
        }
    }
    if matches!(bytes.get(index), Some(b'e' | b'E')) {
        index += 1;
        if matches!(bytes.get(index), Some(b'-' | b'+')) {
            index += 1;
        }
        while bytes.get(index).is_some_and(u8::is_ascii_digit) {
            index += 1;
        }
    }
    index
}

fn quoted_end(bytes: &[u8], start: usize, escaped: bool) -> Option<usize> {
    let delimiter = bytes[start];
    let mut index = start + 1;
    while index < bytes.len() {
        if escaped && bytes[index] == b'\\' {
            index += 2;
        } else if bytes[index] == delimiter {
            index += 1;
            if bytes.get(index) == Some(&delimiter) {
                index += 1;
            } else {
                return Some(index);
            }
        } else {
            index += 1;
        }
    }
    None
}

fn word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'$') || byte >= 128
}

fn unary(tokens: &[Token]) -> bool {
    tokens.last().is_none_or(|token| match &token.kind {
        Kind::Operator(value) => !matches!(value.as_str(), ")" | "]"),
        Kind::Word(value) => matches!(
            value.as_str(),
            "select"
                | "where"
                | "when"
                | "then"
                | "else"
                | "values"
                | "limit"
                | "offset"
                | "by"
                | "returning"
                | "and"
                | "or"
                | "not"
        ),
        _ => false,
    })
}

fn scan(text: &str, prose: bool) -> Option<Tokens> {
    let bytes = text.as_bytes();
    let mut index = 0;
    let mut values = Vec::new();
    let mut comments = Vec::new();
    while index < bytes.len() {
        let start = index;
        if bytes[index].is_ascii_whitespace() {
            index += 1;
            continue;
        }
        if !prose && bytes[index..].starts_with(b"--") {
            index += 2;
            let body = index;
            while index < bytes.len() && !matches!(bytes[index], b'\r' | b'\n') {
                index += 1;
            }
            comments.push(text[body..index].into());
            continue;
        }
        if !prose && bytes[index..].starts_with(b"/*") {
            index += 2;
            let body = index;
            let mut depth = 1;
            while index < bytes.len() && depth > 0 {
                if bytes[index..].starts_with(b"/*") {
                    depth += 1;
                    index += 2;
                } else if bytes[index..].starts_with(b"*/") {
                    depth -= 1;
                    index += 2;
                } else {
                    index += 1;
                }
            }
            if depth != 0 {
                return None;
            }
            comments.push(text[body..index - 2].into());
            continue;
        }
        if prose
            && bytes[index] == b'\''
            && index > 0
            && bytes[index - 1].is_ascii_alphabetic()
            && bytes.get(index + 1).is_some_and(u8::is_ascii_alphabetic)
        {
            index += 1;
            continue;
        }
        let prefixed = matches!(
            bytes[index],
            b'e' | b'E' | b'n' | b'N' | b'b' | b'B' | b'x' | b'X'
        ) && bytes.get(index + 1) == Some(&b'\'');
        let unicode = matches!(bytes[index], b'u' | b'U')
            && bytes.get(index + 1) == Some(&b'&')
            && matches!(bytes.get(index + 2), Some(b'\'' | b'"'));
        let kind = if matches!(bytes[index], b'\'' | b'"') || prefixed || unicode {
            let quote = index + usize::from(prefixed) + 2 * usize::from(unicode);
            let escaped = prefixed && matches!(bytes[index], b'e' | b'E');
            let Some(end) = quoted_end(bytes, quote, escaped) else {
                if prose {
                    index += 1;
                    continue;
                }
                return None;
            };
            index = end;
            if bytes[quote] == b'"' {
                Kind::Word(text[start..index].into())
            } else {
                Kind::String(text[start..index].into())
            }
        } else if bytes[index] == b'$' {
            index += 1;
            if bytes.get(index).is_some_and(u8::is_ascii_digit) {
                while bytes.get(index).is_some_and(u8::is_ascii_digit) {
                    index += 1;
                }
                Kind::Word(text[start..index].into())
            } else {
                while bytes
                    .get(index)
                    .is_some_and(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
                {
                    index += 1;
                }
                if bytes.get(index) != Some(&b'$') {
                    return None;
                }
                index += 1;
                let delimiter = &text[start..index];
                index += text[index..].find(delimiter)? + delimiter.len();
                Kind::String(text[start..index].into())
            }
        } else if bytes[index].is_ascii_digit()
            || (bytes[index] == b'.' && bytes.get(index + 1).is_some_and(u8::is_ascii_digit))
            || (matches!(bytes[index], b'-' | b'+')
                && (prose || unary(&values))
                && (bytes.get(index + 1).is_some_and(u8::is_ascii_digit)
                    || (bytes.get(index + 1) == Some(&b'.')
                        && bytes.get(index + 2).is_some_and(u8::is_ascii_digit))))
        {
            index = number_end(bytes, index);
            if bytes.get(index).is_some_and(|byte| word_byte(*byte)) {
                return None;
            }
            Kind::Number(number(&text[start..index])?)
        } else if word_byte(bytes[index]) {
            index += 1;
            while bytes.get(index).is_some_and(|byte| word_byte(*byte)) {
                index += 1;
            }
            let word = text[start..index].to_ascii_lowercase();
            if !prose && word == "uescape" {
                return None;
            }
            Kind::Word(word)
        } else {
            index += 1;
            if matches!(bytes[start], b'<' | b'>' | b'!') && bytes.get(index) == Some(&b'=')
                || bytes[start] == b'<' && bytes.get(index) == Some(&b'>')
            {
                index += 1;
            }
            Kind::Operator(text[start..index].into())
        };
        values.push(Token {
            start,
            end: index,
            kind,
        });
    }
    Some(Tokens { values, comments })
}

fn number_word(value: &str) -> Option<&'static str> {
    match value {
        "zero" => Some("0"),
        "one" => Some("1"),
        "two" => Some("2"),
        "three" => Some("3"),
        "four" => Some("4"),
        "five" => Some("5"),
        "six" => Some("6"),
        "seven" => Some("7"),
        "eight" => Some("8"),
        "nine" => Some("9"),
        "ten" => Some("10"),
        "eleven" => Some("11"),
        "twelve" => Some("12"),
        "thirteen" => Some("13"),
        "fourteen" => Some("14"),
        "fifteen" => Some("15"),
        "sixteen" => Some("16"),
        "seventeen" => Some("17"),
        "eighteen" => Some("18"),
        "nineteen" => Some("19"),
        "twenty" => Some("20"),
        "thirty" => Some("30"),
        "forty" => Some("40"),
        "fifty" => Some("50"),
        "sixty" => Some("60"),
        "seventy" => Some("70"),
        "eighty" => Some("80"),
        "ninety" => Some("90"),
        _ => None,
    }
}

fn compound_word(token: Option<&Token>) -> bool {
    token.is_some_and(|token| match &token.kind {
        Kind::Word(value) => {
            number_word(value).is_some()
                || matches!(
                    value.as_str(),
                    "hundred"
                        | "thousand"
                        | "million"
                        | "billion"
                        | "point"
                        | "half"
                        | "third"
                        | "quarter"
                        | "dozen"
                        | "negative"
                        | "minus"
                        | "plus"
                        | "and"
                        | "or"
                        | "second"
                        | "fourth"
                        | "fifth"
                        | "sixth"
                        | "seventh"
                        | "eighth"
                        | "ninth"
                        | "tenth"
                        | "hundredth"
                        | "thousandth"
                        | "percent"
                        | "per"
                )
        }
        Kind::Operator(value) => value == "-",
        _ => false,
    })
}

fn prose_number(tokens: &[Token], index: usize) -> Option<String> {
    let comma = |token: Option<&Token>| {
        token.is_some_and(|token| matches!(&token.kind, Kind::Operator(value) if value == ","))
    };
    let numeric =
        |token: Option<&Token>| token.is_some_and(|token| matches!(token.kind, Kind::Number(_)));
    if comma(tokens.get(index + 1)) && numeric(tokens.get(index + 2))
        || comma(index.checked_sub(1).and_then(|index| tokens.get(index)))
            && numeric(index.checked_sub(2).and_then(|index| tokens.get(index)))
    {
        return None;
    }
    match &tokens.get(index)?.kind {
        Kind::Number(value) => Some(value.clone()),
        Kind::Word(value)
            if !compound_word(index.checked_sub(1).and_then(|index| tokens.get(index)))
                && !compound_word(tokens.get(index + 1)) =>
        {
            number(number_word(value)?)
        }
        _ => None,
    }
}

fn operator(value: &str) -> Option<&str> {
    match value {
        ">" | ">=" | "<" | "<=" | "=" => Some(value),
        "!=" | "<>" => Some("!="),
        _ => None,
    }
}

fn expectations(tokens: &[Token]) -> (HashSet<(String, String)>, bool) {
    let phrases: &[(&[&str], &str)] = &[
        (&["greater", "than", "or", "equal", "to"], ">="),
        (&["less", "than", "or", "equal", "to"], "<="),
        (&["greater", "than"], ">"),
        (&["more", "than"], ">"),
        (&["less", "than"], "<"),
        (&["fewer", "than"], "<"),
        (&["at", "least"], ">="),
        (&["at", "most"], "<="),
        (&["equal", "to"], "="),
        (&["equals"], "="),
        (&["exactly"], "="),
        (&["above"], ">"),
        (&["over"], ">"),
        (&["below"], "<"),
        (&["under"], "<"),
    ];
    let mut expected = HashSet::new();
    let mut uncertain = false;
    let mut index = 0;
    while index < tokens.len() {
        let matched = phrases.iter().find(|(phrase, _)| {
            phrase.iter().enumerate().all(|(offset, word)| {
                tokens
                    .get(index + offset)
                    .is_some_and(|token| matches!(&token.kind, Kind::Word(value) if value == word))
            })
        });
        let comparison = if let Some((phrase, op)) = matched {
            Some((index + phrase.len(), *op))
        } else if let Kind::Operator(value) = &tokens[index].kind {
            operator(value).map(|op| (index + 1, op))
        } else {
            None
        };
        if let Some((value_index, op)) = comparison {
            if let Some(value) = prose_number(tokens, value_index) {
                expected.insert((op.into(), value));
            } else {
                uncertain = true;
            }
            index = value_index;
        } else {
            index += 1;
        }
    }
    uncertain |= tokens.iter().enumerate().any(|(index, token)| {
        matches!(&token.kind, Kind::Word(value) if matches!(value.as_str(), "not" | "no" | "never" | "avoid" | "without" | "cannot") || matches!(value.as_str(), "don" | "doesn" | "didn" | "can" | "won" | "isn" | "aren" | "wasn" | "weren" | "mustn" | "shouldn") && tokens.get(index + 1).is_some_and(|next| matches!(&next.kind, Kind::Word(word) if word == "t")))
    });
    (expected, uncertain)
}

pub(crate) fn repeats_clause(value: &str, prefix: &str) -> bool {
    let (Some(before), Some(insert)) = (scan(prefix, false), scan(value, false)) else {
        return false;
    };
    let clauses: &[&[&str]] = &[
        &["order", "by"],
        &["group", "by"],
        &["partition", "by"],
        &["where"],
        &["having"],
        &["limit"],
        &["offset"],
        &["returning"],
        &["select"],
        &["from"],
    ];
    clauses.iter().any(|clause| {
        let Some(start) = before.values.len().checked_sub(clause.len()) else {
            return false;
        };
        clause.iter().enumerate().all(|(index, word)| {
            matches!(&before.values[start + index].kind, Kind::Word(value) if value == word)
                && insert
                    .values
                    .get(index)
                    .is_some_and(|token| matches!(&token.kind, Kind::Word(value) if value == word))
        })
    })
}

pub(crate) fn has_placeholder(value: &str) -> bool {
    scan(value, false).is_some_and(|tokens| {
        tokens.values.windows(3).any(|window| {
            matches!(&window[0].kind, Kind::Operator(value) if value == "<")
                && matches!(&window[1].kind, Kind::Word(value) if value.chars().all(|character| character.is_alphanumeric() || matches!(character, '_' | '$')))
                && matches!(&window[2].kind, Kind::Operator(value) if value == ">")
                && window[0].end == window[1].start
                && window[1].end == window[2].start
        })
    })
}

pub(crate) fn preserves_statement_boundary(value: &str, prefix: &str, suffix: &str) -> bool {
    let completed = format!("{prefix}{value}{suffix}");
    let Some(tokens) = scan(&completed, false) else {
        return false;
    };
    let inserted = prefix.len()..prefix.len() + value.len();
    !tokens.values.iter().enumerate().any(|(index, token)| {
        token.start >= inserted.start
            && token.end <= inserted.end
            && matches!(&token.kind, Kind::Operator(value) if value == ";")
            && index + 1 < tokens.values.len()
    })
}

pub(crate) fn grounded(value: &str, prefix: &str, suffix: &str) -> bool {
    let original = format!("{prefix}{suffix}");
    let completed = format!("{prefix}{value}{suffix}");
    let Some(context) = scan(&original, false) else {
        return false;
    };
    let Some(candidate) = scan(&completed, false) else {
        return false;
    };
    let mut known: HashSet<Kind> = context
        .values
        .iter()
        .filter_map(|token| match &token.kind {
            Kind::Number(_) | Kind::String(_) => Some(token.kind.clone()),
            _ => None,
        })
        .collect();
    let mut expected = HashSet::new();
    let mut uncertain = false;
    for comment in &context.comments {
        let Some(tokens) = scan(comment, true) else {
            uncertain = true;
            continue;
        };
        for (index, token) in tokens.values.iter().enumerate() {
            if let Kind::String(_) = token.kind {
                known.insert(token.kind.clone());
            }
            if let Some(value) = prose_number(&tokens.values, index) {
                known.insert(Kind::Number(value));
            }
        }
        let (constraints, ambiguous) = expectations(&tokens.values);
        expected.extend(constraints);
        uncertain |= ambiguous;
    }
    let inserted = prefix.len()..prefix.len() + value.len();
    let overlaps = |token: &Token| token.start < inserted.end && token.end > inserted.start;
    let constrained = uncertain || !expected.is_empty();
    for (index, token) in candidate.values.iter().enumerate() {
        if matches!(token.kind, Kind::Number(_) | Kind::String(_))
            && overlaps(token)
            && !known.contains(&token.kind)
        {
            return false;
        }
        if constrained && overlaps(token) {
            match &token.kind {
                Kind::Number(_) => {
                    if !index.checked_sub(1).and_then(|index| candidate.values.get(index)).is_some_and(|previous| matches!(&previous.kind, Kind::Operator(value) if operator(value).is_some())) {
                        return false;
                    }
                }
                Kind::Operator(value) if operator(value).is_some()
                    && !candidate.values.get(index + 1).is_some_and(|next| matches!(next.kind, Kind::Number(_))) => return false,
                _ => {}
            }
        }
        if let Kind::Number(value) = &token.kind
            && let Some(previous) = index
                .checked_sub(1)
                .and_then(|index| candidate.values.get(index))
            && let Kind::Operator(op) = &previous.kind
            && let Some(op) = operator(op)
            && (overlaps(token) || overlaps(previous))
            && (uncertain
                || !expected.is_empty() && !expected.contains(&(op.into(), value.clone())))
        {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invented_literals_are_suppressed_but_explicit_values_are_copied() {
        for value in ["> 2", "= 'active'", "= $$active$$", "= E'a\\nb'"] {
            assert!(
                !grounded(value, "SELECT note FROM entries WHERE id ", ""),
                "{value}"
            );
        }
        assert!(grounded(
            "= 'active'",
            "-- Use status 'active'\nSELECT * FROM entries WHERE status ",
            ""
        ));
        assert!(grounded(
            "> 12.50",
            "SELECT * FROM entries WHERE baseline = 12.5 AND amount ",
            ""
        ));
        assert!(grounded(
            "= E'a\\nb'",
            "SELECT E'a\\nb' FROM entries WHERE note ",
            ""
        ));
        assert!(grounded(
            "= $$active$$",
            "SELECT $$active$$ FROM entries WHERE note ",
            ""
        ));
        assert!(!grounded(
            "= 'Active'",
            "SELECT 'active' FROM entries WHERE note ",
            ""
        ));
    }

    #[test]
    fn explicit_word_thresholds_preserve_both_value_and_comparison() {
        let prefix = "-- Return rows whose numeric id is greater than one.\nSELECT note FROM public.session_review WHERE id ";
        for value in ["> 2", ">= 1", "< 1", "= 1", "<> 1"] {
            assert!(!grounded(value, prefix, " LIMIT 2;"), "{value}");
        }
        assert!(grounded("> 1", prefix, " LIMIT 2;"));
        for newline in ["\r", "\r\n"] {
            assert!(!grounded(
                "> 2",
                &prefix.replace('\n', newline),
                " LIMIT 2;"
            ));
            assert!(grounded("> 1", &prefix.replace('\n', newline), ""));
        }
        assert!(!grounded(
            "> 2",
            "-- Greater than one $unknown\nSELECT * FROM entries WHERE id ",
            " LIMIT 2;"
        ));
        assert!(grounded("> 1.0", prefix, ""));
        assert!(!grounded(">= (1)", prefix, ""));
        assert!(!grounded("> (1)", prefix, ""));
        assert!(!grounded(">=", prefix, " (1)"));
        assert!(grounded(
            ">= 10",
            "/* At least ten */ SELECT * FROM items WHERE count ",
            ""
        ));
        assert!(!grounded(
            "> 10",
            "/* At least ten */ SELECT * FROM items WHERE count ",
            ""
        ));
        for phrase in [
            "one hundred",
            "one point five",
            "half of one",
            "twenty-one",
            "negative one",
            "one tenth",
            "one hundred and one",
            "1,000",
            "1,5",
        ] {
            assert!(
                !grounded(
                    "> 1",
                    &format!("-- Greater than {phrase}\nSELECT * FROM items WHERE id "),
                    ""
                ),
                "{phrase}"
            );
        }
    }

    #[test]
    fn negated_comparisons_and_unicode_literals_keep_their_meaning() {
        for phrase in [
            "not greater than one",
            "no greater than one",
            "don't use more than one",
            "greater than one is not wanted",
        ] {
            assert!(
                !grounded(
                    "> 1",
                    &format!("-- {phrase}\nSELECT * FROM entries WHERE id "),
                    ""
                ),
                "{phrase}"
            );
        }
        assert!(!grounded(
            "<= 1",
            "-- not greater than one\nSELECT * FROM entries WHERE id ",
            ""
        ));
        assert!(!grounded(
            ">= 1",
            "-- not less than one\nSELECT * FROM entries WHERE id ",
            ""
        ));
        assert!(!grounded(
            "< 1",
            "-- not less than one\nSELECT * FROM entries WHERE id ",
            ""
        ));
        assert!(grounded(
            "= 'Grüße'",
            "/* Use 'Grüße' */ SELECT * FROM entries WHERE note ",
            ""
        ));
        assert!(grounded("größe2", "SELECT ", " FROM entries;"));
        assert!(!grounded(
            "= '\\0061'",
            "SELECT U&'\\0061' FROM entries WHERE note ",
            ""
        ));
        assert!(grounded(
            "= U&'\\0061'",
            "SELECT U&'\\0061' FROM entries WHERE note ",
            ""
        ));
        assert!(!grounded(
            "= U&'d!0061t'",
            "SELECT U&'d!0061t' UESCAPE '!' FROM entries WHERE note ",
            ""
        ));
        assert!(grounded(
            "> -1",
            "-- Greater than -1\nSELECT * FROM entries WHERE id ",
            ""
        ));
        assert!(!grounded(
            "> 1",
            "-- Greater than -1\nSELECT * FROM entries WHERE id ",
            ""
        ));
    }

    #[test]
    fn identifiers_and_parameters_do_not_become_numeric_evidence() {
        assert!(grounded("column2", "SELECT ", " FROM table2024;"));
        assert!(grounded("2", "SELECT c.column", " FROM table2024 c;"));
        assert!(grounded("\"column2\"", "SELECT ", " FROM table2024;"));
        assert!(grounded("= $2", "SELECT * FROM table2024 WHERE id ", ""));
        assert!(!grounded("> 2024", "SELECT * FROM table2024 WHERE id ", ""));
        assert!(!grounded(
            "> 1",
            "SELECT one, column1 FROM items WHERE id ",
            ""
        ));
        assert!(!grounded("0", "SELECT * FROM items WHERE id = 1", ""));
        assert!(!grounded(
            "=",
            "-- Greater than one\nSELECT * FROM items WHERE id >",
            " 1"
        ));
    }
}
