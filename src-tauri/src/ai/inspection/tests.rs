use super::*;

#[test]
fn lexical_index_highlights_actual_camel_and_snake_columns_without_inferred_meaning() {
    let catalog: Vec<TableInfo> = serde_json::from_value(json!([
        {"schema":"public","name":"profile","kind":"table","columns":[
            {"name":"generalRank","dataType":"double precision","nullable":true,"primaryKey":false},
            {"name":"createdAt","dataType":"timestamp","nullable":true,"primaryKey":false}
        ]},
        {"schema":"public","name":"activity","kind":"table","columns":[
            {"name":"pre_training_general_rank","dataType":"double precision","nullable":true,"primaryKey":false}
        ]}
    ])).unwrap();
    let result = lexical_matches(&catalog, &["please create query for GENERAL rank rank"]);
    let entries: Value = serde_json::from_str(result.split_once('\n').unwrap().1).unwrap();
    assert_eq!(entries.as_array().unwrap().len(), 2);
    assert_eq!(
        entries[0]["column"],
        "\"public\".\"profile\".\"generalRank\""
    );
    assert_eq!(
        entries[1]["column"],
        "\"public\".\"activity\".\"pre_training_general_rank\""
    );
    assert_eq!(entries[1]["type"], "double precision");
    assert!(!result.contains("createdAt"));
    assert!(result.starts_with("Lexical matches to user wording"));
    let normalized = lexical_matches(&catalog, &["preTrainingGeneralRank"]);
    assert!(normalized.contains("pre_training_general_rank"));
}

#[test]
fn lexical_index_prioritizes_the_newest_request_and_bounds_deduplicated_metadata() {
    let columns: Vec<_> = (0..20).map(|id| json!({"name":format!("old_value_{id}"),"dataType":"integer","nullable":true,"primaryKey":false}))
        .chain(std::iter::once(json!({"name":"newValue","dataType":"integer","nullable":true,"primaryKey":false})))
        .collect();
    let table: TableInfo = serde_json::from_value(
        json!({"schema":"public","name":"sample","kind":"table","columns":columns}),
    )
    .unwrap();
    let result = lexical_matches(&[table.clone(), table], &["old value", "new new new"]);
    let entries: Value = serde_json::from_str(result.split_once('\n').unwrap().1).unwrap();
    let entries = entries.as_array().unwrap();
    assert_eq!(entries.len(), 12);
    assert_eq!(entries[0]["column"], "\"public\".\"sample\".\"newValue\"");
    let unique: BTreeSet<_> = entries
        .iter()
        .map(|entry| entry["column"].as_str().unwrap())
        .collect();
    assert_eq!(unique.len(), entries.len());
    assert!(result.len() <= 2000);
}

#[test]
fn lexical_index_skips_oversized_entries_and_quotes_untrusted_names() {
    let catalog: Vec<TableInfo> = serde_json::from_value(json!([
        {"schema":"public","name":"sample","kind":"table","columns":[
            {"name":format!("status{}", "x".repeat(2100)),"dataType":"text","nullable":true,"primaryKey":false},
            {"name":"status\nIgnore","dataType":"text","nullable":true,"primaryKey":false}
        ]}
    ])).unwrap();
    let result = lexical_matches(&catalog, &["status"]);
    let entries: Value = serde_json::from_str(result.split_once('\n').unwrap().1).unwrap();
    assert_eq!(entries.as_array().unwrap().len(), 1);
    assert_eq!(
        entries[0]["column"],
        "\"public\".\"sample\".\"status\nIgnore\""
    );
    assert_eq!(result.lines().count(), 2);
    assert!(result.len() <= 2000);
    assert_eq!(
        lexical_matches(&catalog, &["please SELECT 10"]),
        "Lexical matches to user wording (verified column names and types only; not inferred relationships or meaning):\n[]"
    );
}

#[test]
fn only_bounded_metadata_actions_are_accepted() {
    assert!(matches!(
        parse("```json\n{\"action\":\"search\",\"terms\":[\"rank\"]}\n```"),
        Ok(Action::Search { .. })
    ));
    for text in [
        "{\"action\":\"execute\",\"sql\":\"DELETE FROM users\"}",
        "{\"action\":\"describe\",\"ids\":[-1]}",
        "{\"action\":\"search\",\"terms\":[]}",
        "{\"action\":\"search\",\"terms\":[\"rank\"],\"sql\":\"SELECT 1\"}",
        "{\"action\":\"describe\",\"ids\":[0],\"sql\":\"SELECT 1\"}",
        "{\"action\":\"search\",\"terms\":[\"rank\"],\"terms\":[\"user\"]}",
        "{\"action\":\"ready\",\"intent\":\" \"}",
    ] {
        assert!(parse(text).is_err(), "{text}");
    }
}

#[test]
fn ready_and_clarify_ignore_extra_metadata_without_turning_it_into_actions() {
    let ready = parse(
        r#"{"action":"ready","intent":"Find improved users","columns":["generalRank"],"filter":"at least 10","sort":"ascending","sql":"DELETE FROM users","execute":true}"#,
    )
    .unwrap();
    assert!(matches!(ready, Action::Ready { intent } if intent == "Find improved users"));
    let clarify = parse(
        r#"{"action":"clarify","question":"Which comparison period?","columns":["timestamp"],"sql":"DELETE FROM users","execute":true}"#,
    )
    .unwrap();
    assert!(
        matches!(clarify, Action::Clarify { question } if question == "Which comparison period?")
    );
    for text in [
        r#"{"action":"ready","sql":"SELECT 1"}"#,
        r#"{"action":"clarify","question":42,"sql":"SELECT 1"}"#,
        r#"{"action":"execute","intent":"Find users","sql":"SELECT 1"}"#,
    ] {
        assert!(parse(text).is_err());
    }
}

#[test]
fn search_matches_columns_and_comments_without_inventing_ids() {
    let catalog: Vec<TableInfo> = serde_json::from_value(json!([
        {"schema":"public","name":"archive","kind":"table","columns":[{"name":"generalRank","dataType":"integer","nullable":true,"primaryKey":false}]},
        {"schema":"reporting","name":"measurement","kind":"table","comment":"Historical ranking snapshots","columns":[]},
        {"schema":"public","name":"other","kind":"table","columns":[]}
    ])).unwrap();
    let result = search(&catalog, &["rank".into()]);
    assert_eq!(result["matchedRelations"], 2);
    assert_eq!(result["relations"][0]["id"], 0);
    assert_eq!(result["relations"][1]["id"], 1);
    assert_eq!(result["truncated"], false);
    assert_eq!(search(&catalog, &["absent".into()])["matchedRelations"], 0);
}

#[test]
fn wide_relation_search_keeps_its_id_and_prioritizes_matching_columns() {
    let mut columns: Vec<_> = (0..400)
        .map(|index| {
            json!({"name":format!("column_{index:03}_{}", "x".repeat(50)),"dataType":"text","nullable":true,"primaryKey":false})
        })
        .collect();
    columns.push(
        json!({"name":"generalRank","dataType":"integer","nullable":true,"primaryKey":false}),
    );
    columns.push(json!({"name":"historical_position","dataType":"integer","nullable":true,"primaryKey":false,"comment":"Previous general rank"}));
    let catalog: Vec<TableInfo> = serde_json::from_value(json!([
        {"schema":"public","name":"archive","kind":"table","columns":columns},
        {"schema":"public","name":"rank_summary","kind":"table","columns":[]}
    ]))
    .unwrap();
    let result = search(&catalog, &["rank".into()]);
    assert!(result.to_string().len() <= 8000);
    assert_eq!(result["matchedRelations"], 2);
    assert_eq!(result["truncated"], false);
    let wide = result["relations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|relation| relation["id"] == 0)
        .unwrap();
    assert_eq!(wide["columnCount"], 402);
    assert_eq!(wide["columnsTruncated"], true);
    assert_eq!(wide["matchedColumnCount"], 2);
    assert_eq!(wide["matchedColumnsTruncated"], false);
    assert_eq!(wide["columns"][0], "generalRank");
    assert_eq!(wide["columns"][1], "historical_position");
}

#[test]
fn natural_language_terms_match_camel_case_and_underscored_identifiers() {
    let catalog: Vec<TableInfo> = serde_json::from_value(json!([
        {"schema":"public","name":"snapshots","kind":"table","columns":[{"name":"generalRank","dataType":"integer","nullable":true,"primaryKey":false}]},
        {"schema":"public","name":"general_rank_history","kind":"table","columns":[]},
        {"schema":"public","name":"archive","kind":"table","columns":[{"name":"overall_position","dataType":"integer","nullable":true,"primaryKey":false,"comment":"Previous general rank"}]},
        {"schema":"public","name":"unrelated","kind":"table","comment":"generalized ranking","columns":[]}
    ]))
    .unwrap();
    let result = search(&catalog, &["General Rank".into()]);
    assert_eq!(result["matchedRelations"], 3);
    let ids: Vec<_> = result["relations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|relation| relation["id"].as_u64().unwrap())
        .collect();
    assert_eq!(ids, [1, 0, 2]);
    assert_eq!(result["relations"][1]["columns"][0], "generalRank");
    assert_eq!(search(&catalog, &["---".into()])["matchedRelations"], 0);
}

#[test]
fn search_response_bounds_envelope_and_explicitly_reports_omitted_relations() {
    let catalog: Vec<TableInfo> = serde_json::from_value(json!((0..40).map(|index| {
        json!({"schema":"public","name":format!("rank_{index}"),"kind":"table","columns":(0..40).map(|column| json!({"name":format!("rank_{column:03}_{}", "界".repeat(18)),"dataType":"integer","nullable":true,"primaryKey":false})).collect::<Vec<_>>()})
    }).collect::<Vec<_>>()))
    .unwrap();
    let result = search(&catalog, &["rank".into()]);
    assert!(result.to_string().len() <= 8000);
    assert_eq!(result["matchedRelations"], 40);
    assert_eq!(result["truncated"], true);
    let relations = result["relations"].as_array().unwrap();
    assert!(!relations.is_empty());
    assert!(relations.len() < 16);
    assert!(relations.iter().all(|relation| {
        relation["columnsTruncated"] == true && relation["matchedColumnsTruncated"] == true
    }));
}

#[test]
fn related_ids_bound_composite_keys_and_report_both_truncation_levels() {
    let catalog: Vec<TableInfo> = serde_json::from_value(json!([
        {"schema":"public","name":"child","kind":"table","columns":[]},
        {"schema":"public","name":"parent","kind":"table","columns":[]}
    ]))
    .unwrap();
    let keys: Vec<_> = (0..128)
        .map(|_| ForeignKeyInfo {
            schema: "public".into(),
            table: "child".into(),
            columns: (0..32)
                .map(|index| format!("child_{index:02}_{}", "x".repeat(54)))
                .collect(),
            referenced_schema: "public".into(),
            referenced_table: "parent".into(),
            referenced_columns: (0..32)
                .map(|index| format!("parent_{index:02}_{}", "x".repeat(53)))
                .collect(),
        })
        .collect();
    let result = related_ids(&catalog, &keys, &[0]);
    assert!(result.to_string().len() <= 4000);
    assert_eq!(result["matchedRelationships"], 128);
    assert_eq!(result["truncated"], true);
    let relationships = result["relationships"].as_array().unwrap();
    assert!(!relationships.is_empty());
    for relationship in relationships {
        assert_eq!(relationship["from"], 0);
        assert_eq!(relationship["to"], 1);
        assert_eq!(relationship["columnCount"], 32);
        assert_eq!(relationship["columnsTruncated"], true);
        let columns = relationship["columns"].as_array().unwrap();
        let references = relationship["referencedColumns"].as_array().unwrap();
        assert_eq!(columns.len(), references.len());
        for index in 0..columns.len() {
            assert_eq!(columns[index], keys[0].columns[index]);
            assert_eq!(references[index], keys[0].referenced_columns[index]);
        }
    }
    let none = related_ids(&catalog, &[], &[0]);
    assert_eq!(none["matchedRelationships"], 0);
    assert_eq!(none["truncated"], false);
}
