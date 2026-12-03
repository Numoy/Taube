use std::io::Write;
use std::path::Path;

pub(crate) fn save_settings(path: &Path, config: &impl serde::Serialize) -> Result<(), String> {
    let directory = path.parent().ok_or("AI settings storage is unavailable.")?;
    std::fs::create_dir_all(directory).map_err(|_| "AI settings storage could not be created.")?;
    if !std::fs::symlink_metadata(directory).is_ok_and(|metadata| metadata.file_type().is_dir())
        || std::fs::symlink_metadata(path).is_ok_and(|metadata| !metadata.file_type().is_file())
    {
        return Err("AI settings storage must be a regular directory and file.".into());
    }
    let mut file = tempfile::NamedTempFile::new_in(directory)
        .map_err(|_| "AI settings could not be saved.")?;
    file.write_all(&serde_json::to_vec(config).map_err(|_| "AI settings could not be encoded.")?)
        .map_err(|_| "AI settings could not be saved.")?;
    file.as_file()
        .sync_all()
        .map_err(|_| "AI settings could not be saved.")?;
    file.persist(path)
        .map_err(|_| "AI settings could not be installed.")?;
    Ok(())
}

pub(crate) fn cursor_token(prefix: &str) -> &str {
    let mut quoted = false;
    let mut start = prefix.len();
    for (index, character) in prefix.char_indices().rev() {
        if character == '"' {
            quoted = !quoted;
        } else if !quoted && !character.is_alphanumeric() && !matches!(character, '_' | '.' | '$') {
            break;
        }
        start = index;
    }
    if quoted { "" } else { &prefix[start..] }
}

fn identifier_prefix(value: &str, prefix: &str) -> bool {
    let Some(start) = value.get(..prefix.len()) else {
        return false;
    };
    let mut quoted = false;
    start.chars().zip(prefix.chars()).all(|(actual, expected)| {
        let matches = if quoted {
            actual == expected
        } else {
            actual.eq_ignore_ascii_case(&expected)
        };
        if expected == '"' {
            quoted = !quoted;
        }
        matches
    })
}

pub(crate) fn qualified_identifier_cursor(prefix: &str) -> bool {
    let token = cursor_token(prefix);
    token.contains('.')
        && token
            .chars()
            .next()
            .is_some_and(|first| first.is_alphabetic() || matches!(first, '_' | '"'))
}

fn identifier_completion(value: &str) -> bool {
    let mut quoted = false;
    for character in value.chars() {
        if character == '"' {
            quoted = !quoted;
        } else if !quoted
            && !character.is_alphanumeric()
            && !matches!(character, '_' | '$' | '.' | '*')
        {
            return false;
        }
    }
    !quoted
}

pub fn clean_inline(value: &str, prefix: &str, suffix: &str) -> Option<String> {
    let mut value = value.trim_end();
    if value.trim_start().starts_with("```") {
        let fenced = value.trim();
        let (language, content) = fenced.split_once('\n')?;
        if !matches!(
            language.to_ascii_lowercase().as_str(),
            "```sql" | "```postgresql" | "```"
        ) {
            return None;
        }
        value = content.strip_suffix("```")?.trim_end();
    }
    if prefix.len() > 4 && value.starts_with(prefix) {
        value = &value[prefix.len()..];
    }
    let token = cursor_token(prefix);
    if !token.is_empty() && identifier_prefix(value, token) {
        value = &value[token.len()..];
    } else if let Some((_, partial)) = token.rsplit_once('.')
        && !partial.is_empty()
        && identifier_prefix(value, partial)
    {
        value = &value[partial.len()..];
    }
    if !suffix.is_empty() && value.ends_with(suffix) {
        value = &value[..value.len() - suffix.len()];
    }
    for (length, _) in suffix.char_indices().rev() {
        if length >= 2
            && length <= value.len()
            && !suffix[..length].trim().is_empty()
            && value.ends_with(&suffix[..length])
        {
            value = &value[..value.len() - length];
            break;
        }
    }
    if value.trim().is_empty()
        || value.len() > 2048
        || value.lines().count() > 8
        || value.contains(['\0', '\r'])
        || value.contains("```")
        || (qualified_identifier_cursor(prefix) && !identifier_completion(value))
        || super::literals::repeats_clause(value, prefix)
        || super::literals::has_placeholder(value)
        || !super::literals::preserves_statement_boundary(value, prefix, suffix)
        || !super::literals::grounded(value, prefix, suffix)
        || matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "none" | "null" | "no suggestion" | "no completion"
        )
    {
        return None;
    }
    Some(value.into())
}

pub(crate) fn proposed_sql(text: &str) -> Option<String> {
    if text.lines().any(|line| {
        let line = line.trim_start();
        line.starts_with("<sql>") || line.starts_with("</sql>")
    }) {
        if text
            .lines()
            .any(|line| line.trim_start().starts_with("```"))
            || text.matches("<sql>").count() != 1
            || text.matches("</sql>").count() != 1
        {
            return None;
        }
        let (_, content) = text.split_once("<sql>")?;
        let (sql, _) = content.split_once("</sql>")?;
        return crate::assistant::clean_sql(sql).ok();
    }
    let mut sql = None;
    let mut inside = false;
    let mut wanted = false;
    let mut proposals = 0;
    let mut buffer = String::new();
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            if inside {
                if wanted {
                    if sql.is_some() {
                        return None;
                    }
                    sql = crate::assistant::clean_sql(&buffer).ok();
                }
                inside = false;
                wanted = false;
                buffer.clear();
            } else {
                inside = true;
                wanted = matches!(
                    line.trim().to_ascii_lowercase().as_str(),
                    "```sql" | "```postgresql"
                );
                if wanted {
                    proposals += 1;
                    if proposals > 1 {
                        return None;
                    }
                }
            }
        } else if inside && wanted {
            buffer.push_str(line);
            buffer.push('\n');
        }
    }
    if inside { None } else { sql }
}
