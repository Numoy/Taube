use super::{GridDirection, GridSort, Snapshot};
use crate::database::AppError;

pub(crate) fn pageable_select(sql: &str) -> bool {
    editable_select(sql)
}

pub(super) fn bind_relation(sql: &str, relation: &str) -> Result<String, AppError> {
    let bytes = sql.as_bytes();
    let mut index = 0;
    let mut tokens = Vec::new();
    while index < bytes.len() {
        let start = index;
        if bytes[index].is_ascii_whitespace() {
            index += 1;
            continue;
        }
        if bytes[index..].starts_with(b"--") {
            while index < bytes.len() && bytes[index] != b'\n' {
                index += 1;
            }
            continue;
        }
        if bytes[index..].starts_with(b"/*") {
            index += 2;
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
            continue;
        }
        if matches!(bytes[index], b'\'' | b'"') {
            let delimiter = bytes[index];
            index += 1;
            while index < bytes.len() {
                if bytes[index] == delimiter {
                    index += 1;
                    if index < bytes.len() && bytes[index] == delimiter {
                        index += 1;
                    } else {
                        break;
                    }
                } else {
                    index += 1;
                }
            }
        } else if bytes[index].is_ascii_alphanumeric()
            || bytes[index] == b'_'
            || bytes[index] >= 128
        {
            index += 1;
            while index < bytes.len()
                && (bytes[index].is_ascii_alphanumeric()
                    || bytes[index] == b'_'
                    || bytes[index] == b'$'
                    || bytes[index] >= 128)
            {
                index += 1;
            }
        } else {
            index += 1;
        }
        tokens.push((start, index));
    }
    let from = tokens
        .iter()
        .position(|(start, end)| sql[*start..*end].eq_ignore_ascii_case("FROM"))
        .ok_or_else(|| AppError::message("This result does not have a pageable table."))?;
    let mut target = from + 1;
    if tokens
        .get(target)
        .is_some_and(|(start, end)| sql[*start..*end].eq_ignore_ascii_case("ONLY"))
    {
        target += 1;
    }
    let (start, mut end) = *tokens
        .get(target)
        .ok_or_else(|| AppError::message("The pageable table reference is missing."))?;
    if tokens
        .get(target + 1)
        .is_some_and(|(start, end)| &sql[*start..*end] == ".")
    {
        end = tokens
            .get(target + 2)
            .ok_or_else(|| AppError::message("The pageable table reference is invalid."))?
            .1;
    }
    let mut bound = format!("{}{}{}", &sql[..start], relation, &sql[end..]);
    if let Some((separator, _)) = tokens.iter().find(|(start, end)| &sql[*start..*end] == ";") {
        let separator = separator + relation.len() - (end - start);
        bound.remove(separator);
    }
    Ok(bound)
}

pub(super) fn initial_sort(sql: &str, snapshot: &Snapshot) -> Option<Vec<GridSort>> {
    let tokens = words(sql)?;
    let Some(order) = tokens.iter().position(|word| word == "ORDER") else {
        return Some(Vec::new());
    };
    if tokens.get(order + 1).map(String::as_str) != Some("BY") {
        return None;
    }
    let end = tokens
        .iter()
        .enumerate()
        .skip(order + 2)
        .find(|(_, word)| matches!(word.as_str(), "LIMIT" | "OFFSET" | "FETCH" | ";"))
        .map_or(tokens.len(), |(index, _)| index);
    let mut sort = Vec::new();
    for term in tokens[order + 2..end].split(|word| word == ",") {
        let mut index = 0;
        let mut label = term.get(index)?;
        let mut qualified = false;
        while term.get(index + 1).map(String::as_str) == Some(".") {
            qualified = true;
            index += 2;
            label = term.get(index)?;
        }
        index += 1;
        let column = if let Ok(ordinal) = label.parse::<usize>() {
            ordinal
                .checked_sub(1)
                .filter(|column| *column < snapshot.attributes.len())?
        } else {
            let matches = |name: &str| {
                if label.starts_with('"') {
                    quote(name) == *label
                } else {
                    label.is_ascii() && name == label.to_ascii_lowercase()
                }
            };
            let attribute = || {
                snapshot
                    .attributes
                    .iter()
                    .position(|attribute| matches(&attribute.column.name))
            };
            if qualified {
                attribute()?
            } else {
                snapshot
                    .labels
                    .iter()
                    .position(|name| matches(name))
                    .or_else(attribute)?
            }
        };
        let direction = match term.get(index).map(String::as_str) {
            Some("ASC") => {
                index += 1;
                GridDirection::Asc
            }
            Some("DESC") => {
                index += 1;
                GridDirection::Desc
            }
            _ => GridDirection::Asc,
        };
        if index != term.len() {
            return None;
        }
        if !sort.iter().any(|entry: &GridSort| entry.column == column) {
            sort.push(GridSort { column, direction });
        }
    }
    Some(sort)
}

pub(crate) fn quote(identifier: &str) -> String {
    format!("\"{}\"", identifier.replace('"', "\"\""))
}

pub(crate) fn transaction_boundary(sql: &str) -> bool {
    words(sql).is_some_and(|tokens| {
        tokens.split(|token| token == ";").any(|statement| {
            match statement.first().map(String::as_str) {
                Some("COMMIT" | "END" | "ABORT") => true,
                Some("ROLLBACK") => {
                    let mut next = 1;
                    if statement
                        .get(next)
                        .is_some_and(|token| matches!(token.as_str(), "WORK" | "TRANSACTION"))
                    {
                        next += 1;
                    }
                    statement.get(next).map(String::as_str) != Some("TO")
                }
                _ => false,
            }
        })
    })
}

pub(crate) fn editable_select(sql: &str) -> bool {
    let Some(mut tokens) = words(sql) else {
        return false;
    };
    if tokens.last().is_some_and(|token| token == ";") {
        tokens.pop();
    }
    if tokens.first().map(String::as_str) != Some("SELECT")
        || tokens.iter().any(|token| token == ";")
    {
        return false;
    }
    if tokens.iter().filter(|token| *token == "SELECT").count() != 1
        || tokens.iter().any(|token| {
            matches!(
                token.as_str(),
                "JOIN"
                    | "GROUP"
                    | "HAVING"
                    | "DISTINCT"
                    | "UNION"
                    | "EXCEPT"
                    | "INTERSECT"
                    | "WITH"
                    | "INTO"
                    | "WINDOW"
                    | "FOR"
                    | "TABLESAMPLE"
                    | "LATERAL"
            )
        })
    {
        return false;
    }
    if tokens.windows(2).any(|pair| {
        pair[1] == "("
            && identifier(&pair[0])
            && !matches!(pair[0].as_str(), "IN" | "AND" | "OR" | "NOT" | "WHERE")
    }) {
        return false;
    }
    let Some(from) = tokens.iter().position(|token| token == "FROM") else {
        return false;
    };
    let end = tokens
        .iter()
        .enumerate()
        .skip(from + 1)
        .find(|(_, token)| {
            matches!(
                token.as_str(),
                "WHERE" | "ORDER" | "LIMIT" | "OFFSET" | "FETCH"
            )
        })
        .map(|(index, _)| index)
        .unwrap_or(tokens.len());
    let target = &tokens[from + 1..end];
    if target.is_empty()
        || target
            .iter()
            .any(|token| matches!(token.as_str(), "," | "(" | ")"))
    {
        return false;
    }
    let mut index = 0;
    if target[index] == "ONLY" {
        index += 1;
    }
    if index >= target.len() || !identifier(&target[index]) {
        return false;
    }
    index += 1;
    if target.get(index).map(String::as_str) == Some(".") {
        index += 1;
        if target.get(index).is_none_or(|token| !identifier(token)) {
            return false;
        }
        index += 1;
    }
    if target.get(index).map(String::as_str) == Some("AS") {
        index += 1;
    }
    if target.get(index).is_some_and(|token| identifier(token)) {
        index += 1;
    }
    index == target.len()
}

fn identifier(token: &str) -> bool {
    token.starts_with('"')
        || token
            .chars()
            .all(|character| character.is_alphanumeric() || character == '_' || character == '$')
}

pub(crate) fn words(sql: &str) -> Option<Vec<String>> {
    let chars: Vec<char> = sql.chars().collect();
    let mut tokens = Vec::new();
    let mut index = 0;
    while index < chars.len() {
        let current = chars[index];
        if current.is_whitespace() {
            index += 1;
            continue;
        }
        if current == '-' && chars.get(index + 1) == Some(&'-') {
            index += 2;
            while index < chars.len() && chars[index] != '\n' {
                index += 1;
            }
            continue;
        }
        if current == '/' && chars.get(index + 1) == Some(&'*') {
            index += 2;
            let mut depth = 1;
            while index < chars.len() && depth > 0 {
                if chars[index] == '/' && chars.get(index + 1) == Some(&'*') {
                    depth += 1;
                    index += 2;
                } else if chars[index] == '*' && chars.get(index + 1) == Some(&'/') {
                    depth -= 1;
                    index += 2;
                } else {
                    index += 1;
                }
            }
            if depth != 0 {
                return None;
            }
            continue;
        }
        if current == '\'' || current == '"' {
            if current == '"'
                && tokens.len() >= 2
                && tokens[tokens.len() - 2] == "U"
                && tokens[tokens.len() - 1] == "&"
            {
                return None;
            }
            let escape_literal = current == '\''
                && index > 0
                && matches!(chars[index - 1], 'E' | 'e')
                && (index < 2
                    || !(chars[index - 2].is_alphanumeric()
                        || chars[index - 2] == '_'
                        || chars[index - 2] == '$'));
            let start = index;
            index += 1;
            loop {
                if index >= chars.len() {
                    return None;
                }
                if chars[index] == current {
                    index += 1;
                    if chars.get(index) == Some(&current) {
                        index += 1;
                    } else {
                        break;
                    }
                } else if chars[index] == '\\' && escape_literal {
                    return None;
                } else {
                    index += 1;
                }
            }
            tokens.push(if current == '"' {
                chars[start..index].iter().collect()
            } else {
                "'literal'".into()
            });
            continue;
        }
        if current == '$' {
            return None;
        }
        if current.is_alphanumeric() || current == '_' {
            let start = index;
            index += 1;
            while index < chars.len()
                && (chars[index].is_alphanumeric() || chars[index] == '_' || chars[index] == '$')
            {
                index += 1;
            }
            tokens.push(
                chars[start..index]
                    .iter()
                    .collect::<String>()
                    .to_uppercase(),
            );
        } else {
            tokens.push(current.to_string());
            index += 1;
        }
    }
    Some(tokens)
}

#[cfg(test)]
mod tests {
    use super::bind_relation;

    #[test]
    fn binding_a_quoted_table_preserves_the_projection_filter_and_comments() {
        let sql = r#"SELECT "FROM", "Bird;Name" /* count /* yearly */ total */
FROM ONLY "archive"."Bird""Names" AS b
WHERE b."Bird;Name" = 'Water;bird' ORDER BY 1; -- winter"#;
        let expected = r#"SELECT "FROM", "Bird;Name" /* count /* yearly */ total */
FROM ONLY "public"."current_birds" AS b
WHERE b."Bird;Name" = 'Water;bird' ORDER BY 1 -- winter"#;
        assert_eq!(
            bind_relation(sql, r#""public"."current_birds""#).unwrap(),
            expected
        );
    }
}
