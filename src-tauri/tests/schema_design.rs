mod support;
use support::PostgresFixture;
use taube_lib::database::{DatabaseService, TlsMode};

#[tokio::test]
async fn generated_table_design_sql_roundtrips_fresh_catalog_without_touching_query_transactions() {
    let (mut fixture, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    fixture.enable_tls();
    fixture.config.tls = TlsMode::Require;
    service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE SCHEMA \"Design Target\"; CREATE TABLE \"Design Target\".parents(id integer PRIMARY KEY); CREATE TABLE \"Design Target\".items(id integer PRIMARY KEY,title text DEFAULT 'old',obsolete integer); INSERT INTO \"Design Target\".items(id,title) VALUES(1,'before')".into()).await.unwrap();
    let before = DatabaseService::schema_structure(fixture.config.clone(), "Design Target".into())
        .await
        .unwrap();
    assert_eq!(before.tables.len(), 2);
    assert_eq!(
        before.tables[0].columns[1].default_expression.as_deref(),
        Some("'old'::text")
    );
    service
        .execute(include_str!("../../tests/fixtures/schema-design.sql").into())
        .await
        .unwrap();
    let after = DatabaseService::schema_structure(fixture.config.clone(), "Design Target".into())
        .await
        .unwrap();
    let table = after
        .tables
        .iter()
        .find(|table| table.name == "items")
        .unwrap();
    assert_eq!(
        table
            .columns
            .iter()
            .map(|column| column.name.as_str())
            .collect::<Vec<_>>(),
        vec!["id", "title", "active", "parent_id"]
    );
    assert_eq!(table.columns[1].data_type, "character varying(100)");
    assert!(!table.columns[1].nullable);
    assert!(
        table.columns[1]
            .default_expression
            .as_deref()
            .unwrap()
            .contains("new")
    );
    assert!(
        table.indexes.iter().any(|index| index.name == "items_title"
            && index.supported
            && index.columns == ["title"])
    );
    let foreign = table
        .constraints
        .iter()
        .find(|constraint| constraint.name == "items_parent")
        .unwrap();
    assert_eq!(foreign.referenced_schema.as_deref(), Some("Design Target"));
    assert_eq!(foreign.columns, vec!["parent_id"]);
    assert_eq!(foreign.on_delete, "c");
    service
        .execute("BEGIN; UPDATE \"Design Target\".items SET title='pending' WHERE id=1".into())
        .await
        .unwrap();
    DatabaseService::schema_structure(fixture.config.clone(), "Design Target".into())
        .await
        .unwrap();
    assert_ne!(service.transaction_status().await.unwrap().state, "idle");
    service.execute("ROLLBACK".into()).await.unwrap();
    let rows = service
        .execute("SELECT title,active FROM \"Design Target\".items".into())
        .await
        .unwrap();
    assert_eq!(rows.statements[0].rows[0][0].as_str(), Some("before"));
}

#[tokio::test]
async fn catalog_preserves_identity_generated_quoted_names_and_marks_advanced_indexes() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA \"Odd ;🚀\"; CREATE TABLE \"Odd ;🚀\".\"Bird\"(id bigint GENERATED ALWAYS AS IDENTITY(START 7 INCREMENT 5),\"Note\" text DEFAULT 'a;b',doubled bigint GENERATED ALWAYS AS(id*2) STORED); CREATE INDEX expression_index ON \"Odd ;🚀\".\"Bird\" ((lower(\"Note\"))); CREATE INDEX partial_index ON \"Odd ;🚀\".\"Bird\" (id) WHERE id>0; CREATE INDEX descending_index ON \"Odd ;🚀\".\"Bird\" (id DESC); CREATE INDEX ordinary_index ON \"Odd ;🚀\".\"Bird\" (\"Note\"); CREATE VIEW \"Odd ;🚀\".bird_view AS SELECT id FROM \"Odd ;🚀\".\"Bird\"".into()).await.unwrap();
    let snapshot = DatabaseService::schema_structure(fixture.config.clone(), "Odd ;🚀".into())
        .await
        .unwrap();
    let bird = snapshot
        .tables
        .iter()
        .find(|table| table.name == "Bird")
        .unwrap();
    assert_eq!(bird.columns[0].identity, "a");
    assert!(
        bird.columns[0]
            .identity_options
            .as_deref()
            .unwrap()
            .contains("START WITH 7 INCREMENT BY 5")
    );
    assert_eq!(bird.columns[2].generated, "s");
    assert!(
        bird.indexes
            .iter()
            .filter(|index| index.name != "ordinary_index")
            .all(|index| !index.supported)
    );
    assert!(
        bird.indexes
            .iter()
            .find(|index| index.name == "ordinary_index")
            .unwrap()
            .supported
    );
    assert!(
        !snapshot
            .tables
            .iter()
            .find(|table| table.name == "bird_view")
            .unwrap()
            .warnings
            .is_empty()
    );
    assert!(
        DatabaseService::schema_structure(fixture.config.clone(), "missing".into())
            .await
            .is_err()
    );
    assert!(
        DatabaseService::schema_structure(fixture.config.clone(), "invalid\0schema".into())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn generated_comparison_creates_tables_before_keys_and_maps_foreign_key_targets() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA source; CREATE SCHEMA target; CREATE TABLE source.parents(id integer PRIMARY KEY); CREATE TABLE source.children(parent_id integer CONSTRAINT children_fk REFERENCES source.parents(id))".into()).await.unwrap();
    service
        .execute(include_str!("../../tests/fixtures/schema-comparison.sql").into())
        .await
        .unwrap();
    let source = DatabaseService::schema_structure(fixture.config.clone(), "source".into())
        .await
        .unwrap();
    let target = DatabaseService::schema_structure(fixture.config.clone(), "target".into())
        .await
        .unwrap();
    for (desired, actual) in source.tables.iter().zip(target.tables.iter()) {
        assert_eq!(desired.name, actual.name);
        assert_eq!(desired.columns.len(), actual.columns.len());
        for (desired, actual) in desired.columns.iter().zip(actual.columns.iter()) {
            assert_eq!(desired.name, actual.name);
            assert_eq!(desired.data_type, actual.data_type);
            assert_eq!(desired.nullable, actual.nullable);
        }
        assert_eq!(desired.constraints.len(), actual.constraints.len());
    }
    let foreign = &target.tables[0].constraints[0];
    assert_eq!(foreign.referenced_schema.as_deref(), Some("target"));
    assert_eq!(foreign.referenced_table.as_deref(), Some("parents"));
    service
        .execute(
            "INSERT INTO target.parents VALUES(1); INSERT INTO target.children VALUES(1)".into(),
        )
        .await
        .unwrap();
    assert!(
        service
            .execute("INSERT INTO target.children VALUES(2)".into())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn table_comparison_preserves_nulls_precision_and_session_isolation() {
    let (fixture, service) = PostgresFixture::start().await;
    service.connect(fixture.config.clone()).await.unwrap();
    service.execute(r#"CREATE TABLE "a""b" (id bigint PRIMARY KEY, label text, t timestamptz);
        INSERT INTO "a""b" VALUES (9007199254740993,NULL,'2025-01-02 04:00:00+02');
        CREATE TABLE large AS SELECT generate_series(1,5001) AS n; CREATE VIEW v AS SELECT * FROM large;"#.into()).await.unwrap();
    service
        .execute(r#"BEGIN; UPDATE "a""b" SET label='draft'"#.into())
        .await
        .unwrap();
    let load = |name: &str| {
        DatabaseService::table_comparison_rows(fixture.config.clone(), "public".into(), name.into())
    };
    let result = load("a\"b").await.unwrap();
    assert_eq!(
        result.rows[0],
        vec![
            serde_json::json!("9007199254740993"),
            serde_json::Value::Null,
            serde_json::json!("2025-01-02 02:00:00+00")
        ]
    );
    for bad in ["missing", "v", "", "large; SELECT 1", "large\0"] {
        assert!(load(bad).await.is_err());
    }
    assert!(load("large").await.unwrap_err().message.contains("5,000"));
    let pending = service
        .execute(r#"SELECT label FROM "a""b""#.into())
        .await
        .unwrap();
    assert_eq!(pending.statements[0].rows[0][0], "draft");
    service.execute("ROLLBACK".into()).await.unwrap();
}
