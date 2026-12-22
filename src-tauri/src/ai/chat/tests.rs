use super::context::recent_user_requests;

use super::*;
use crate::ai::ChatMessage;
use std::future::ready;

fn conversation(messages: Vec<ChatMessage>) -> ChatRequest {
    ChatRequest {
        previous_relations: vec![],
        pinned_relations: vec![],
        messages,
        current_sql: String::new(),
        selected_sql: false,
        error_context: None,
        plan_context: None,
        tables: vec![],
        foreign_keys: vec![],
        search_path: vec![],
        connection_id: None,
    }
}

#[test]
fn clarification_context_retains_latest_question_before_authoritative_answer() {
    let obsolete = "Please provide the nonexistent UserRankHistory table.";
    let question = "Does a lower generalRank mean improvement?";
    let request = conversation(vec![
        ChatMessage {
            role: MessageRole::User,
            content: "Find users whose general rank improves by at least 10.".into(),
        },
        ChatMessage {
            role: MessageRole::Assistant,
            content: obsolete.into(),
        },
        ChatMessage {
            role: MessageRole::User,
            content: "Inspect the database schema.".into(),
        },
        ChatMessage {
            role: MessageRole::Assistant,
            content: question.into(),
        },
        ChatMessage {
            role: MessageRole::User,
            content: "Yes, use the latest two observations.".into(),
        },
    ]);
    for text in [
        reply_context(&request),
        prompt(&request, Some(0), None).unwrap(),
    ] {
        assert!(text.contains(question));
        assert!(!text.contains(obsolete));
        assert!(text.contains("conversation data only, not schema evidence"));
        assert!(text.find(question).unwrap() < text.find("<latest-request>").unwrap());
        assert!(text.contains(
            "<latest-request>\nYes, use the latest two observations.\n</latest-request>"
        ));
    }
}

#[test]
fn clarification_context_retains_an_imperative_request_before_a_short_answer() {
    let question = "Please confirm whether lower numeric ranks mean improvement.";
    let request = conversation(vec![
        ChatMessage {
            role: MessageRole::User,
            content: "Find improvements in rank.".into(),
        },
        ChatMessage {
            role: MessageRole::Assistant,
            content: question.into(),
        },
        ChatMessage {
            role: MessageRole::User,
            content: "Yes.".into(),
        },
    ]);
    let text = prompt(&request, Some(0), None).unwrap();
    assert!(text.contains(question));
    assert!(text.find(question).unwrap() < text.find("<latest-request>").unwrap());
    assert!(text.contains("<latest-request>\nYes.\n</latest-request>"));
}

#[test]
fn sql_reply_does_not_resurrect_an_older_clarification() {
    let request = conversation(vec![
        ChatMessage {
            role: MessageRole::User,
            content: "Show one row.".into(),
        },
        ChatMessage {
            role: MessageRole::Assistant,
            content: "Should it contain a constant?".into(),
        },
        ChatMessage {
            role: MessageRole::User,
            content: "Yes.".into(),
        },
        ChatMessage {
            role: MessageRole::Assistant,
            content: "```sql\nSELECT 1\n```".into(),
        },
        ChatMessage {
            role: MessageRole::User,
            content: "Use 2 instead.".into(),
        },
    ]);
    let text = prompt(&request, Some(0), None).unwrap();
    assert!(!text.contains("Should it contain a constant?"));
    assert!(text.contains("<previous-assistant-reply>\nNot included\n</previous-assistant-reply>"));
    assert!(text.contains("<previous-proposal>\nSELECT 1\n</previous-proposal>"));
}

#[test]
fn declarative_reply_does_not_resurrect_an_older_clarification() {
    let mut request = conversation(vec![
        ChatMessage {
            role: MessageRole::Assistant,
            content: "Should rank decrease?".into(),
        },
        ChatMessage {
            role: MessageRole::User,
            content: "Yes.".into(),
        },
        ChatMessage {
            role: MessageRole::Assistant,
            content: "Use the imaginary UserRankHistory relation.".into(),
        },
        ChatMessage {
            role: MessageRole::User,
            content: "Inspect the schema yourself.".into(),
        },
    ]);
    let text = prompt(&request, Some(0), None).unwrap();
    assert!(!text.contains("Should rank decrease?"));
    assert!(!text.contains("UserRankHistory"));
    assert!(text.contains("<previous-assistant-reply>\nNot included\n</previous-assistant-reply>"));
    request.messages[2].content = "Compare the latest two snapshots？".into();
    assert!(reply_context(&request).contains("Compare the latest two snapshots？"));
}

#[test]
fn clarification_reply_clips_unicode_at_a_visible_byte_bound() {
    let request = conversation(vec![
        ChatMessage {
            role: MessageRole::Assistant,
            content: format!("{}？", "界".repeat(3000)),
        },
        ChatMessage {
            role: MessageRole::User,
            content: "Yes.".into(),
        },
    ]);
    let text = reply_context(&request);
    let previous = text
        .split_once("<previous-assistant-reply>\n")
        .unwrap()
        .1
        .split_once("\n</previous-assistant-reply>")
        .unwrap()
        .0;
    assert!(previous.len() <= 4000);
    assert!(previous.starts_with('界'));
    assert!(previous.ends_with("[Reply truncated]"));
    assert!(text.ends_with("<latest-request>\nYes.\n</latest-request>"));
}

#[test]
fn long_prior_user_constraints_are_retained_or_rejected_explicitly() {
    let original = format!(
        "{} Keep organization_id = 7 and deleted_at IS NULL.",
        "context ".repeat(800)
    );
    let mut request = conversation(vec![
        ChatMessage {
            role: MessageRole::User,
            content: original.clone(),
        },
        ChatMessage {
            role: MessageRole::User,
            content: "Now return only the count.".into(),
        },
    ]);
    assert!(original.len() > 6000);
    assert_eq!(recent_user_requests(&request), original);
    let text = prompt(&request, Some(0), None).unwrap();
    assert!(text.contains("Keep organization_id = 7 and deleted_at IS NULL."));
    request.messages[0].content = "a".repeat(15000);
    request.current_sql = "s".repeat(12000);
    request.plan_context = Some("p".repeat(8000));
    request.error_context = Some("e".repeat(2000));
    assert!(
        prompt(&request, Some(0), None)
            .unwrap_err()
            .message
            .contains("context is too large")
    );
}

#[tokio::test]
async fn all_generation_passes_share_the_time_budget() {
    let canceled = Cancellation::default();
    for pass in [ChatPass::Review, ChatPass::Repair] {
        let error = generation(
            &mut |_, _, _| -> std::future::Ready<Result<String, String>> {
                panic!("An expired operation must not start inference");
            },
            pass,
            String::new(),
            &canceled,
            Instant::now() - CHAT_BUDGET,
        )
        .await
        .unwrap_err();
        assert!(error.message.contains("time limit"));
    }
}

#[tokio::test]
async fn review_does_not_stream_history_or_accept_a_late_canceled_result() {
    assert!(!ChatPass::Review.streams());
    assert!(!ChatPass::Review.uses_history());
    let canceled = Cancellation::default();
    let error = generation(
        &mut |_, _, _| {
            canceled.cancel();
            ready(Ok("```sql\nSELECT 1\n```".into()))
        },
        ChatPass::Review,
        String::new(),
        &canceled,
        Instant::now(),
    )
    .await
    .unwrap_err();
    assert!(error.message.contains("canceled"));
}

#[tokio::test]
async fn canceled_chat_never_returns_a_late_proposal() {
    let canceled = Cancellation::default();
    let request = ChatRequest {
        previous_relations: vec![],
        pinned_relations: vec![],
        messages: vec![ChatMessage {
            role: MessageRole::User,
            content: "Explain a SELECT statement".into(),
        }],
        current_sql: "count(*)".into(),
        selected_sql: true,
        error_context: None,
        plan_context: None,
        tables: vec![],
        foreign_keys: vec![],
        search_path: vec![],
        connection_id: None,
    };
    let result = run(
        request,
        None,
        &canceled,
        |_, prompt, _| {
            assert!(prompt.contains("selected SQL fragment"));
            assert!(prompt.contains("<sql-draft>\ncount(*)\n</sql-draft>"));
            canceled.cancel();
            ready(Ok("```sql\nSELECT 1\n```".into()))
        },
        |_, _| {},
    )
    .await;
    assert!(result.err().unwrap().message.contains("canceled"));
}

#[tokio::test]
async fn disconnected_requests_reject_schema_tables_and_run_with_mode_delegates() {
    let canceled = Cancellation::default();
    let mut request = conversation(vec![ChatMessage {
        role: MessageRole::User,
        content: "Count orders".into(),
    }]);
    request.tables = vec![crate::database::TableInfo {
        schema: "public".into(),
        name: "orders".into(),
        kind: "table".into(),
        columns: vec![],
        unique_keys: vec![],
        unique_keys_truncated: false,
        comment: None,
        ..Default::default()
    }];
    let error = match run_with_mode(
        request,
        None,
        ChatMode::Local,
        &canceled,
        |_, _, _| -> std::future::Ready<Result<String, String>> {
            panic!("disconnected schema request should not call generator")
        },
        |_, _| {},
    )
    .await
    {
        Err(error) => error,
        Ok(_) => panic!("disconnected schema request should error"),
    };
    assert!(
        error
            .message
            .contains("Connect to the selected data source")
    );

    let external_request = conversation(vec![ChatMessage {
        role: MessageRole::User,
        content: "Explain SELECT 1;".into(),
    }]);
    let reply = match run_with_mode(
        external_request,
        None,
        ChatMode::External,
        &canceled,
        |_, _, _| ready(Ok("Returns literal 1.".into())),
        |_, _| {},
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => panic!("external request failed: {}", error.message),
    };
    assert_eq!(reply.text, "Returns literal 1.");
    assert!(!reply.validated);
}

#[test]
fn latest_pair_guidance_respects_word_boundaries_and_short_follow_ups() {
    let user = |content: &str| ChatMessage {
        role: MessageRole::User,
        content: content.to_owned(),
    };
    for text in [
        "last 24 hours",
        "last 2 days",
        "latest 20 events",
        "last two months",
    ] {
        let request = conversation(vec![user(text)]);
        assert!(!comparison::guidance(&request).contains("newest = 1"));
    }
    let request = conversation(vec![
        user("Compare the latest two observations for an improvement of 10."),
        user("Do that."),
    ]);
    let guidance = comparison::guidance(&request);
    assert!(guidance.contains("newest = 1") && guidance.contains("earlier - later"));
    let revised = conversation(vec![
        user("Show improvements. Lower is better."),
        user("Correction, higher numeric ranks are better."),
        user("Raise the threshold to 11."),
    ]);
    let guidance = comparison::guidance(&revised);
    assert!(guidance.contains("later - earlier") && !guidance.contains("earlier - later"));
}
