use super::support::PostgresFixture;
use serde_json::json;
use std::time::Duration;
use taube_lib::database::{CatalogLoadRequest, CatalogRelation, DatabaseService, TableInfo};

#[tokio::test]
async fn abandoning_a_catalog_refresh_releases_its_transaction_and_preserves_unsaved_sql() {
    let (_fixture, service) = PostgresFixture::start().await;
    service
        .execute("CREATE TABLE draft(id integer PRIMARY KEY)".into())
        .await
        .unwrap();
    service
        .execute("BEGIN; INSERT INTO draft VALUES (1)".into())
        .await
        .unwrap();
    {
        let mut refresh = Box::pin(service.catalog(CatalogLoadRequest::Summary));
        assert!(futures_util::poll!(&mut refresh).is_pending());
    }
    let status = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match service.transaction_status().await {
                Err(error) if error.message.contains("schema refresh") => {
                    tokio::task::yield_now().await
                }
                status => break status.unwrap(),
            }
        }
    })
    .await
    .expect("canceled catalog refresh must release the session");
    assert_eq!(status.state, "transaction");
    let observed = service.execute(
        "SELECT count(*)::text, (SELECT state FROM pg_stat_activity WHERE application_name = 'Taube' AND pid <> pg_backend_pid()) FROM draft".into()
    ).await.unwrap();
    assert_eq!(
        observed.statements[0].rows,
        vec![vec![json!("1"), json!("idle")]]
    );
    service.finish_transaction(false).await.unwrap();
    let catalog = service.catalog(CatalogLoadRequest::Summary).await.unwrap();
    assert!(catalog.tables.iter().any(|table| table.name == "draft"));
    let rows = service
        .execute("SELECT id FROM draft".into())
        .await
        .unwrap();
    assert!(rows.statements[0].rows.is_empty());
}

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
        .execute("SELECT count(*) FROM pg_stat_activity WHERE application_name = 'Taube'".into())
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
                "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'Taube'".into(),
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
    let schema: taube_lib::database::SchemaInfo = serde_json::from_str(
        r#"{"schemas":["public"],"searchPath":["public"],"tables":[],"routines":[]}"#,
    )
    .unwrap();
    assert!(schema.foreign_keys.is_empty());
    assert!(schema.types.is_empty());
    assert!(schema.extensions.is_empty());
}

#[tokio::test]
async fn catalog_reports_installed_extensions_and_arbitrary_query_column_types() {
    let (fixture, service) = PostgresFixture::start().await;
    let connection_id = service
        .connect(fixture.config.clone())
        .await
        .unwrap()
        .session_id;
    let summary = service.catalog(CatalogLoadRequest::Summary).await.unwrap();
    assert!(
        summary
            .extensions
            .iter()
            .any(|extension| extension.name == "plpgsql"),
        "{:?}",
        summary.extensions
    );
    let full = service.schema().await.unwrap();
    assert!(
        full.extensions
            .iter()
            .any(|extension| extension.name == "plpgsql")
    );
    service
        .execute(
            "CREATE TABLE typed_items (id integer, label character varying(32), created_at timestamptz);
             INSERT INTO typed_items VALUES (1, 'alpha', NOW());"
                .into(),
        )
        .await
        .unwrap();
    let queried = service
        .execute("SELECT label, id + 1 AS next_id, created_at FROM typed_items".into())
        .await
        .unwrap();
    let columns = &queried.statements[0].columns;
    assert_eq!(columns.len(), 3);
    assert_eq!(
        columns[0].data_type.as_deref(),
        Some("character varying(32)")
    );
    assert_eq!(columns[1].data_type.as_deref(), Some("integer"));
    assert_eq!(
        columns[2].data_type.as_deref(),
        Some("timestamp with time zone")
    );

    assert!(
        service
            .transform_postgis_geometries(&connection_id, vec![], 4326)
            .await
            .is_err()
    );
    assert!(
        service
            .transform_postgis_geometries(&connection_id, vec!["SRID=4326;POINT(0 0)".into()], 0)
            .await
            .is_err()
    );
    assert!(
        service
            .transform_postgis_geometries(&connection_id, vec!["bad\0byte".into()], 4326)
            .await
            .is_err()
    );
    assert!(
        service
            .transform_postgis_geometries(&connection_id,vec!["SRID=3857;POINT(0 0)".into()], 4326,)
            .await
            .is_err()
    );

    let mut pg_config = tokio_postgres::Config::new();
    pg_config
        .host(&fixture.config.host)
        .port(fixture.config.port)
        .user(&fixture.config.user)
        .dbname(&fixture.config.database);
    let (client, connection) = pg_config.connect(tokio_postgres::NoTls).await.unwrap();
    let connection_task = tokio::spawn(connection);
    client
        .batch_execute(
            "CREATE SCHEMA postgis_stub;
             CREATE FUNCTION postgis_stub.st_geomfromewkb(raw bytea) RETURNS text
             LANGUAGE sql AS $$ SELECT 'wkb:' || pg_catalog.encode(raw, 'hex') $$;
             CREATE FUNCTION postgis_stub.st_geomfromewkt(raw text) RETURNS text
             LANGUAGE sql AS $$ SELECT CASE WHEN raw LIKE 'SRID=0;%' THEN 'srid0:' || raw ELSE 'wkt:' || raw END $$;
             CREATE FUNCTION postgis_stub.st_srid(geom text) RETURNS integer
             LANGUAGE sql AS $$ SELECT CASE WHEN geom LIKE 'srid0:%' THEN 0 ELSE 3857 END $$;
             CREATE FUNCTION postgis_stub.st_transform(geom text, target integer) RETURNS text
             LANGUAGE sql AS $$ SELECT geom || '->' || target::text $$;
             CREATE FUNCTION postgis_stub.st_asewkb(geom text) RETURNS bytea
             LANGUAGE sql AS $$ SELECT pg_catalog.convert_to(geom, 'UTF8') $$;",
        )
        .await
        .unwrap();
    let transformed = taube_lib::extensions::postgis::transform_geometries_in_schema(
        &client,
        "postgis_stub",
        &[
            "0101000020110F000000000000000000000000000000000000".into(),
            "SRID=3857;POINT(0 0)".into(),
            "SRID=0;POINT(0 0)".into(),
            "not-a-geometry".into(),
        ],
        4326,
    )
    .await
    .unwrap();
    assert_eq!(transformed.len(), 4);
    assert!(transformed[0].as_deref().is_some());
    assert!(transformed[1].as_deref().is_some());
    assert_eq!(transformed[2], None);
    assert_eq!(transformed[3], None);
    drop(client);
    connection_task.abort();

    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn pgvector_types_and_nearest_neighbor_queries_use_the_extension_namespace() {
    let Some(binaries) = std::env::var_os("TAUBE_PGVECTOR_BIN") else {
        return;
    };
    let (_fixture, service) = PostgresFixture::start_with_bin(binaries.into()).await;
    service.execute(r#"CREATE SCHEMA "Vector Ext";
        CREATE EXTENSION vector WITH SCHEMA "Vector Ext";
        CREATE TABLE documents(id int, embedding "Vector Ext".vector(2), half "Vector Ext".halfvec(2), sparse "Vector Ext".sparsevec(2));
        INSERT INTO documents VALUES (1,'[1,0]','[1,0]','{1:1}/2'),(2,'[0,1]','[0,1]','{2:1}/2');"#.into()).await.unwrap();
    let schema = service.schema().await.unwrap();
    assert!(
        schema
            .extensions
            .iter()
            .any(|e| e.name == "vector" && e.schema == "Vector Ext")
    );
    let computed = service
        .execute(r#"SELECT '[1,2]'::"Vector Ext".vector AS embedding"#.into())
        .await
        .unwrap();
    assert_eq!(
        computed.statements[0].columns[0].data_type.as_deref(),
        Some(r#""Vector Ext".vector"#)
    );
    for (field, kind, parameter) in [
        ("embedding", "vector", "[1,0]"),
        ("half", "halfvec", "[1,0]"),
        ("sparse", "sparsevec", "{1:1}/2"),
    ] {
        for operator in ["<=>", "<->", "<#>"] {
            let distance =
                format!(r#"item."{field}" OPERATOR("Vector Ext".{operator}) '{parameter}'"#);
            let result=service.execute(format!("SELECT item.*, {distance} AS score FROM public.documents AS item WHERE item.{field} IS NOT NULL ORDER BY {distance} LIMIT 20")).await.unwrap();
            let statement = &result.statements[0];
            assert_eq!(statement.rows[0][0], "1");
            assert_eq!(statement.rows[1][0], "2");
            let column = statement.columns.iter().find(|c| c.name == field).unwrap();
            assert!(column.data_type.as_deref().unwrap().contains(kind));
        }
    }
}
