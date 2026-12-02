use super::*;
use std::fs;

fn result_recipe() -> PinnedResultRecipe {
    serde_json::from_value(json!({
        "id":"owned-pin", "sourceId":"restore-source", "sourceTarget":null,
        "schemaName":"public", "title":"Saved birds", "caption":"public.restore_me",
        "restoreReason":null, "sql":"SELECT id,note FROM restore_me WHERE id > 4",
        "spec": {
            "sql":"SELECT id,note FROM restore_me WHERE id > 4",
            "boundSql":"SELECT id,note FROM \"public\".\"restore_me\" WHERE id > 4",
            "searchPath":"\"pg_catalog\", \"public\"", "offset":200, "limit":100,
            "sort":[{"column":"note","direction":"desc"},{"column":"id","direction":"asc"}]
        },
        "rows":[["private fetched cell"]], "token":"obsolete-edit-token"
    }))
    .unwrap()
}

#[test]
fn recovered_row_edits_round_trip_without_live_capabilities() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let mut workspace = default_workspace(Vec::new());
    let edit = json!({"id":"result-1", "sql":"SELECT * FROM birds", "schema":"public", "table":"birds", "columns":["id","note"], "originals":{"0":["1","before"]}, "changes":[{"kind":"update","row":0,"values":[{"column":1,"value":{"kind":"value","value":"after 🦆"}}]}], "token":"expired-capability"});
    workspace.projects[0].tabs[0]
        .recovered_edits
        .push(serde_json::from_value(edit).unwrap());
    save_workspace(&path, workspace).unwrap();
    let restored = read_workspace_snapshot(&path).unwrap();
    assert_eq!(
        restored.projects[0].tabs[0].recovered_edits[0].originals[&0],
        vec![json!("1"), json!("before")]
    );
    let text = std::fs::read_to_string(path).unwrap();
    assert!(text.contains("after 🦆"));
    assert!(!text.contains("expired-capability"));
}

#[test]
fn recovered_updates_require_original_rows_and_valid_columns() {
    let mut workspace = default_workspace(Vec::new());
    let edit = json!({"id":"result-1", "sql":"SELECT id FROM birds", "schema":"public", "table":"birds", "columns":["id"], "originals":{}, "changes":[{"kind":"delete","row":0}]});
    workspace.projects[0].tabs[0]
        .recovered_edits
        .push(serde_json::from_value(edit).unwrap());
    assert!(prepare_workspace(workspace.clone()).is_err());
    workspace.projects[0].tabs[0].recovered_edits[0]
        .originals
        .insert(0, vec![json!(1)]);
    assert!(prepare_workspace(workspace.clone()).is_ok());
    workspace.projects[0].tabs[0].recovered_edits[0].changes = vec![GridChange::Insert {
        values: vec![crate::grid::GridCell {
            column: 2,
            value: crate::grid::GridValue::Null,
        }],
    }];
    assert!(prepare_workspace(workspace).is_err());
}

#[test]
fn oversized_recovery_across_tabs_preserves_the_last_saved_grid_edit() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let mut workspace = default_workspace(Vec::new());
    let draft = RecoveredGridEdits {
        id: "draft".into(),
        sql: "SELECT body FROM notes".into(),
        schema: "public".into(),
        table: "notes".into(),
        columns: vec!["body".into()],
        originals: BTreeMap::new(),
        changes: vec![GridChange::Insert {
            values: vec![crate::grid::GridCell {
                column: 0,
                value: crate::grid::GridValue::Value {
                    value: "note".repeat(1024 * 1024),
                },
            }],
        }],
    };
    workspace.projects[0].tabs[0].recovered_edits.push(draft);
    let mut workspace = save_workspace(&path, workspace).unwrap();
    let mut second = workspace.projects[0].tabs[0].clone();
    second.id = "another-console".into();
    second.recovered_edits[0].id = "another-draft".into();
    workspace.projects[0].tabs.push(second);
    let error = save_workspace(&path, workspace)
        .err()
        .expect("project recovery limit");
    assert!(error.contains("8 MiB project limit"), "{error}");
    let restored = read_workspace_snapshot(&path).unwrap();
    let tabs = &restored.projects[0].tabs;
    assert_eq!(tabs.len(), 1);
    assert_eq!(tabs[0].recovered_edits[0].id, "draft");
    let GridChange::Insert { values } = &tabs[0].recovered_edits[0].changes[0] else {
        panic!("expected the original insert");
    };
    let crate::grid::GridValue::Value { value } = &values[0].value else {
        panic!("expected the original cell value");
    };
    assert_eq!(value, &"note".repeat(1024 * 1024));
}

#[test]
fn editor_view_and_interrupted_transaction_round_trip_with_utf16_selections() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let mut workspace = default_workspace(Vec::new());
    let tab = &mut workspace.projects[0].tabs[0];
    tab.sql = "SELECT '🦆';\nSELECT 2;".into();
    tab.transaction_interrupted = true;
    tab.editor_view = Some(EditorViewState {
        ranges: vec![
            EditorSelectionRange {
                anchor: 12,
                head: 8,
            },
            EditorSelectionRange {
                anchor: 20,
                head: 20,
            },
        ],
        main_index: 1,
        scroll_top: 723.5,
        scroll_left: 89.0,
    });
    let expected = tab.editor_view.clone();
    save_workspace(&path, workspace).unwrap();
    let restored = read_workspace_snapshot(&path).unwrap();
    let tab = &restored.projects[0].tabs[0];
    assert_eq!(tab.editor_view, expected);
    assert!(tab.transaction_interrupted);
    assert_eq!(tab.sql, "SELECT '🦆';\nSELECT 2;");
}

#[test]
fn editor_recovery_bounds_selections_and_scroll_without_discarding_sql() {
    let mut workspace = default_workspace(Vec::new());
    let tab = &mut workspace.projects[0].tabs[0];
    tab.sql = "SELECT '🦆';".into();
    tab.editor_view = Some(EditorViewState {
        ranges: vec![
            EditorSelectionRange {
                anchor: usize::MAX,
                head: 8
            };
            100
        ],
        main_index: usize::MAX,
        scroll_top: f64::MAX,
        scroll_left: f64::NAN,
    });
    let prepared = prepare_workspace(workspace).unwrap();
    let tab = &prepared.projects[0].tabs[0];
    let view = tab.editor_view.as_ref().unwrap();
    assert_eq!(view.ranges.len(), 64);
    assert_eq!(
        view.ranges[0],
        EditorSelectionRange {
            anchor: 12,
            head: 8
        }
    );
    assert_eq!(view.main_index, 63);
    assert_eq!(view.scroll_top, EDITOR_SCROLL_LIMIT);
    assert_eq!(view.scroll_left, 0.0);
    assert_eq!(tab.sql, "SELECT '🦆';");
}

#[test]
fn malformed_optional_editor_views_and_legacy_tabs_preserve_the_workspace() {
    let workspace = default_workspace(Vec::new());
    for view in [
        json!(null),
        json!("invalid"),
        json!({"ranges":[{"anchor":-1,"head":2}]}),
        json!({"scrollTop":"invalid"}),
    ] {
        let mut document = serde_json::to_value(&workspace).unwrap();
        document["projects"][0]["tabs"][0]["editorView"] = view;
        let restored: WorkspaceState = serde_json::from_value(document).unwrap();
        let prepared = prepare_workspace(restored).unwrap();
        let tab = &prepared.projects[0].tabs[0];
        assert!(tab.editor_view.is_none());
        assert!(!tab.transaction_interrupted);
        assert_eq!(tab.sql, workspace.projects[0].tabs[0].sql);
    }
    let restored: WorkspaceState =
        serde_json::from_value(serde_json::to_value(&workspace).unwrap()).unwrap();
    assert!(restored.projects[0].tabs[0].editor_view.is_none());
    assert!(!restored.projects[0].tabs[0].transaction_interrupted);
}

#[test]
fn empty_editor_selections_restore_a_valid_caret() {
    let mut workspace = default_workspace(Vec::new());
    workspace.projects[0].tabs[0].editor_view = Some(EditorViewState {
        scroll_top: -10.0,
        scroll_left: f64::INFINITY,
        ..EditorViewState::default()
    });
    let restored = prepare_workspace(workspace).unwrap();
    let view = restored.projects[0].tabs[0].editor_view.as_ref().unwrap();
    assert_eq!(
        view.ranges,
        vec![EditorSelectionRange { anchor: 0, head: 0 }]
    );
    assert_eq!(view.main_index, 0);
    assert_eq!(view.scroll_top, 0.0);
    assert_eq!(view.scroll_left, 0.0);
}

#[test]
fn pinned_result_recipes_round_trip_without_fetched_rows_or_capability_tokens() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let mut workspace = default_workspace(vec![profile("restore-source")]);
    let tab = &mut workspace.projects[0].tabs[0];
    tab.pinned_result_recipes.push(result_recipe());
    tab.selected_pinned_result_id = Some("owned-pin".into());
    save_workspace(&path, workspace).unwrap();
    let restored = read_workspace_snapshot(&path).unwrap();
    let tab = &restored.projects[0].tabs[0];
    assert_eq!(tab.selected_pinned_result_id.as_deref(), Some("owned-pin"));
    let recipe = &tab.pinned_result_recipes[0];
    assert_eq!(recipe.title.as_deref(), Some("Saved birds"));
    assert_eq!(recipe.sql, "SELECT id,note FROM restore_me WHERE id > 4");
    let spec = recipe.spec.as_ref().unwrap();
    assert_eq!((spec.offset, spec.limit), (200, 100));
    assert_eq!(spec.sort[0].column, "note");
    assert_eq!(spec.sort[0].direction, crate::grid::GridDirection::Desc);
    let bytes = fs::read_to_string(path).unwrap();
    for forbidden in [
        "private fetched cell",
        "obsolete-edit-token",
        "db-secret",
        "ssh-secret",
        "key-secret",
    ] {
        assert!(!bytes.contains(forbidden));
    }
}

#[test]
fn pinned_original_sql_round_trips_without_changing_native_restoration_sql() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let mut workspace = default_workspace(vec![profile("restore-source")]);
    let mut recipe = result_recipe();
    let original = "SELECT id,note FROM restore_me WHERE id > E'4';";
    recipe.original_sql = Some(original.into());
    workspace.projects[0].tabs[0]
        .pinned_result_recipes
        .push(recipe);
    save_workspace(&path, workspace).unwrap();
    let restored = read_workspace_snapshot(&path).unwrap();
    let recipe = &restored.projects[0].tabs[0].pinned_result_recipes[0];
    assert_eq!(recipe.original_sql.as_deref(), Some(original));
    assert_eq!(recipe.spec.as_ref().unwrap().sql, recipe.sql);
    assert_ne!(recipe.sql, original);
    let legacy = result_recipe();
    assert!(legacy.original_sql.is_none());
    assert!(
        serde_json::to_value(legacy)
            .unwrap()
            .get("originalSql")
            .is_none()
    );
}

#[test]
fn invalid_pinned_result_settings_preserve_the_existing_workspace() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let mut workspace = default_workspace(vec![profile("restore-source")]);
    workspace.projects[0].tabs[0]
        .pinned_result_recipes
        .push(result_recipe());
    save_workspace(&path, workspace.clone()).unwrap();
    let original = fs::read(&path).unwrap();
    let mut candidates = Vec::new();
    let mut duplicate = workspace.clone();
    duplicate.projects[0].tabs[0]
        .pinned_result_recipes
        .push(result_recipe());
    candidates.push(duplicate);
    let mut unsafe_sql = workspace.clone();
    let recipe = &mut unsafe_sql.projects[0].tabs[0].pinned_result_recipes[0];
    recipe.spec.as_mut().unwrap().sql = "DELETE FROM restore_me RETURNING id,note".into();
    candidates.push(unsafe_sql);
    let mut mismatched_sql = workspace.clone();
    mismatched_sql.projects[0].tabs[0].pinned_result_recipes[0]
        .spec
        .as_mut()
        .unwrap()
        .sql = "SELECT id,note FROM restore_me WHERE id > 5".into();
    candidates.push(mismatched_sql);
    for original_sql in [
        String::new(),
        "SELECT\0 1".into(),
        "x".repeat(SQL_LIMIT + 1),
    ] {
        let mut invalid_original = workspace.clone();
        invalid_original.projects[0].tabs[0].pinned_result_recipes[0].original_sql =
            Some(original_sql);
        candidates.push(invalid_original);
    }
    let mut secret = workspace.clone();
    secret.projects[0].tabs[0].pinned_result_recipes[0].source_target =
        Some(serde_json::to_string(&profile("restore-source").config).unwrap());
    candidates.push(secret);
    let mut oversized = workspace.clone();
    oversized.projects[0].tabs[0].pinned_result_recipes[0]
        .spec
        .as_mut()
        .unwrap()
        .limit = 5001;
    candidates.push(oversized);
    let mut too_many = workspace;
    too_many.projects[0].tabs[0].pinned_result_recipes = (0..129)
        .map(|index| {
            let mut recipe = result_recipe();
            recipe.id = format!("pin-{index}");
            recipe
        })
        .collect();
    candidates.push(too_many);
    for invalid in candidates {
        assert!(save_workspace(&path, invalid).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
    }
}

#[test]
fn legacy_tabs_and_removed_pin_selection_restore_without_live_handles() {
    let mut workspace = default_workspace(Vec::new());
    workspace.projects[0].tabs[0].selected_pinned_result_id = Some("closed-pin".into());
    let prepared = prepare_workspace(workspace).unwrap();
    assert!(
        prepared.projects[0].tabs[0]
            .selected_pinned_result_id
            .is_none()
    );
    let mut value = serde_json::to_value(prepared).unwrap();
    value["projects"][0]["tabs"][0]
        .as_object_mut()
        .unwrap()
        .remove("pinnedResultRecipes");
    value["projects"][0]["tabs"][0]
        .as_object_mut()
        .unwrap()
        .remove("selectedPinnedResultId");
    let restored: WorkspaceState = serde_json::from_value(value).unwrap();
    assert!(
        restored.projects[0].tabs[0]
            .pinned_result_recipes
            .is_empty()
    );
    assert!(
        restored.projects[0].tabs[0]
            .selected_pinned_result_id
            .is_none()
    );
}

#[test]
fn pinned_tabs_round_trip_and_legacy_tabs_default_to_unpinned() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let mut workspace = default_workspace(Vec::new());
    workspace.projects[0].tabs[0].pinned = true;
    workspace.projects[0].tabs[0].sql = "SELECT 'unsaved pinned SQL';".into();
    save_workspace(&path, workspace).unwrap();
    let restored = read_workspace_snapshot(&path).unwrap();
    assert!(restored.projects[0].tabs[0].pinned);
    assert_eq!(
        restored.projects[0].tabs[0].sql,
        "SELECT 'unsaved pinned SQL';"
    );
    let mut old = serde_json::to_value(restored).unwrap();
    old["projects"][0]["tabs"][0]
        .as_object_mut()
        .unwrap()
        .remove("pinned");
    fs::write(&path, serde_json::to_vec(&old).unwrap()).unwrap();
    let legacy = read_workspace_snapshot(&path).unwrap();
    assert!(!legacy.projects[0].tabs[0].pinned);
    assert_eq!(
        legacy.projects[0].tabs[0].sql,
        "SELECT 'unsaved pinned SQL';"
    );
}
