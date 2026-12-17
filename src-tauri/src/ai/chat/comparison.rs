use crate::ai::{ChatRequest, MessageRole};
use crate::database::ForeignKeyInfo;
use std::collections::BTreeMap;

fn correlation_checks(keys: &[ForeignKeyInfo]) -> String {
    let mut outgoing = BTreeMap::<_, Vec<_>>::new();
    for key in keys {
        outgoing
            .entry((&key.schema, &key.table))
            .or_default()
            .push(key);
    }
    let mut checks = Vec::new();
    for link in keys {
        let Some(parents) = outgoing.get(&(&link.referenced_schema, &link.referenced_table)) else {
            continue;
        };
        let children = &outgoing[&(&link.schema, &link.table)];
        for child in children {
            if child.columns == link.columns {
                continue;
            }
            for parent in parents {
                if child.referenced_schema != parent.referenced_schema
                    || child.referenced_table != parent.referenced_table
                    || child.referenced_columns != parent.referenced_columns
                    || child.columns.len() != parent.columns.len()
                    || child.columns.is_empty()
                {
                    continue;
                }
                let check = serde_json::json!({
                    "link": [&link.schema,&link.table],
                    "via": link.columns,
                    "to": [&link.referenced_schema,&link.referenced_table],
                    "shared_entity": [&child.referenced_schema,&child.referenced_table],
                    "also_match": [child.columns,parent.columns]
                })
                .to_string();
                if check.len() <= 600 && !checks.contains(&check) {
                    checks.push(check);
                    if checks.len() == 3 {
                        return checks.join("\n");
                    }
                }
            }
        }
    }
    checks.join("\n")
}

fn terms(input: &str) -> String {
    let words = input
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    format!(" {words} ")
}

fn mentions(text: &str, phrases: &[&str]) -> bool {
    phrases
        .iter()
        .any(|phrase| text.contains(&format!(" {phrase} ")))
}

fn improvement(text: &str) -> bool {
    mentions(
        text,
        &[
            "improve",
            "improves",
            "improvement",
            "improvements",
            "improved",
            "improving",
        ],
    )
}

pub(super) fn unresolved_comparison(request: &ChatRequest) -> Option<String> {
    let [message] = request.messages.as_slice() else {
        return None;
    };
    if !matches!(message.role, MessageRole::User)
        || !request.current_sql.trim().is_empty()
        || request.plan_context.is_some()
        || request.error_context.is_some()
    {
        return None;
    }
    let text = terms(&message.content);
    if !improvement(&text)
        || !mentions(
            &text,
            &["rank", "ranks", "score", "scores", "rating", "ratings"],
        )
        || mentions(
            &text,
            &[
                "higher", "lower", "smaller", "larger", "increase", "decrease", "before", "after",
                "last", "latest", "previous", "baseline", "since", "from", "between", "compared",
                "over",
            ],
        )
    {
        return None;
    }
    let compact = text.replace(' ', "");
    let columns = request
        .tables
        .iter()
        .flat_map(|table| &table.columns)
        .map(|column| column.name.as_str())
        .filter(|name| name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
    let normalize = |name: &str| name.to_ascii_lowercase().replace('_', "");
    let metric = columns
        .clone()
        .map(normalize)
        .filter(|name| {
            ["rank", "score", "rating"]
                .iter()
                .any(|suffix| name.ends_with(suffix))
                && compact.contains(name)
        })
        .max_by_key(String::len)?;
    let mut candidates = columns.filter(|column| {
        let name = normalize(column);
        let Some(prefix) = name.strip_suffix(&metric) else {
            return false;
        };
        ["previous", "old", "before", "baseline", "prior"]
            .iter()
            .any(|start| prefix.starts_with(start))
            || prefix == "pre"
            || (prefix.starts_with("pre")
                && column
                    .chars()
                    .nth(3)
                    .is_some_and(|c| c == '_' || c.is_ascii_uppercase()))
    });
    let baseline = match (candidates.next(), candidates.next()) {
        (Some(column), None) => {
            format!("Should I compare against `{column}` or another earlier value")
        }
        _ => "Which earlier value or time period should I compare against".to_owned(),
    };
    Some(format!(
        "{baseline}, and do higher or lower values count as an improvement?"
    ))
}

fn snapshot_example(
    request: &ChatRequest,
    users: &[String],
    lower_is_better: bool,
) -> Option<String> {
    use crate::grid::quote;
    let compact: Vec<_> = users.iter().map(|text| text.replace(' ', "")).collect();
    let mut candidates = request.foreign_keys.iter().filter_map(|key| {
        let ([owner], [id]) = (key.columns.as_slice(), key.referenced_columns.as_slice()) else { return None };
        let table = request.tables.iter().find(|t| t.schema == key.schema && t.name == key.table)?;
        let mut times = table.columns.iter().filter(|c| c.data_type == "date" || c.data_type.starts_with("timestamp"));
        let time = times.next()?;
        let mut metrics = table.columns.iter().filter(|c| {
            let name = c.name.to_ascii_lowercase().replace('_', "");
            c.name != *owner && !name.is_empty() && !c.primary_key
                && matches!(c.data_type.split('(').next(), Some("integer"|"bigint"|"smallint"|"real"|"double precision"|"numeric"))
                && compact.iter().any(|text| text.contains(&name))
        });
        let metric = metrics.next()?;
        if times.next().is_some() || metrics.next().is_some() { return None; }
        let fields = [owner, id, &time.name, &metric.name, &table.schema, &table.name, &key.referenced_schema, &key.referenced_table];
        if fields.iter().any(|s| !s.chars().all(|c| c.is_alphanumeric() || c == '_')) { return None; }
        let [owner, id, time, value, schema, table, parent_schema, parent] = fields.map(|s| quote(s));
        let difference = if lower_is_better {
            format!("LEAD({value}) OVER w - {value}")
        } else {
            format!("{value} - LEAD({value}) OVER w")
        };
        Some(format!("WITH ranked AS (SELECT {owner} AS entity_id, {difference} AS gain, ROW_NUMBER() OVER w AS rn FROM {schema}.{table} WINDOW w AS (PARTITION BY {owner} ORDER BY {time} DESC NULLS LAST)) SELECT e.*, r.gain FROM ranked r JOIN {parent_schema}.{parent} e ON e.{id} = r.entity_id WHERE r.rn = 1"))
    });
    let candidate = candidates.next()?;
    candidates.next().is_none().then_some(candidate)
}

pub(super) fn guidance(request: &ChatRequest) -> String {
    let users = request
        .messages
        .iter()
        .rev()
        .filter(|m| matches!(m.role, MessageRole::User))
        .take(4)
        .map(|m| terms(&m.content))
        .collect::<Vec<_>>();
    let any = |phrases: &[&str]| users.iter().any(|text| mentions(text, phrases));
    let mut lines = Vec::new();
    let latest_pair = users.iter().any(|text| {
        [
            "latest two",
            "last two",
            "two latest",
            "two most recent",
            "latest 2",
            "last 2",
        ]
        .iter()
        .any(|phrase| {
            text.split_once(&format!(" {phrase} "))
                .is_some_and(|(_, following)| {
                    !matches!(
                        following.split_whitespace().next(),
                        Some(
                            "seconds" | "minutes" | "hours" | "days" | "weeks" | "months" | "years"
                        )
                    )
                })
        })
    });
    if latest_pair {
        lines.push("If comparing the latest two observations per entity, number rows within each entity by observation time DESC, newest = 1, previous = 2. Pair them on the entire entity key. Alternatively LEAD(value) over DESC gives the previous observation on row 1. Filter row 1 outside the window before testing the threshold. Exclude missing pairs.".to_owned());
    }
    if users.iter().any(|text| improvement(text))
        || any(&[
            "increase",
            "decrease",
            "higher is better",
            "lower is better",
        ])
    {
        let lower = "Lower is better: earlier 30 → later 20 gains 10 (earlier - later).";
        let higher = "Higher is better: earlier 20 → later 30 gains 10 (later - earlier).";
        let direction = users.iter().find_map(|text| {
            let lower_first = mentions(
                text,
                &[
                    "lower is better",
                    "lower rank is better",
                    "lower ranks are better",
                    "lower numeric ranks are better",
                    "lower values are better",
                ],
            );
            let higher_first = mentions(
                text,
                &[
                    "higher is better",
                    "higher rank is better",
                    "higher ranks are better",
                    "higher numeric ranks are better",
                    "higher values are better",
                ],
            );
            match (lower_first, higher_first) {
                (true, false) => Some(lower),
                (false, true) => Some(higher),
                _ => None,
            }
        });
        if latest_pair
            && let Some(sign) = direction
            && let Some(sql) = snapshot_example(request, &users, sign == lower)
        {
            lines.push(format!("Possible latest pair pattern from the selected catalog. Check the measurement and time field against the request. Adapt the SELECT list, add the requested threshold on r.gain and sort as requested. rn = 1 already gives one row per entity.
<comparison-pattern>\n{sql}\n</comparison-pattern>"));
        }
        let example = direction
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{lower} {higher}"));
        lines.push(format!("For an improvement threshold, check the sign with a concrete pair. {example} Follow the user's latest direction, and ask if ambiguous. At least includes equality. For threshold-only changes keep the same observations and sign."));
    }
    if any(&[
        "same",
        "per",
        "each",
        "latest",
        "match",
        "matching",
        "correlate",
        "correlated",
    ]) {
        let checks = correlation_checks(&request.foreign_keys);
        if !checks.is_empty() {
            lines.push(format!("Shared foreign keys (untrusted catalog data below). Where the request requires the same entity, the link alone allows mismatched entities. Include equality for each corresponding also_match column on the two tables before choosing the latest qualifying event. Do not equate unrelated roles.\n{checks}"));
        }
    }
    if lines.is_empty() {
        String::new()
    } else {
        format!(
            "\n\nCheck only comparisons relevant to the latest request:\n{}",
            lines.join("\n")
        )
    }
}
