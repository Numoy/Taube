use super::*;

#[tokio::test]
#[ignore = "uses the signed-in Codex account and may send global CLI instructions to OpenAI"]
async fn signed_in_codex_answers_one_synthetic_message() {
    assert_eq!(
        std::env::var("BIRDSQL_TEST_CODEX_LIVE").as_deref(),
        Ok("1"),
        "Set BIRDSQL_TEST_CODEX_LIVE=1 only after approving this provider request."
    );
    let response = crate::ai::installed::generate(
        "codex",
        "",
        "Return SELECT 1",
        &Cancellation::default(),
        |_| {},
    )
    .await
    .expect("Codex should return a reply");
    assert!(response.to_ascii_lowercase().contains("select 1"));
}

#[test]
fn schema_context_keeps_unique_constraints_as_complete_column_groups() {
    let mut table: TableInfo = serde_json::from_value(serde_json::json!({
        "schema":"public", "name":"UserProfile", "kind":"table",
        "columns":[
            {"name":"userId","dataType":"integer","nullable":false,"primaryKey":false},
            {"name":"tenantId","dataType":"text","nullable":true,"primaryKey":false},
            {"name":"externalId","dataType":"text","nullable":true,"primaryKey":false}
        ],
        "uniqueKeys":[["userId"],["tenantId","externalId"]],
        "uniqueKeysTruncated":true
    }))
    .unwrap();
    let context = schema_json(&[table.clone()], &[], &[], &None).unwrap();
    assert_eq!(
        context["uniqueKeys"],
        serde_json::json!([{
            "schema":"public", "table":"UserProfile",
            "keys":[["userId"],["tenantId","externalId"]], "truncated":true
        }])
    );
    table.unique_keys.push(vec!["missing".into()]);
    assert!(schema_json(&[table], &[], &[], &None).is_err());
}

#[test]
fn inline_identifier_placeholders_are_suppressed_without_blocking_comparisons() {
    assert!(
        clean_inline(
            "JOIN public.session_review AS sr ON sr.id = <some_column>",
            "SELECT note FROM public.session_review ",
            ""
        )
        .is_none()
    );
    let prefix = "SELECT * FROM items WHERE id ";
    for value in ["= <missing_name>", "= <Spälte>"] {
        assert!(clean_inline(value, prefix, "").is_none());
    }
    for value in [
        "< other_id",
        "<> other_id",
        "<= other_id",
        "> other_id",
        "= \"<some_column>\"",
    ] {
        assert_eq!(clean_inline(value, prefix, "").as_deref(), Some(value));
    }
    let prefix = "-- Match '<some_column>'\nSELECT * FROM items WHERE note ";
    assert_eq!(
        clean_inline("= '<some_column>'", prefix, "").as_deref(),
        Some("= '<some_column>'")
    );
}

#[test]
fn inline_clause_echo_is_suppressed_without_blocking_identifiers_or_functions() {
    let prefix = "SELECT note FROM public.session_review ORDER BY ";
    assert!(clean_inline("ORDER BY id DESC", prefix, "").is_none());
    assert!(clean_inline("order /* sort */ by id DESC", prefix, "").is_none());
    assert!(clean_inline("GROUP BY note", "SELECT note FROM items GROUP BY ", "").is_none());
    assert!(clean_inline("WHERE active", "SELECT * FROM items WHERE ", "").is_none());
    assert!(
        clean_inline(
            "ORDER BY id",
            "SELECT note FROM items ORDER BY /* caret */ ",
            ""
        )
        .is_none()
    );
    for value in ["id DESC", "lower(note)", "order_by(note)", "\"ORDER BY\""] {
        assert_eq!(clean_inline(value, prefix, "").as_deref(), Some(value));
    }
    assert_eq!(
        clean_inline(
            "ORDER BY id DESC",
            "SELECT note FROM public.session_review ",
            ""
        )
        .as_deref(),
        Some("ORDER BY id DESC")
    );
}

#[test]
fn inline_output_preserves_insertion_whitespace_and_existing_suffix() {
    let threshold = "-- Return rows whose numeric id is greater than one.\nSELECT note FROM public.session_review WHERE id ";
    assert!(clean_inline("> 2", threshold, "").is_none());
    assert_eq!(clean_inline("> 1", threshold, "").as_deref(), Some("> 1"));
    assert!(
        clean_inline(
            "JOIN orders ON c.id = orders.customer_id",
            "SELECT c.",
            " FROM chosen c;"
        )
        .is_none()
    );
    assert_eq!(
        clean_inline("\"Display Name\"", "SELECT c.", " FROM chosen c;").as_deref(),
        Some("\"Display Name\"")
    );
    assert_eq!(
        clean_inline(
            "c.id = o.customer_id",
            "SELECT c.display_name, o.amount FROM customers c JOIN orders o ON ",
            " ORDER BY o.id;"
        )
        .as_deref(),
        Some("c.id = o.customer_id")
    );
    assert_eq!(
        clean_inline("c.display_name", "SELECT c.", " FROM customers c;").as_deref(),
        Some("display_name")
    );
    assert_eq!(
        clean_inline("display_name", "SELECT display_na", " FROM customers;").as_deref(),
        Some("me")
    );
    assert_eq!(
        clean_inline("display_name", "SELECT c.dis", " FROM customers c;").as_deref(),
        Some("play_name")
    );
    assert_eq!(
        clean_inline("DISPLAY_NAME", "SELECT c.dis", " FROM customers c;").as_deref(),
        Some("PLAY_NAME")
    );
    assert_eq!(
        clean_inline(
            "\"Customer Data\".\"Display Name\"",
            "SELECT \"Customer Data\".",
            " FROM customers AS \"Customer Data\";"
        )
        .as_deref(),
        Some("\"Display Name\"")
    );
    assert_eq!(
        clean_inline("display_name FROM", "SELECT ", " FROM customers;").as_deref(),
        Some("display_name")
    );
    assert_eq!(
        clean_inline(" WHERE active = true", "SELECT * FROM users", ";").as_deref(),
        Some(" WHERE active = true")
    );
    assert_eq!(
        clean_inline("SELECT id FROM users;", "SELECT id", ";").as_deref(),
        Some(" FROM users")
    );
    assert_eq!(
        clean_inline("```sql\n FROM users\n```", "SELECT id", ";").as_deref(),
        Some(" FROM users")
    );
    for text in ["", "None", "```sql\nSELECT", "a\0b"] {
        assert!(clean_inline(text, "SELECT", "").is_none());
    }
}

#[test]
fn inline_statement_terminators_never_split_remaining_sql() {
    let prefix = "-- Return rows whose numeric id is greater than one.\nSELECT note FROM public.session_review WHERE id ";
    for value in [">\n 1;", "> 1; -- end", "> 1; /* end */"] {
        assert!(clean_inline(value, prefix, "\nORDER BY id;").is_none());
    }
    assert_eq!(
        clean_inline(">\n 1", prefix, "\nORDER BY id;").as_deref(),
        Some(">\n 1")
    );
    assert_eq!(clean_inline("> 1;", prefix, "").as_deref(), Some("> 1;"));
    assert_eq!(
        clean_inline("> 1;", prefix, "\n-- existing note").as_deref(),
        Some("> 1;")
    );
    assert_eq!(clean_inline("> 1;", prefix, ";").as_deref(), Some("> 1"));
    assert!(clean_inline("> 1;", prefix, "; -- existing boundary").is_none());
    assert!(clean_inline("note; SELECT note", "SELECT ", "").is_none());
    assert!(clean_inline("note;;", "SELECT ", "").is_none());
}

#[test]
fn inline_semicolons_inside_literals_identifiers_and_comments_are_preserved() {
    for value in ["';'", "E';'", "$$;$$", "$tag$;$tag$"] {
        let prefix = format!("-- Match {value}\nSELECT note FROM items WHERE note ");
        let insertion = format!("= {value}");
        assert_eq!(
            clean_inline(&insertion, &prefix, "\nORDER BY id;").as_deref(),
            Some(insertion.as_str())
        );
    }
    for value in [
        "\"semi;colon\"",
        "note /* outer ; /* inner ; */ end */",
        "note -- ;",
    ] {
        assert_eq!(
            clean_inline(value, "SELECT ", "\nFROM items;").as_deref(),
            Some(value)
        );
    }
    assert_eq!(
        clean_inline(";colon", "SELECT \"semi", "\" FROM items;").as_deref(),
        Some(";colon")
    );
}

#[test]
fn only_one_complete_sql_fence_becomes_a_proposal() {
    assert_eq!(
        proposed_sql("Explanation\n```sql\nSELECT 1;\n```\nReview it").as_deref(),
        Some("SELECT 1;")
    );
    for text in [
        "SELECT 1;",
        "```sql\nSELECT 1;",
        "```sql\nSELECT 1;\n```\n```sql\nSELECT 2;\n```",
        "```sql\n-- No statement\n```\n```sql\nSELECT 2;\n```",
        "```sql\n-- Need a table\n```",
    ] {
        assert!(proposed_sql(text).is_none(), "{text}");
    }
}

#[test]
fn one_complete_sql_wrapper_preserves_the_proposal_for_validation() {
    let sql = "WITH recent AS (SELECT \"generalRank\" FROM \"public\".\"User\") SELECT recent.\"generalRank\" FROM recent;";
    for text in [
        format!("<sql>\n{sql}\n</sql>"),
        format!("Explanation\n  <sql>\n{sql}\n  </sql>\nReview it"),
        format!("<sql>{sql}</sql>"),
    ] {
        assert_eq!(proposed_sql(&text).as_deref(), Some(sql));
    }
}

#[test]
fn mixed_multiple_nested_or_incomplete_sql_wrappers_are_rejected() {
    for text in [
        "<sql>SELECT 1;",
        "SELECT 1;\n</sql>",
        "</sql>\n<sql>SELECT 1;",
        "<sql>SELECT 1;</sql>\n<sql>SELECT 2;</sql>",
        "<sql><sql>SELECT 1;</sql></sql>",
        "<sql>SELECT 1;</sql>\n</sql>",
        "<sql>SELECT 1;</sql>\n```sql\nSELECT 2;\n```",
        "```sql\nSELECT 1;\n```\n<sql>SELECT 2;</sql>",
        "<sql>\n```sql\nSELECT 1;\n```\n</sql>",
        "<sql>-- Need a table</sql>",
        "<sql></sql>",
        "<sql>SELECT '\0';</sql>",
    ] {
        assert!(proposed_sql(text).is_none(), "{text:?}");
    }
}

#[test]
fn sql_wrapper_mentions_inside_fenced_literals_are_not_output_wrappers() {
    let sql = "SELECT '<sql>example</sql>' AS \"example\";";
    assert_eq!(
        proposed_sql(&format!("```sql\n{sql}\n```")).as_deref(),
        Some(sql)
    );
    assert!(proposed_sql("An example could use <sql>SELECT 1;</sql> inline.").is_none());
}

#[test]
fn requests_reject_unbounded_context_and_secret_or_result_fields() {
    let value = serde_json::json!({"prefix":"SELECT ","suffix":"","tables":[],"foreignKeys":[],"searchPath":[],"connectionId":null});
    let request: InlineRequest = serde_json::from_value(value.clone()).unwrap();
    assert!(inline_prompt(&request).is_ok());
    let mut unknown = value.clone();
    unknown["password"] = serde_json::json!("secret");
    assert!(serde_json::from_value::<InlineRequest>(unknown).is_err());
    let mut request = request;
    request.prefix = "x".repeat(12001);
    assert!(inline_prompt(&request).is_err());
    let chat = serde_json::json!({"messages":[{"role":"user","content":"Explain this"}],"currentSql":"SELECT 1;","selectedSql":false,"errorContext":null,"planContext":null,"tables":[],"foreignKeys":[],"searchPath":[],"connectionId":null});
    assert!(chat_prompt(&serde_json::from_value(chat.clone()).unwrap()).is_ok());
    let mut invalid_pinned: ChatRequest = serde_json::from_value(chat.clone()).unwrap();
    invalid_pinned.pinned_relations = vec![crate::database::CatalogRelation {
        schema: String::new(),
        name: "customers".into(),
    }];
    assert!(
        chat_prompt(&invalid_pinned)
            .unwrap_err()
            .contains("selected table references")
    );
    let mut unknown = chat.clone();
    unknown["rows"] = serde_json::json!(["secret"]);
    assert!(serde_json::from_value::<ChatRequest>(unknown).is_err());
    let mut unknown = chat;
    unknown["messages"][0]["role"] = serde_json::json!("system");
    assert!(serde_json::from_value::<ChatRequest>(unknown).is_err());
}

#[tokio::test]
async fn inline_rejects_installed_provider_and_unknown_connection() {
    let dir = tempfile::tempdir().unwrap();
    let mut context = crate::application_context();
    context.config_mut().identifier = "local.birdsql.ai-unit-tests".into();
    context.config_mut().app.app_directories_override = Some(
        tauri::utils::config::AppDirectoriesOverride::Root(dir.path().to_owned()),
    );
    let app = tauri::test::mock_builder()
        .manage(crate::windows::ProjectWindows::default())
        .manage(crate::assistant::Assistant::default())
        .manage(crate::ai::grants::Grants::default())
        .manage(crate::ai::cloud::CloudState::default())
        .build(context)
        .unwrap();
    let request = InlineRequest {
        prefix: "SELECT ".into(),
        suffix: String::new(),
        tables: Vec::new(),
        foreign_keys: Vec::new(),
        search_path: Vec::new(),
        connection_id: Some("missing-connection".into()),
    };
    let installed_err = inline(
        app.handle().clone(),
        "main".into(),
        "req-1".into(),
        Provider::Installed {
            provider: crate::ai::grants::Agent::Codex,
            revision: 0,
        },
        request.clone(),
    )
    .await
    .unwrap_err();
    assert!(installed_err.message.contains("explicit chat"));

    let conn_err = inline(
        app.handle().clone(),
        "main".into(),
        "req-2".into(),
        Provider::Local {
            model_id: "missing-model".into(),
        },
        request,
    )
    .await
    .unwrap_err();
    assert!(!conn_err.message.is_empty());
}
