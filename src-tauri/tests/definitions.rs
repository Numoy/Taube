mod support;
use fieldwork_lib::database::{DatabaseService, TlsMode};
use fieldwork_lib::definitions::{ObjectDefinition, ObjectDefinitionTarget, ObjectKind};
use support::PostgresFixture;
fn target(kind: ObjectKind, schema: &str, name: &str) -> ObjectDefinitionTarget {
    ObjectDefinitionTarget {
        kind,
        schema: schema.into(),
        name: name.into(),
        table: None,
        arguments: None,
        routine_kind: None,
    }
}
fn utf16(sql: &str, from: usize, to: usize) -> String {
    String::from_utf16(&sql.encode_utf16().collect::<Vec<_>>()[from..to]).unwrap()
}
fn declaration(source: &ObjectDefinition) -> String {
    let range = source.range.as_ref().unwrap();
    utf16(&source.sql, range.from, range.to)
}
#[tokio::test]
async fn table_source_roundtrips_actual_columns_constraints_indexes_identity_and_comments() {
    let (mut fixture, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    fixture.enable_tls();
    fixture.config.tls = TlsMode::Require;
    service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE SCHEMA \"DDL Source\"; CREATE TABLE \"DDL Source\".parents(id integer PRIMARY KEY); CREATE TABLE \"DDL Source\".birds(id bigint GENERATED ALWAYS AS IDENTITY(START 7 INCREMENT 5) PRIMARY KEY, parent_id integer REFERENCES \"DDL Source\".parents(id), \"Title🚀\" text DEFAULT 'bird''s song' NOT NULL, doubled bigint GENERATED ALWAYS AS(id*2) STORED, CONSTRAINT positive CHECK(id>0)); CREATE INDEX bird_title ON \"DDL Source\".birds(\"Title🚀\"); COMMENT ON TABLE \"DDL Source\".birds IS 'owner''s birds'; COMMENT ON COLUMN \"DDL Source\".birds.\"Title🚀\" IS 'SQL; DROP TABLE birds;'; CREATE SCHEMA copied; CREATE TABLE copied.parents(id integer PRIMARY KEY)".into()).await.unwrap();
    let object = target(ObjectKind::Table, "DDL Source", "birds");
    let source = DatabaseService::object_definition(fixture.config.clone(), object)
        .await
        .unwrap();
    assert_eq!(source.origin, "catalog");
    assert_eq!(declaration(&source), "\"birds\"");
    assert_eq!(
        source
            .declarations
            .iter()
            .filter(|item| item.target.kind == ObjectKind::Column)
            .count(),
        4
    );
    assert!(source.sql.contains("INCREMENT BY 5"));
    assert!(source.sql.contains("GENERATED ALWAYS AS ("));
    assert!(source.sql.contains("CONSTRAINT \"positive\""));
    assert!(source.sql.contains("CREATE INDEX bird_title"));
    assert!(source.sql.contains("owner''s birds"));
    assert!(!source.warnings.is_empty());
    service
        .execute(source.sql.replace("\"DDL Source\".", "\"copied\"."))
        .await
        .unwrap();
    service
        .execute("INSERT INTO copied.birds DEFAULT VALUES".into())
        .await
        .unwrap();
    let result = service
        .execute("SELECT id,doubled,\"Title🚀\" FROM copied.birds".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows[0][0].as_str(), Some("7"));
    assert_eq!(result.statements[0].rows[0][1].as_str(), Some("14"));
    let mut column = target(ObjectKind::Column, "DDL Source", "Title🚀");
    column.table = Some("birds".into());
    let source = DatabaseService::object_definition(fixture.config.clone(), column)
        .await
        .unwrap();
    assert_eq!(declaration(&source), "\"Title🚀\"");
    service
        .execute("BEGIN; INSERT INTO copied.birds DEFAULT VALUES".into())
        .await
        .unwrap();
    DatabaseService::object_definition(
        fixture.config.clone(),
        target(ObjectKind::Table, "DDL Source", "birds"),
    )
    .await
    .unwrap();
    assert_ne!(service.transaction_status().await.unwrap().state, "idle");
    service.execute("ROLLBACK".into()).await.unwrap();
}
#[tokio::test]
async fn server_sources_preserve_views_materialized_views_and_exact_quoted_routine_overloads() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA \"DDL Source\"; CREATE TABLE \"DDL Source\".birds(id integer,note text); CREATE VIEW \"DDL Source\".bird_names AS SELECT id,note FROM \"DDL Source\".birds; CREATE MATERIALIZED VIEW \"DDL Source\".bird_cache AS SELECT id FROM \"DDL Source\".birds; CREATE FUNCTION \"DDL Source\".\"find.(bird🚀)\"(value integer) RETURNS integer LANGUAGE SQL IMMUTABLE RETURN value+1; CREATE FUNCTION \"DDL Source\".\"find.(bird🚀)\"(value text) RETURNS text LANGUAGE SQL RETURN value; CREATE PROCEDURE \"DDL Source\".refresh_birds(value integer) LANGUAGE SQL AS 'SELECT 1'; COMMENT ON FUNCTION \"DDL Source\".\"find.(bird🚀)\"(integer) IS 'exact overload'; CREATE SCHEMA copied; CREATE TABLE copied.birds(id integer,note text)".into()).await.unwrap();
    for name in ["bird_names", "bird_cache"] {
        let source = DatabaseService::object_definition(
            fixture.config.clone(),
            target(ObjectKind::Table, "DDL Source", name),
        )
        .await
        .unwrap();
        assert_eq!(source.origin, "server");
        assert!(source.sql.contains("SELECT"));
        assert!(
            source
                .declarations
                .iter()
                .any(|item| item.target.kind == ObjectKind::Column && item.target.name == "id")
        );
        service
            .execute(source.sql.replace("\"DDL Source\".", "\"copied\"."))
            .await
            .unwrap();
    }
    let schema = service.schema().await.unwrap();
    let routines = schema
        .routines
        .iter()
        .filter(|routine| routine.schema == "DDL Source")
        .collect::<Vec<_>>();
    assert_eq!(routines.len(), 3);
    for routine in routines {
        let mut object = target(ObjectKind::Routine, &routine.schema, &routine.name);
        object.arguments = Some(routine.arguments.clone());
        object.routine_kind = routine.kind.clone();
        let source = DatabaseService::object_definition(fixture.config.clone(), object)
            .await
            .unwrap();
        assert_eq!(source.origin, "server");
        assert_eq!(
            declaration(&source),
            if routine.name == "refresh_birds" {
                "refresh_birds"
            } else {
                "\"find.(bird🚀)\""
            }
        );
        assert!(source.sql.contains("CREATE OR REPLACE"));
        service
            .execute(source.sql.replace("\"DDL Source\".", "\"copied\"."))
            .await
            .unwrap();
    }
    let mut wrong = target(ObjectKind::Routine, "DDL Source", "find.(bird🚀)");
    wrong.arguments = Some("value boolean".into());
    assert_eq!(
        DatabaseService::object_definition(fixture.config.clone(), wrong)
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("OBJECT_NOT_FOUND")
    );
}
#[tokio::test]
async fn catalog_type_sources_roundtrip_enum_domain_composite_and_range() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA \"DDL Source\"; CREATE TYPE \"DDL Source\".bird_status AS ENUM('ready','bird''s nest'); CREATE DOMAIN \"DDL Source\".positive AS integer DEFAULT 1 CONSTRAINT positive_required NOT NULL CONSTRAINT positive_value CHECK(VALUE>0); CREATE TYPE \"DDL Source\".bird_pair AS(id integer,note text); CREATE TYPE \"DDL Source\".bird_span AS RANGE(SUBTYPE=integer); CREATE SCHEMA copied".into()).await.unwrap();
    for name in ["bird_status", "positive", "bird_pair", "bird_span"] {
        let source = DatabaseService::object_definition(
            fixture.config.clone(),
            target(ObjectKind::Type, "DDL Source", name),
        )
        .await
        .unwrap();
        assert_eq!(source.origin, "catalog");
        assert_eq!(declaration(&source), format!("\"{name}\""));
        if name == "positive" {
            assert_eq!(source.sql.matches("NOT NULL").count(), 1);
        }
        if name == "bird_pair" {
            assert_eq!(source.declarations.len(), 3);
        }
        service
            .execute(source.sql.replace("\"DDL Source\".", "\"copied\"."))
            .await
            .unwrap();
    }
    let domains = service.execute(
        "SELECT t.typnotnull, (SELECT string_agg(c.conname::text, ',' ORDER BY c.conname) FROM pg_catalog.pg_constraint c WHERE c.contypid=t.oid) FROM pg_catalog.pg_type t WHERE t.oid IN ('\"DDL Source\".positive'::regtype, 'copied.positive'::regtype)".into(),
    ).await.unwrap();
    let rows = &domains.statements[0].rows;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0], rows[1]);
    let mut column = target(ObjectKind::Column, "DDL Source", "note");
    column.table = Some("bird_pair".into());
    let source = DatabaseService::object_definition(fixture.config.clone(), column)
        .await
        .unwrap();
    assert_eq!(declaration(&source), "\"note\"");
    assert!(source.sql.contains("CREATE TYPE"));
    assert_eq!(
        DatabaseService::object_definition(
            fixture.config.clone(),
            target(ObjectKind::Type, "pg_catalog", "int4")
        )
        .await
        .unwrap_err()
        .code
        .as_deref(),
        Some("DEFINITION_UNSUPPORTED")
    );
}
#[tokio::test]
async fn catalog_dependencies_report_views_foreign_keys_routine_defaults_and_typed_columns_without_changing_rows()
 {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TYPE bird_status AS ENUM('ready'); CREATE TABLE parents(id integer PRIMARY KEY,status bird_status); CREATE TABLE children(id integer PRIMARY KEY,parent_id integer REFERENCES parents(id)); CREATE VIEW parent_ids AS SELECT id FROM parents; CREATE FUNCTION add_bird(value integer) RETURNS integer LANGUAGE SQL IMMUTABLE RETURN value+1; CREATE TABLE calculations(id integer DEFAULT add_bird(1)); CREATE FUNCTION max_parent() RETURNS integer LANGUAGE SQL RETURN(SELECT max(id) FROM parents)".into()).await.unwrap();
    let usages = DatabaseService::object_usages(
        fixture.config.clone(),
        target(ObjectKind::Table, "public", "parents"),
    )
    .await
    .unwrap();
    assert!(
        usages
            .entries
            .iter()
            .any(|entry| entry.target.name == "parent_ids")
    );
    assert!(
        usages
            .entries
            .iter()
            .any(|entry| entry.target.name == "children")
    );
    assert!(
        usages.entries.iter().any(
            |entry| entry.target.kind == ObjectKind::Column && entry.target.name == "parent_id"
        )
    );
    assert!(
        usages
            .entries
            .iter()
            .any(|entry| entry.target.kind == ObjectKind::Routine
                && entry.target.name == "max_parent")
    );
    assert!(!usages.warnings.is_empty());
    assert!(usages.entries.iter().enumerate().all(|(at, entry)| {
        usages
            .entries
            .iter()
            .take(at)
            .all(|prior| prior.target != entry.target)
    }));
    let usages = DatabaseService::object_usages(
        fixture.config.clone(),
        target(ObjectKind::Type, "public", "bird_status"),
    )
    .await
    .unwrap();
    assert!(
        usages
            .entries
            .iter()
            .any(|entry| entry.target.kind == ObjectKind::Column && entry.target.name == "status")
    );
    let schema = service.schema().await.unwrap();
    let routine = schema
        .routines
        .iter()
        .find(|routine| routine.name == "add_bird")
        .unwrap();
    let mut object = target(ObjectKind::Routine, "public", "add_bird");
    object.arguments = Some(routine.arguments.clone());
    let usages = DatabaseService::object_usages(fixture.config.clone(), object)
        .await
        .unwrap();
    assert!(
        usages
            .entries
            .iter()
            .any(|entry| entry.target.kind == ObjectKind::Column
                && entry.target.name == "id"
                && entry.target.table.as_deref() == Some("calculations"))
    );
    let mut column = target(ObjectKind::Column, "public", "id");
    column.table = Some("parents".into());
    let usages = DatabaseService::object_usages(fixture.config.clone(), column)
        .await
        .unwrap();
    assert!(
        usages
            .entries
            .iter()
            .any(|entry| entry.target.name == "parent_ids")
    );
    assert!(
        usages
            .entries
            .iter()
            .any(|entry| entry.target.name == "parent_id")
    );
    let rows = service
        .execute("SELECT count(*) FROM parents".into())
        .await
        .unwrap();
    assert_eq!(rows.statements[0].rows[0][0].as_str(), Some("0"));
}
#[tokio::test]
async fn target_validation_and_catalog_parameters_never_execute_identifier_text() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE birds(id integer); CREATE SCHEMA private; CREATE TABLE private.hidden(id integer); CREATE ROLE ddl_reader LOGIN; REVOKE ALL ON SCHEMA private FROM PUBLIC".into()).await.unwrap();
    let malicious = target(ObjectKind::Table, "public", "birds'; DROP TABLE birds; --");
    assert_eq!(
        DatabaseService::object_definition(fixture.config.clone(), malicious)
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("OBJECT_NOT_FOUND")
    );
    let mut reader = fixture.config.clone();
    reader.user = "ddl_reader".into();
    assert_eq!(
        DatabaseService::object_definition(reader, target(ObjectKind::Table, "private", "hidden"))
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("OBJECT_NOT_FOUND")
    );
    let invalid = target(ObjectKind::Routine, "public", "birds");
    assert_eq!(
        DatabaseService::object_definition(fixture.config.clone(), invalid)
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("INVALID_OBJECT")
    );
    service.execute("SELECT * FROM birds".into()).await.unwrap();
}

#[tokio::test]
async fn partition_and_inheritance_sources_preserve_parent_relationships() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA source; CREATE TABLE source.ranges(id integer NOT NULL,note text) PARTITION BY RANGE(id); CREATE TABLE source.first_range PARTITION OF source.ranges FOR VALUES FROM(0) TO(10); CREATE TABLE source.base(id integer NOT NULL); CREATE TABLE source.child(note text) INHERITS(source.base); CREATE SCHEMA copied".into()).await.unwrap();
    for name in ["ranges", "first_range", "base", "child"] {
        let source = DatabaseService::object_definition(
            fixture.config.clone(),
            target(ObjectKind::Table, "source", name),
        )
        .await
        .unwrap();
        let sql = source.sql.replace("\"source\".", "\"copied\".");
        service.execute(sql).await.unwrap();
    }
    let result = service.execute("INSERT INTO copied.ranges VALUES(2,'partition'); SELECT tableoid::regclass::text FROM copied.ranges".into()).await.unwrap();
    assert_eq!(
        result.statements.last().unwrap().rows[0][0].as_str(),
        Some("copied.first_range")
    );
    let schema = service.schema().await.unwrap();
    assert_eq!(
        schema
            .tables
            .iter()
            .find(|table| table.schema == "copied" && table.name == "child")
            .unwrap()
            .columns
            .len(),
        2
    );
}

#[tokio::test]
async fn routine_custom_type_signatures_resolve_under_effective_and_canonical_search_paths() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA audit; CREATE TYPE public.status AS ENUM('ready'); CREATE TYPE audit.status AS ENUM('ready'); CREATE DOMAIN public.status_domain AS public.status; CREATE TYPE public.bird_pair AS(id integer); CREATE FUNCTION public.echo_status(value public.status) RETURNS text LANGUAGE SQL RETURN 'public'; CREATE FUNCTION public.echo_status(value audit.status) RETURNS text LANGUAGE SQL RETURN 'audit'; CREATE FUNCTION public.echo_domain(value public.status_domain) RETURNS text LANGUAGE SQL RETURN value::text; CREATE FUNCTION public.echo_pair(value public.bird_pair) RETURNS integer LANGUAGE SQL RETURN (value).id; CREATE VIEW public.public_status AS SELECT public.echo_status('ready'::public.status); CREATE VIEW public.audit_status AS SELECT public.echo_status('ready'::audit.status); CREATE VIEW public.domain_status AS SELECT public.echo_domain('ready'::public.status_domain); CREATE VIEW public.pair_id AS SELECT public.echo_pair(ROW(1)::public.bird_pair)".into()).await.unwrap();
    for path in ["public,audit", "audit,public", "pg_catalog"] {
        let mut config = fixture.config.clone();
        config.search_path = Some(path.into());
        let schema = DatabaseService::introspect_source(config.clone())
            .await
            .unwrap();
        for routine in schema
            .routines
            .iter()
            .filter(|routine| routine.schema == "public" && routine.name.starts_with("echo_"))
        {
            let mut object = target(ObjectKind::Routine, "public", &routine.name);
            object.arguments = Some(routine.arguments.clone());
            let definition = DatabaseService::object_definition(config.clone(), object.clone())
                .await
                .unwrap();
            assert!(definition.sql.contains("CREATE OR REPLACE FUNCTION"));
            let usages = DatabaseService::object_usages(config.clone(), object)
                .await
                .unwrap();
            let expected = if routine.name == "echo_status" {
                if routine.arguments.contains("audit.status")
                    || path == "audit,public" && !routine.arguments.contains("public.status")
                {
                    "audit_status"
                } else {
                    "public_status"
                }
            } else if routine.name == "echo_domain" {
                "domain_status"
            } else {
                "pair_id"
            };
            assert!(
                usages
                    .entries
                    .iter()
                    .any(|entry| entry.target.kind == ObjectKind::Table
                        && entry.target.name == expected),
                "{} {} under {path}: {:?}",
                routine.name,
                routine.arguments,
                usages.entries
            );
        }
    }
    let mut object = target(ObjectKind::Routine, "public", "echo_status");
    object.arguments = Some("value public.status".into());
    DatabaseService::object_definition(fixture.config.clone(), object.clone())
        .await
        .unwrap();
    let usages = DatabaseService::object_usages(fixture.config.clone(), object)
        .await
        .unwrap();
    assert!(
        usages
            .entries
            .iter()
            .any(|entry| entry.target.name == "public_status")
    );
}
