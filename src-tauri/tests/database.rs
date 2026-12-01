mod support;

use fieldwork_lib::database::{
    CatalogLoadRequest, CatalogRelation, ConnectionConfig, DatabaseService, TableInfo, TlsMode,
};
use fieldwork_lib::datagrip::{import_file, load_profiles, save_profiles};
use serde_json::json;
use std::time::Duration;
use support::PostgresFixture;

#[test]
fn catalog_metadata_preserves_legacy_schema_payloads_without_empty_fields() {
    let legacy = json!({
        "schema": "public",
        "name": "users",
        "kind": "table",
        "columns": [{
            "name": "id",
            "dataType": "integer",
            "nullable": false,
            "primaryKey": true
        }]
    });
    let table: TableInfo = serde_json::from_value(legacy.clone()).unwrap();
    assert!(table.comment.is_none());
    assert!(table.unique_keys.is_empty());
    assert!(!table.unique_keys_truncated);
    assert!(table.columns[0].comment.is_none());
    assert!(table.columns[0].enum_values.is_empty());
    assert!(!table.columns[0].enum_values_truncated);
    assert_eq!(serde_json::to_value(table).unwrap(), legacy);
}

#[tokio::test]
async fn catalog_metadata_preserves_complete_unique_constraints_and_marks_limits() {
    let (fixture, service) = PostgresFixture::start().await;
    let wide_names: Vec<_> = (0..16)
        .map(|index| format!("\"{}_{index:02}\"", "列".repeat(19)))
        .collect();
    let mut wide: Vec<_> = wide_names
        .iter()
        .map(|name| format!("{name} text"))
        .collect();
    for offset in 0..16 {
        let names = wide_names[offset..]
            .iter()
            .chain(&wide_names[..offset])
            .cloned()
            .collect::<Vec<_>>()
            .join(", ");
        wide.push(format!("CONSTRAINT wide_{offset} UNIQUE ({names})"));
    }
    let many = (0..20)
        .map(|index| format!("key_{index:02} integer UNIQUE"))
        .collect::<Vec<_>>()
        .join(", ");
    service.execute(format!(
        "CREATE TABLE public.\"UserProfile\" (id integer PRIMARY KEY, \"userId\" integer NOT NULL UNIQUE, \"tenantId\" text, \"externalId\" text, note text, UNIQUE (\"externalId\", \"tenantId\"));
        CREATE UNIQUE INDEX profile_partial ON public.\"UserProfile\" (note) WHERE note IS NOT NULL;
        CREATE UNIQUE INDEX profile_expression ON public.\"UserProfile\" (lower(note));
        CREATE TABLE public.many_keys ({many});
        CREATE TABLE public.wide_keys ({});", wide.join(", ")
    )).await.unwrap();
    let full = service.schema().await.unwrap();
    let profile = full
        .tables
        .iter()
        .find(|table| table.name == "UserProfile")
        .unwrap();
    assert_eq!(
        profile.unique_keys,
        vec![
            vec!["userId".to_string()],
            vec!["externalId".to_string(), "tenantId".to_string()]
        ]
    );
    assert!(!profile.unique_keys_truncated);
    assert!(
        !profile
            .unique_keys
            .iter()
            .any(|key| key == &["tenantId"] || key == &["externalId"] || key == &["note"])
    );
    let many = full
        .tables
        .iter()
        .find(|table| table.name == "many_keys")
        .unwrap();
    assert_eq!(many.unique_keys.len(), 16);
    assert!(many.unique_keys_truncated);
    assert!(many.unique_keys.iter().all(|key| key.len() == 1));
    let wide = full
        .tables
        .iter()
        .find(|table| table.name == "wide_keys")
        .unwrap();
    assert!(!wide.unique_keys.is_empty() && wide.unique_keys.len() < 16);
    assert!(wide.unique_keys_truncated);
    assert!(wide.unique_keys.iter().all(|key| key.len() == 16));
    assert!(serde_json::to_vec(&wide.unique_keys).unwrap().len() <= 8192);
    let details = service
        .catalog(CatalogLoadRequest::Details {
            tables: vec![CatalogRelation {
                schema: "public".into(),
                name: "UserProfile".into(),
            }],
            schemas: vec![],
        })
        .await
        .unwrap();
    assert_eq!(details.tables[0].unique_keys, profile.unique_keys);
    service
        .execute(
            "ALTER TABLE public.\"UserProfile\" DROP CONSTRAINT \"UserProfile_userId_key\"".into(),
        )
        .await
        .unwrap();
    let refreshed = DatabaseService::introspect_table(
        fixture.config.clone(),
        "public".into(),
        "UserProfile".into(),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        refreshed.unique_keys,
        vec![vec!["externalId".to_string(), "tenantId".to_string()]]
    );
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn catalog_metadata_reads_bounded_comments_and_enum_values_from_actual_columns() {
    let (fixture, service) = PostgresFixture::start().await;
    service
        .execute(
            "CREATE SCHEMA ranking;
            CREATE TYPE ranking.rank_kind AS ENUM ('general', 'weekly', 'regional');
            CREATE DOMAIN ranking.rank_kind_domain AS ranking.rank_kind;
            CREATE DOMAIN ranking.rank_kind_list AS ranking.rank_kind_domain[];
            CREATE TABLE ranking.rank_snapshots (
                id bigint PRIMARY KEY,
                general_rank integer NOT NULL,
                kind ranking.rank_kind,
                kinds ranking.rank_kind[],
                domain_kind ranking.rank_kind_domain,
                domain_kinds ranking.rank_kind_list,
                label text
            );
            COMMENT ON TABLE ranking.rank_snapshots IS 'Daily user leaderboard snapshots';
            COMMENT ON COLUMN ranking.rank_snapshots.general_rank IS 'Lower is better; compare consecutive snapshot dates';
            COMMENT ON COLUMN ranking.rank_snapshots.label IS '';
            CREATE TABLE ranking.empty_table ();
            COMMENT ON TABLE ranking.empty_table IS 'No columns yet';
            DO $$ BEGIN
                EXECUTE format('COMMENT ON COLUMN ranking.rank_snapshots.id IS %L', repeat('界', 1100));
                EXECUTE format('CREATE TYPE ranking.large_enum AS ENUM (%s)', (SELECT string_agg(quote_literal('value_' || lpad(n::text, 3, '0') || repeat('x', 54)), ', ' ORDER BY n) FROM generate_series(1, 70) n));
            END $$;
            ALTER TABLE ranking.rank_snapshots ADD COLUMN large_kind ranking.large_enum;"
                .into(),
        )
        .await
        .unwrap();
    let summary = service.catalog(CatalogLoadRequest::Summary).await.unwrap();
    let summarized = summary
        .tables
        .iter()
        .find(|table| table.name == "rank_snapshots")
        .unwrap();
    assert!(summarized.columns.is_empty());
    assert_eq!(
        summarized.comment.as_deref(),
        Some("Daily user leaderboard snapshots")
    );
    let full = service.schema().await.unwrap();
    let table = full
        .tables
        .iter()
        .find(|table| table.name == "rank_snapshots")
        .unwrap();
    assert_eq!(table.comment, summarized.comment);
    assert_eq!(
        table.columns[0].comment,
        Some(format!("{}…", "界".repeat(1024)))
    );
    assert_eq!(
        table.columns[1].comment.as_deref(),
        Some("Lower is better; compare consecutive snapshot dates")
    );
    for name in ["kind", "kinds", "domain_kind", "domain_kinds"] {
        let column = table
            .columns
            .iter()
            .find(|column| column.name == name)
            .unwrap();
        assert_eq!(column.enum_values, ["general", "weekly", "regional"]);
        assert!(!column.enum_values_truncated);
    }
    let label = table
        .columns
        .iter()
        .find(|column| column.name == "label")
        .unwrap();
    assert!(label.comment.is_none());
    assert!(label.enum_values.is_empty());
    let large = table
        .columns
        .iter()
        .find(|column| column.name == "large_kind")
        .unwrap();
    assert_eq!(large.enum_values.len(), 64);
    assert_eq!(large.enum_values[0], format!("value_001{}", "x".repeat(54)));
    assert_eq!(
        large.enum_values[63],
        format!("value_064{}", "x".repeat(54))
    );
    assert!(large.enum_values_truncated);
    assert!(large.enum_values.iter().map(String::len).sum::<usize>() <= 64 * 63);
    let empty = full
        .tables
        .iter()
        .find(|table| table.name == "empty_table")
        .unwrap();
    assert!(empty.columns.is_empty());
    assert_eq!(empty.comment.as_deref(), Some("No columns yet"));
    let details = service
        .catalog(CatalogLoadRequest::Details {
            tables: vec![CatalogRelation {
                schema: "ranking".into(),
                name: "rank_snapshots".into(),
            }],
            schemas: vec![],
        })
        .await
        .unwrap();
    assert_eq!(details.tables.len(), 1);
    assert_eq!(
        serde_json::to_value(&details.tables[0]).unwrap(),
        serde_json::to_value(table).unwrap()
    );
    service
        .execute(
            "COMMENT ON TABLE ranking.rank_snapshots IS 'Updated daily snapshots';
            COMMENT ON COLUMN ranking.rank_snapshots.general_rank IS 'Smaller rank is better';
            ALTER TYPE ranking.rank_kind ADD VALUE 'monthly' BEFORE 'regional';"
                .into(),
        )
        .await
        .unwrap();
    let refreshed = DatabaseService::introspect_table(
        fixture.config.clone(),
        "ranking".into(),
        "rank_snapshots".into(),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        refreshed.comment.as_deref(),
        Some("Updated daily snapshots")
    );
    assert_eq!(
        refreshed.columns[1].comment.as_deref(),
        Some("Smaller rank is better")
    );
    assert_eq!(
        refreshed.columns[2].enum_values,
        ["general", "weekly", "monthly", "regional"]
    );
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn failed_project_mutations_preserve_the_connected_session_and_transaction() {
    use fieldwork_lib::windows::ProjectWindows;
    let (fixture, _) = PostgresFixture::start().await;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.json");
    let legacy = directory.path().join("connections.json");
    let windows = ProjectWindows::default();
    let workspace = windows.load(&path, &legacy, "main").unwrap();
    let mut other = workspace.projects[0].clone();
    other.id = "other".into();
    other.name = "Other".into();
    windows.add(&path, &legacy, "main", other, false).unwrap();
    let service = windows.database("main").unwrap();
    service.connect(fixture.config.clone()).await.unwrap();
    service
        .execute("BEGIN; CREATE TEMP TABLE mutation_isolation (id integer); INSERT INTO mutation_isolation VALUES (42)".into())
        .await
        .unwrap();
    let duplicate = workspace.projects[0].clone();
    assert!(
        service
            .disconnect_after(|| windows.add(&path, &legacy, "main", duplicate, true))
            .await
            .is_err()
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        let selected = service
            .disconnect_after(|| windows.select(&path, &legacy, "main", "other"))
            .await;
        let removed = service
            .disconnect_after(|| windows.remove_project(&path, &legacy, "main"))
            .await;
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(selected.is_err());
        assert!(removed.is_err());
    }
    let result = service
        .execute("SELECT id FROM mutation_isolation".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("42")]]);
    assert_eq!(
        windows
            .load(&path, &legacy, "main")
            .unwrap()
            .active_project_id,
        workspace.active_project_id
    );
    service.execute("ROLLBACK".into()).await.unwrap();
    service
        .disconnect_after(|| windows.select(&path, &legacy, "main", "other"))
        .await
        .unwrap();
    assert!(service.execute("SELECT 1".into()).await.is_err());
    assert_eq!(
        windows
            .load(&path, &legacy, "main")
            .unwrap()
            .active_project_id,
        "other"
    );
}

#[tokio::test]
async fn testing_a_connection_preserves_active_transactions_and_releases_probe_sessions() {
    let (fixture, service) = PostgresFixture::start().await;
    service
        .execute("BEGIN; CREATE TEMP TABLE probe_isolation (id integer); INSERT INTO probe_isolation VALUES (42)".into())
        .await
        .unwrap();
    let initial = service
        .execute("SELECT pg_backend_pid(), count(*) FROM pg_stat_activity WHERE application_name = 'BirdSQL'".into())
        .await
        .unwrap();
    let info = DatabaseService::test_connection(fixture.config.clone())
        .await
        .unwrap();
    assert_eq!(info.database, "postgres");
    let mut invalid = fixture.config.clone();
    invalid.database = "nonexistent_probe_database".into();
    assert!(DatabaseService::test_connection(invalid).await.is_err());
    let result = service
        .execute("SELECT id FROM probe_isolation; SELECT pg_backend_pid()".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("42")]]);
    assert_eq!(
        result.statements[1].rows[0][0],
        initial.statements[0].rows[0][0]
    );
    for _ in 0..50 {
        service
            .execute("SELECT pg_stat_clear_snapshot()".into())
            .await
            .unwrap();
        let result = service
            .execute(
                "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'BirdSQL'".into(),
            )
            .await
            .unwrap();
        if result.statements[0].rows[0][0] == initial.statements[0].rows[0][1] {
            service.execute("ROLLBACK".into()).await.unwrap();
            service.disconnect().await.unwrap();
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("Test Connection leaked PostgreSQL sessions");
}

#[tokio::test]
async fn isolated_source_introspection_preserves_active_transactions_and_releases_sessions() {
    let (_first_fixture, active) = PostgresFixture::start().await;
    let (second_fixture, observer) = PostgresFixture::start().await;
    observer
        .execute("CREATE SCHEMA catalog_source; CREATE TABLE catalog_source.widgets (id integer PRIMARY KEY)".into())
        .await
        .unwrap();
    active
        .execute("BEGIN; CREATE TEMP TABLE source_isolation (id integer); INSERT INTO source_isolation VALUES (42)".into())
        .await
        .unwrap();
    let initial_pid = active
        .execute("SELECT pg_backend_pid()".into())
        .await
        .unwrap();
    let initial_sessions = observer
        .execute("SELECT count(*) FROM pg_stat_activity WHERE application_name = 'BirdSQL'".into())
        .await
        .unwrap();
    let schema = DatabaseService::introspect_source(second_fixture.config.clone())
        .await
        .unwrap();
    assert!(schema.schemas.contains(&"catalog_source".into()));
    assert!(schema.tables.iter().any(|table| {
        table.schema == "catalog_source" && table.name == "widgets" && table.columns[0].primary_key
    }));
    let mut invalid = second_fixture.config.clone();
    invalid.database = "nonexistent_introspection_database".into();
    assert!(DatabaseService::introspect_source(invalid).await.is_err());
    assert_eq!(
        active.transaction_status().await.unwrap().state,
        "transaction"
    );
    let result = active
        .execute("SELECT id FROM source_isolation; SELECT pg_backend_pid()".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("42")]]);
    assert_eq!(result.statements[1].rows, initial_pid.statements[0].rows);
    for _ in 0..50 {
        let sessions = observer
            .execute(
                "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'BirdSQL'".into(),
            )
            .await
            .unwrap();
        if sessions.statements[0].rows == initial_sessions.statements[0].rows {
            active.execute("ROLLBACK".into()).await.unwrap();
            active.disconnect().await.unwrap();
            observer.disconnect().await.unwrap();
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("Source introspection leaked PostgreSQL sessions");
}

#[tokio::test]
async fn selected_object_refresh_tracks_only_that_relation_without_disturbing_active_work() {
    let (_first_fixture, active) = PostgresFixture::start().await;
    let (second_fixture, observer) = PostgresFixture::start().await;
    observer
        .execute("CREATE SCHEMA \"Catalog Space\"; CREATE TABLE \"Catalog Space\".\"Widget's Name\" (id bigint PRIMARY KEY); CREATE TABLE \"Catalog Space\".unrelated (other_id integer)".into())
        .await
        .unwrap();
    active
        .execute("BEGIN; CREATE TEMP TABLE selected_object_isolation (id integer); INSERT INTO selected_object_isolation VALUES (42)".into())
        .await
        .unwrap();
    let initial_pid = active
        .execute("SELECT pg_backend_pid()".into())
        .await
        .unwrap();
    let initial_sessions = observer
        .execute("SELECT count(*) FROM pg_stat_activity WHERE application_name = 'BirdSQL'".into())
        .await
        .unwrap();
    let config = second_fixture.config.clone();
    let initial = DatabaseService::introspect_table(
        config.clone(),
        "Catalog Space".into(),
        "Widget's Name".into(),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(initial.schema, "Catalog Space");
    assert_eq!(initial.name, "Widget's Name");
    assert_eq!(initial.columns.len(), 1);
    assert!(initial.columns[0].primary_key);
    observer
        .execute("ALTER TABLE \"Catalog Space\".\"Widget's Name\" ADD COLUMN description text NOT NULL DEFAULT 'fixture'; ALTER TABLE \"Catalog Space\".unrelated ADD COLUMN independent_column numeric".into())
        .await.unwrap();
    let changed = DatabaseService::introspect_table(
        config.clone(),
        "Catalog Space".into(),
        "Widget's Name".into(),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(changed.columns.len(), 2);
    assert_eq!(changed.columns[1].name, "description");
    assert_eq!(changed.columns[1].data_type, "text");
    assert!(!changed.columns[1].nullable);
    assert!(
        DatabaseService::introspect_table(
            config.clone(),
            "Catalog Space".into(),
            "Widget's Name' OR 1=1 --".into()
        )
        .await
        .unwrap()
        .is_none()
    );
    observer
        .execute("DROP TABLE \"Catalog Space\".\"Widget's Name\"".into())
        .await
        .unwrap();
    assert!(
        DatabaseService::introspect_table(
            config.clone(),
            "Catalog Space".into(),
            "Widget's Name".into()
        )
        .await
        .unwrap()
        .is_none()
    );
    let unrelated = DatabaseService::introspect_table(
        config.clone(),
        "Catalog Space".into(),
        "unrelated".into(),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(unrelated.name, "unrelated");
    assert_eq!(unrelated.columns.len(), 2);
    for invalid in [String::new(), "bad\0name".into(), "x".repeat(513)] {
        assert!(
            DatabaseService::introspect_table(config.clone(), "Catalog Space".into(), invalid)
                .await
                .is_err()
        );
    }
    assert_eq!(
        active.transaction_status().await.unwrap().state,
        "transaction"
    );
    let result = active
        .execute("SELECT id FROM selected_object_isolation; SELECT pg_backend_pid()".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("42")]]);
    assert_eq!(result.statements[1].rows, initial_pid.statements[0].rows);
    for _ in 0..50 {
        let sessions = observer
            .execute(
                "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'BirdSQL'".into(),
            )
            .await
            .unwrap();
        if sessions.statements[0].rows == initial_sessions.statements[0].rows {
            active.execute("ROLLBACK".into()).await.unwrap();
            active.disconnect().await.unwrap();
            observer.disconnect().await.unwrap();
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("Selected object introspection leaked PostgreSQL sessions");
}

#[tokio::test]
async fn introspects_relations_columns_keys_routines_and_session_search_path() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA inventory;
        CREATE TABLE inventory.products (id bigint PRIMARY KEY, name text NOT NULL, price numeric(12,2));
        CREATE VIEW inventory.product_names AS SELECT name FROM inventory.products;
        CREATE MATERIALIZED VIEW inventory.product_totals AS SELECT count(*) AS total FROM inventory.products;
        CREATE TABLE inventory.events (id bigint, created_on date) PARTITION BY RANGE (created_on);
        CREATE EXTENSION postgres_fdw;
        CREATE SERVER isolated_fixture FOREIGN DATA WRAPPER postgres_fdw OPTIONS (host '127.0.0.1');
        CREATE FOREIGN TABLE inventory.external_products (id integer) SERVER isolated_fixture;
        CREATE FUNCTION inventory.discount(amount numeric) RETURNS numeric LANGUAGE sql AS 'SELECT amount * 0.9';
        SET search_path TO inventory, public".to_owned()).await.unwrap();
    let schema = service.schema().await.unwrap();
    assert!(schema.schemas.contains(&"inventory".to_owned()));
    assert!(!schema.schemas.contains(&"pg_catalog".to_owned()));
    assert_eq!(schema.search_path, vec!["inventory", "public"]);
    let products = schema
        .tables
        .iter()
        .find(|table| table.name == "products")
        .unwrap();
    assert_eq!(products.kind, "table");
    assert_eq!(products.columns.len(), 3);
    assert_eq!(products.columns[0].name, "id");
    assert_eq!(products.columns[0].data_type, "bigint");
    assert!(products.columns[0].primary_key);
    assert!(!products.columns[0].nullable);
    assert_eq!(products.columns[2].data_type, "numeric(12,2)");
    assert!(products.columns[2].nullable);
    for (name, kind) in [
        ("product_names", "view"),
        ("product_totals", "materialized view"),
        ("events", "partitioned table"),
        ("external_products", "foreign table"),
    ] {
        assert_eq!(
            schema
                .tables
                .iter()
                .find(|table| table.name == name)
                .unwrap()
                .kind,
            kind
        );
    }
    let discount = schema
        .routines
        .iter()
        .find(|routine| routine.name == "discount")
        .unwrap();
    assert_eq!(discount.arguments, "amount numeric");
    assert_eq!(discount.return_type, "numeric");
    let serialized = serde_json::to_value(&schema).unwrap();
    assert!(serialized.get("searchPath").is_some());
    assert!(
        serialized["tables"][0]["columns"][0]
            .get("dataType")
            .is_some()
    );
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn preserves_duplicate_columns_and_multistatement_boundaries() {
    let (_fixture, service) = PostgresFixture::start().await;
    let result = service
        .execute(
            "SELECT 1 AS value, 2 AS value; SELECT 3 AS value WHERE false; SELECT 'ok' AS status"
                .to_owned(),
        )
        .await
        .unwrap();
    assert_eq!(result.statements.len(), 3);
    assert_eq!(
        result.statements[0]
            .columns
            .iter()
            .map(|column| column.name.as_str())
            .collect::<Vec<_>>(),
        vec!["value", "value"]
    );
    assert_eq!(
        result.statements[0].rows,
        vec![vec![json!("1"), json!("2")]]
    );
    assert!(result.statements[1].rows.is_empty());
    assert_eq!(result.statements[2].rows, vec![vec![json!("ok")]]);
    assert!(result.duration_ms >= 0.0);
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn streams_bounded_results_with_accurate_counts_and_truncation() {
    let (_fixture, service) = PostgresFixture::start().await;
    let result = service
        .execute("SELECT generate_series(1,5001); SELECT generate_series(1,5000)".to_owned())
        .await
        .unwrap();
    assert_eq!(result.statements[0].row_count, 5001);
    assert_eq!(result.statements[0].rows.len(), 5000);
    assert_eq!(result.statements[0].rows[4999], vec![json!("5000")]);
    assert!(result.statements[0].truncated);
    assert_eq!(result.statements[1].row_count, 5000);
    assert!(!result.statements[1].truncated);
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn retains_transactions_and_exposes_failed_transaction_state() {
    let (fixture, service) = PostgresFixture::start().await;
    service
        .execute("CREATE TABLE transaction_check (id integer)".to_owned())
        .await
        .unwrap();
    service.execute("BEGIN".to_owned()).await.unwrap();
    service
        .execute("INSERT INTO transaction_check VALUES (7)".to_owned())
        .await
        .unwrap();
    assert_eq!(
        service
            .execute("SELECT id FROM transaction_check".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("7")]]
    );
    let observer = DatabaseService::default();
    observer.connect(fixture.config.clone()).await.unwrap();
    assert!(
        observer
            .execute("SELECT id FROM transaction_check".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows
            .is_empty()
    );
    observer.disconnect().await.unwrap();
    assert_eq!(
        service
            .execute("SELECT unknown_column".to_owned())
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("42703")
    );
    assert_eq!(
        service
            .execute("SELECT 1".to_owned())
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("25P02")
    );
    service.execute("ROLLBACK".to_owned()).await.unwrap();
    assert!(
        service
            .execute("SELECT id FROM transaction_check".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows
            .is_empty()
    );
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn serializes_types_notices_and_structured_errors() {
    let (_fixture, service) = PostgresFixture::start().await;
    let result = service.execute("SELECT 9223372036854775807::bigint, decode('deadbeef','hex'), '{\"answer\":42}'::jsonb, NULL; DO $$ BEGIN RAISE NOTICE 'test notice'; END $$".to_owned()).await.unwrap();
    assert_eq!(
        result.statements[0].rows,
        vec![vec![
            json!("9223372036854775807"),
            json!("\\xdeadbeef"),
            json!("{\"answer\": 42}"),
            json!(null)
        ]]
    );
    assert_eq!(result.notices, vec!["test notice"]);
    serde_json::to_string(&result).unwrap();
    let error = service
        .execute("SELECT unknown_column".to_owned())
        .await
        .unwrap_err();
    assert_eq!(error.code.as_deref(), Some("42703"));
    assert_eq!(error.position, Some(8));
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn cancels_active_query_rejects_concurrent_operations_and_recovers() {
    let (fixture, service) = PostgresFixture::start().await;
    let execution = service.execute("SELECT pg_sleep(20)".to_owned());
    let cancel = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(
            service
                .execute("SELECT 2".to_owned())
                .await
                .unwrap_err()
                .message
                .contains("running query")
        );
        assert!(
            service
                .schema()
                .await
                .unwrap_err()
                .message
                .contains("running query")
        );
        assert!(
            service
                .disconnect()
                .await
                .unwrap_err()
                .message
                .contains("running query")
        );
        assert!(
            service
                .connect(fixture.config.clone())
                .await
                .unwrap_err()
                .message
                .contains("running query")
        );
        assert!(service.cancel().await.unwrap());
    };
    let (execution, ()) = tokio::join!(execution, cancel);
    assert_eq!(execution.unwrap_err().code.as_deref(), Some("57014"));
    assert_eq!(
        service
            .execute("SELECT 1".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("1")]]
    );
    assert!(!service.cancel().await.unwrap());
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn cancellation_preserves_failed_transaction_until_rollback() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("BEGIN".to_owned()).await.unwrap();
    let execution = service.execute("SELECT pg_sleep(20)".to_owned());
    let cancel = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(service.cancel().await.unwrap());
    };
    let (execution, ()) = tokio::join!(execution, cancel);
    assert_eq!(execution.unwrap_err().code.as_deref(), Some("57014"));
    assert_eq!(
        service
            .execute("SELECT 1".to_owned())
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("25P02")
    );
    service.execute("ROLLBACK".to_owned()).await.unwrap();
    assert!(service.execute("SELECT 1".to_owned()).await.is_ok());
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn rejects_invalid_inputs_retains_failed_reconnect_and_disconnects() {
    let (fixture, service) = PostgresFixture::start().await;
    let mut invalid = fixture.config.clone();
    invalid.port = 0;
    assert!(
        service
            .connect(invalid)
            .await
            .unwrap_err()
            .message
            .contains("Port")
    );
    let mut invalid = fixture.config.clone();
    invalid.host.clear();
    assert!(
        service
            .connect(invalid)
            .await
            .unwrap_err()
            .message
            .contains("host")
    );
    let mut unsupported_tls = fixture.config.clone();
    unsupported_tls.tls = TlsMode::Verify;
    assert!(service.connect(unsupported_tls).await.is_err());
    assert_eq!(
        service
            .execute("SELECT 42".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("42")]]
    );
    service.disconnect().await.unwrap();
    assert!(
        service
            .execute("SELECT 1".to_owned())
            .await
            .unwrap_err()
            .message
            .contains("Connect")
    );
    assert!(
        service
            .schema()
            .await
            .unwrap_err()
            .message
            .contains("Connect")
    );
}

#[tokio::test]
async fn imported_search_path_and_prefer_tls_work_on_plaintext_server() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA inventory; CREATE SCHEMA \"odd;schema\"; CREATE TABLE inventory.products (id integer)".to_owned()).await.unwrap();
    let mut config = fixture.config.clone();
    config.tls = TlsMode::Prefer;
    config.search_path = Some("\"odd;schema\", inventory, public".to_owned());
    service.connect(config).await.unwrap();
    assert_eq!(
        service.schema().await.unwrap().search_path,
        vec!["odd;schema", "inventory", "public"]
    );
    let result = service
        .execute("SELECT current_schema(); SELECT id FROM products".to_owned())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows, vec![vec![json!("odd;schema")]]);
    assert!(result.statements[1].rows.is_empty());
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn rejects_invalid_ca_files_without_replacing_working_connection() {
    let (fixture, service) = PostgresFixture::start().await;
    let directory = tempfile::tempdir().unwrap();
    let mut config = fixture.config.clone();
    config.tls = TlsMode::Prefer;
    config.ssl_root_cert = Some(
        directory
            .path()
            .join("missing.pem")
            .to_string_lossy()
            .into_owned(),
    );
    assert!(
        service
            .connect(config.clone())
            .await
            .unwrap_err()
            .message
            .contains("Cannot open")
    );
    config.ssl_root_cert = Some(directory.path().to_string_lossy().into_owned());
    assert!(
        service
            .connect(config.clone())
            .await
            .unwrap_err()
            .message
            .contains("regular file")
    );
    let invalid = directory.path().join("invalid.pem");
    std::fs::write(&invalid, "not a certificate").unwrap();
    config.ssl_root_cert = Some(invalid.to_string_lossy().into_owned());
    assert!(
        service
            .connect(config.clone())
            .await
            .unwrap_err()
            .message
            .contains("valid PEM or DER")
    );
    let oversized = directory.path().join("oversized.pem");
    std::fs::write(&oversized, vec![b'x'; 1_048_577]).unwrap();
    config.ssl_root_cert = Some(oversized.to_string_lossy().into_owned());
    assert!(
        service
            .connect(config)
            .await
            .unwrap_err()
            .message
            .contains("no larger than 1 MB")
    );
    assert_eq!(
        service
            .execute("SELECT 42".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("42")]]
    );
    service.disconnect().await.unwrap();
}

#[test]
fn connection_dto_preserves_existing_profiles_and_serializes_imported_settings() {
    let mut config: ConnectionConfig = serde_json::from_value(json!({
        "name": "Saved connection", "host": "localhost", "port": 5432, "database": "postgres",
        "user": "postgres", "password": "", "tls": "disable"
    }))
    .unwrap();
    assert!(config.search_path.is_none());
    assert!(config.ssl_root_cert.is_none());
    config.tls = TlsMode::VerifyCa;
    config.search_path = Some("inventory, public".to_owned());
    config.ssl_root_cert = Some("/test/root.pem".to_owned());
    let serialized = serde_json::to_value(config).unwrap();
    assert_eq!(serialized["tls"], "verifyca");
    assert_eq!(serialized["searchPath"], "inventory, public");
    assert_eq!(serialized["sslRootCert"], "/test/root.pem");
}

#[tokio::test]
async fn verify_ca_trusts_selected_certificate_while_verify_checks_hostname() {
    let (mut fixture, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    let certificate = fixture.enable_tls();
    let mut config = fixture.config.clone();
    config.tls = TlsMode::VerifyCa;
    config.ssl_root_cert = Some(certificate.to_string_lossy().into_owned());
    service.connect(config.clone()).await.unwrap();
    assert_eq!(
        service
            .execute("SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()".to_owned())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("t")]]
    );
    config.tls = TlsMode::Verify;
    assert!(service.connect(config.clone()).await.is_err());
    config.tls = TlsMode::VerifyCa;
    config.ssl_root_cert = None;
    assert!(service.connect(config.clone()).await.is_err());
    config.tls = TlsMode::Require;
    service.connect(config).await.unwrap();
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn imported_datagrip_profile_round_trips_into_a_working_postgres_connection() {
    let (fixture, setup) = PostgresFixture::start().await;
    setup.execute("CREATE SCHEMA imported_workspace; CREATE TABLE imported_workspace.products (id integer PRIMARY KEY, label text NOT NULL); INSERT INTO imported_workspace.products VALUES (1, 'Imported connection works')".to_owned()).await.unwrap();
    setup.disconnect().await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let source_path = directory.path().join("dataSources.xml");
    let password = "fixture-only-password-not-for-storage";
    let project = format!(
        "<project version=\"4\"><component name=\"DataSourceManagerImpl\"><data-source source=\"LOCAL\" name=\"Imported fixture\" uuid=\"owned-postgres\"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://{}:{}/{}?sslmode=prefer&amp;currentSchema=imported_workspace%2Cpublic&amp;password={password}</jdbc-url></data-source></component></project>",
        fixture.config.host, fixture.config.port, fixture.config.database,
    );
    let companion = format!(
        "<project version=\"4\"><component name=\"dataSourceStorageLocal\"><data-source uuid=\"owned-postgres\"><user-name>{}</user-name></data-source></component></project>",
        fixture.config.user,
    );
    std::fs::write(&source_path, project).unwrap();
    std::fs::write(directory.path().join("dataSources.local.xml"), companion).unwrap();
    let imported = import_file(&source_path).unwrap();
    assert_eq!(imported.sources.len(), 1);
    assert_eq!(imported.sources[0].config.user, fixture.config.user);
    assert_eq!(imported.sources[0].config.password, password);
    let profile_path = directory.path().join("profiles.json");
    let saved = save_profiles(&profile_path, imported.sources).unwrap();
    assert!(saved[0].config.password.is_empty());
    assert!(
        !std::fs::read_to_string(&profile_path)
            .unwrap()
            .contains(password)
    );
    let mut profiles = load_profiles(&profile_path).unwrap();
    assert_eq!(profiles.len(), 1);
    let profile = profiles.remove(0);
    assert_eq!(profile.id, "datagrip:owned-postgres");
    assert!(profile.requires_password);
    assert!(profile.config.password.is_empty());
    assert!(matches!(profile.config.tls, TlsMode::Prefer));
    assert_eq!(
        profile.config.search_path.as_deref(),
        Some("imported_workspace,public")
    );
    let service = DatabaseService::default();
    let connection = service.connect(profile.config).await.unwrap();
    assert_eq!(connection.name, "Imported fixture");
    assert_eq!(connection.user, fixture.config.user);
    let schema = service.schema().await.unwrap();
    assert_eq!(schema.search_path, vec!["imported_workspace", "public"]);
    let products = schema
        .tables
        .iter()
        .find(|table| table.schema == "imported_workspace" && table.name == "products")
        .unwrap();
    assert_eq!(
        products
            .columns
            .iter()
            .map(|column| column.name.as_str())
            .collect::<Vec<_>>(),
        vec!["id", "label"]
    );
    assert!(products.columns[0].primary_key);
    let result = service
        .execute("SELECT id, label FROM products ORDER BY id".to_owned())
        .await
        .unwrap();
    assert_eq!(
        result.statements[0].rows,
        vec![vec![json!("1"), json!("Imported connection works")]]
    );
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn project_windows_keep_connections_transactions_and_cancellation_independent() {
    let (fixture, _setup) = PostgresFixture::start().await;
    let windows = fieldwork_lib::windows::ProjectWindows::default();
    windows.bind("main", "development").unwrap();
    windows.bind("project-1", "analytics").unwrap();
    let first = windows.database("main").unwrap();
    let second = windows.database("project-1").unwrap();
    first.connect(fixture.config.clone()).await.unwrap();
    second.connect(fixture.config.clone()).await.unwrap();
    first.execute("BEGIN; CREATE TEMP TABLE first_window (id integer); INSERT INTO first_window VALUES (42);".into()).await.unwrap();
    assert!(
        second
            .execute("SELECT * FROM first_window;".into())
            .await
            .is_err()
    );
    let querying = first.clone();
    let slow = tokio::spawn(async move { querying.execute("SELECT pg_sleep(30);".into()).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    let result = second.execute("SELECT 7;".into()).await.unwrap();
    assert_eq!(result.statements[0].rows[0][0], json!("7"));
    first.cancel().await.unwrap();
    assert_eq!(
        slow.await.unwrap().unwrap_err().code.as_deref(),
        Some("57014")
    );
    first.execute("ROLLBACK;".into()).await.unwrap();
    first.disconnect().await.unwrap();
    windows.remove_window("main");
    assert_eq!(
        second.execute("SELECT 8;".into()).await.unwrap().statements[0].rows[0][0],
        json!("8")
    );
    second.disconnect().await.unwrap();
}

#[tokio::test]
async fn completion_catalog_preserves_composite_foreign_key_order_and_server_overloads() {
    let (_fixture, service) = PostgresFixture::start().await;
    service
        .execute(
            "CREATE SCHEMA \"Customer Space\";
            CREATE TABLE \"Customer Space\".customers (tenant integer, id integer, PRIMARY KEY (tenant, id));
            CREATE TABLE public.orders (customer_id integer, customer_tenant integer,
                FOREIGN KEY (customer_tenant, customer_id) REFERENCES \"Customer Space\".customers (tenant, id));
            CREATE FUNCTION public.customer_label(id integer) RETURNS text LANGUAGE sql AS 'SELECT id::text';
            CREATE FUNCTION public.customer_label(id text) RETURNS text LANGUAGE sql AS 'SELECT id';
            CREATE PROCEDURE public.refresh_orders() LANGUAGE sql AS 'SELECT 1';"
                .into(),
        )
        .await
        .unwrap();
    let schema = service.schema().await.unwrap();
    let foreign_key = schema
        .foreign_keys
        .iter()
        .find(|key| key.table == "orders")
        .unwrap();
    assert_eq!(foreign_key.schema, "public");
    assert_eq!(foreign_key.columns, ["customer_tenant", "customer_id"]);
    assert_eq!(foreign_key.referenced_schema, "Customer Space");
    assert_eq!(foreign_key.referenced_table, "customers");
    assert_eq!(foreign_key.referenced_columns, ["tenant", "id"]);
    let overloads: Vec<_> = schema
        .routines
        .iter()
        .filter(|routine| routine.schema == "public" && routine.name == "customer_label")
        .collect();
    assert_eq!(overloads.len(), 2);
    assert!(
        overloads
            .iter()
            .all(|routine| routine.kind.as_deref() == Some("function"))
    );
    assert!(
        schema
            .routines
            .iter()
            .any(|routine| routine.name == "refresh_orders"
                && routine.kind.as_deref() == Some("procedure"))
    );
    assert!(
        overloads
            .iter()
            .any(|routine| routine.arguments == "id integer")
    );
    assert!(
        overloads
            .iter()
            .any(|routine| routine.arguments == "id text")
    );
    assert!(schema.routines.iter().any(|routine| {
        routine.schema == "pg_catalog"
            && routine.name == "lower"
            && routine.arguments == "text"
            && routine.return_type == "text"
    }));
    assert!(
        schema
            .routines
            .iter()
            .any(|routine| { routine.schema == "pg_catalog" && routine.name == "row_number" })
    );
    service.execute("CREATE TYPE public.order_status AS ENUM ('pending', 'in progress', 'complete'); CREATE DOMAIN public.positive_total AS numeric CHECK (VALUE > 0)".into()).await.unwrap();
    let schema = service.schema().await.unwrap();
    let enum_type = schema
        .types
        .iter()
        .find(|data_type| data_type.name == "order_status")
        .unwrap();
    assert_eq!(enum_type.kind, "enum");
    assert_eq!(enum_type.values, ["pending", "in progress", "complete"]);
    assert!(
        schema
            .types
            .iter()
            .any(|data_type| data_type.name == "positive_total" && data_type.kind == "domain")
    );
    assert!(
        schema
            .types
            .iter()
            .any(|data_type| data_type.name == "int4" && data_type.schema == "pg_catalog")
    );
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn completion_catalog_excludes_inaccessible_schemas_and_non_executable_routines() {
    let (fixture, service) = PostgresFixture::start().await;
    service
        .execute(
            "CREATE ROLE completion_reader LOGIN;
            CREATE SCHEMA completion_private;
            CREATE TYPE completion_private.secret_status AS ENUM ('hidden');
            CREATE TYPE public.denied_type AS ENUM ('denied');
            REVOKE USAGE ON TYPE public.denied_type FROM PUBLIC;
            CREATE TABLE completion_private.customers (id integer PRIMARY KEY);
            CREATE TABLE public.visible_orders (customer_id integer REFERENCES completion_private.customers);
            CREATE FUNCTION public.hidden_completion() RETURNS integer LANGUAGE sql AS 'SELECT 1';
            REVOKE ALL ON FUNCTION public.hidden_completion() FROM PUBLIC;
            CREATE FUNCTION public.visible_completion() RETURNS integer LANGUAGE sql AS 'SELECT 1';"
                .into(),
        )
        .await
        .unwrap();
    let mut config = fixture.config.clone();
    config.user = "completion_reader".into();
    let schema = DatabaseService::introspect_source(config).await.unwrap();
    assert!(!schema.types.iter().any(
        |data_type| data_type.schema == "completion_private" || data_type.name == "denied_type"
    ));
    assert!(
        !schema
            .schemas
            .iter()
            .any(|name| name == "completion_private")
    );
    assert!(
        !schema
            .tables
            .iter()
            .any(|table| table.schema == "completion_private")
    );
    assert!(
        !schema
            .foreign_keys
            .iter()
            .any(|key| key.table == "visible_orders")
    );
    assert!(
        !schema
            .routines
            .iter()
            .any(|routine| routine.name == "hidden_completion")
    );
    assert!(
        schema
            .routines
            .iter()
            .any(|routine| routine.name == "visible_completion")
    );
    service.disconnect().await.unwrap();
}

#[test]
fn legacy_schema_cache_remains_readable_without_foreign_keys() {
    let schema: fieldwork_lib::database::SchemaInfo = serde_json::from_str(
        r#"{"schemas":["public"],"searchPath":["public"],"tables":[],"routines":[]}"#,
    )
    .unwrap();
    assert!(schema.foreign_keys.is_empty());
    assert!(schema.types.is_empty());
}
