mod support;

use support::PostgresFixture;
use taube_lib::database::{CatalogLoadRequest, CatalogRelation, DatabaseService, TlsMode};

#[tokio::test]
async fn large_catalog_loads_names_before_selected_columns_and_schema_details() {
    let (mut fixture, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    fixture.config.ssl_root_cert = Some(fixture.enable_tls().to_string_lossy().into_owned());
    fixture.config.tls = TlsMode::VerifyCa;
    service.connect(fixture.config.clone()).await.unwrap();
    service.execute("CREATE SCHEMA other; CREATE TYPE public.mood AS ENUM ('calm','busy'); CREATE TABLE public.parent(id integer PRIMARY KEY); CREATE TABLE public.child(id integer PRIMARY KEY, parent_id integer REFERENCES public.parent(id), mood public.mood); CREATE TABLE other.hidden(id integer); CREATE FUNCTION public.bird_label(integer) RETURNS text LANGUAGE SQL AS 'SELECT $1::text'; CREATE FUNCTION other.other_label(integer) RETURNS text LANGUAGE SQL AS 'SELECT $1::text'; DO $$BEGIN FOR n IN 1..120 LOOP EXECUTE format('CREATE TABLE public.catalog_%s (%s)', n, (SELECT string_agg(format('col_%s text', c), ',') FROM generate_series(1, 40) c)); END LOOP; END$$".into()).await.unwrap();
    let summary = service.catalog(CatalogLoadRequest::Summary).await.unwrap();
    assert_eq!(summary.tables.len(), 123);
    assert!(summary.tables.iter().all(|table| table.columns.is_empty()));
    assert!(summary.routines.is_empty());
    assert!(summary.types.is_empty());
    assert!(summary.foreign_keys.is_empty());
    assert!(!summary.catalog.as_ref().unwrap().complete);
    let summary_bytes = serde_json::to_vec(&summary).unwrap().len();
    let details = service
        .catalog(CatalogLoadRequest::Details {
            tables: vec![CatalogRelation {
                schema: "public".into(),
                name: "child".into(),
            }],
            schemas: vec!["public".into()],
        })
        .await
        .unwrap();
    assert_eq!(details.tables.len(), 1);
    assert_eq!(details.tables[0].columns.len(), 3);
    assert_eq!(details.foreign_keys.len(), 1);
    assert_eq!(details.foreign_keys[0].referenced_table, "parent");
    assert!(
        details
            .routines
            .iter()
            .any(|routine| routine.name == "bird_label")
    );
    assert!(
        details
            .routines
            .iter()
            .all(|routine| routine.schema == "public")
    );
    assert_eq!(
        details
            .types
            .iter()
            .find(|kind| kind.name == "mood")
            .unwrap()
            .values,
        ["calm", "busy"]
    );
    assert_eq!(
        details.catalog.as_ref().unwrap().loaded_tables,
        ["[\"public\",\"child\"]"]
    );
    let full = service.schema().await.unwrap();
    assert!(full.catalog.is_none());
    assert!(
        full.tables
            .iter()
            .find(|table| table.name == "catalog_100")
            .unwrap()
            .columns
            .len()
            == 40
    );
    assert!(serde_json::to_vec(&full).unwrap().len() > summary_bytes * 10);
    let independent = DatabaseService::introspect_catalog(
        fixture.config.clone(),
        CatalogLoadRequest::Details {
            tables: vec![CatalogRelation {
                schema: "public".into(),
                name: "catalog_100".into(),
            }],
            schemas: vec![],
        },
    )
    .await
    .unwrap();
    assert_eq!(independent.tables.len(), 1);
    assert_eq!(independent.tables[0].columns.len(), 40);
    assert!(independent.routines.is_empty());
    assert!(independent.types.is_empty());
    service
        .execute("DROP TABLE public.child".into())
        .await
        .unwrap();
    let dropped = service
        .catalog(CatalogLoadRequest::Details {
            tables: vec![CatalogRelation {
                schema: "public".into(),
                name: "child".into(),
            }],
            schemas: vec![],
        })
        .await
        .unwrap();
    assert!(dropped.tables.is_empty());
    assert_eq!(
        dropped.catalog.unwrap().loaded_tables,
        ["[\"public\",\"child\"]"]
    );
}

#[tokio::test]
async fn catalog_lock_timeout_drains_control_connection_without_changing_sql_transactions() {
    let (fixture, service) = PostgresFixture::start().await;
    service
        .execute("CREATE TABLE catalog_timeout(id integer PRIMARY KEY)".into())
        .await
        .unwrap();
    service
        .execute("BEGIN; INSERT INTO catalog_timeout VALUES(42)".into())
        .await
        .unwrap();
    let (locker, connection) = tokio_postgres::Config::new()
        .host(&fixture.config.host)
        .port(fixture.config.port)
        .user(&fixture.config.user)
        .dbname(&fixture.config.database)
        .connect(tokio_postgres::NoTls)
        .await
        .unwrap();
    let driver = tokio::spawn(connection);
    let request = || CatalogLoadRequest::Details {
        tables: vec![CatalogRelation {
            schema: "public".into(),
            name: "catalog_timeout".into(),
        }],
        schemas: vec![],
    };
    for failed in [false, true] {
        if failed {
            assert!(service.execute("SELECT 1/0".into()).await.is_err());
        }
        locker
            .batch_execute("BEGIN; LOCK TABLE pg_catalog.pg_attribute IN ACCESS EXCLUSIVE MODE")
            .await
            .unwrap();
        let started = std::time::Instant::now();
        let error = service.catalog(request()).await.unwrap_err();
        assert_eq!(error.code.as_deref(), Some("55P03"), "{}", error.message);
        assert!(started.elapsed() < std::time::Duration::from_secs(8));
        locker.batch_execute("ROLLBACK").await.unwrap();
        assert_eq!(
            service.transaction_status().await.unwrap().state,
            if failed { "failed" } else { "transaction" }
        );
        assert_eq!(
            service.catalog(request()).await.unwrap().tables[0]
                .columns
                .len(),
            1
        );
        if !failed {
            assert_eq!(
                service
                    .execute("SELECT id FROM catalog_timeout".into())
                    .await
                    .unwrap()
                    .statements[0]
                    .rows[0][0],
                serde_json::json!("42")
            );
        }
    }
    service.finish_transaction(false).await.unwrap();
    assert!(
        service
            .execute("SELECT id FROM catalog_timeout".into())
            .await
            .unwrap()
            .statements[0]
            .rows
            .is_empty()
    );
    driver.abort();
}

#[tokio::test]
async fn catalog_loads_during_aborted_transaction_and_ignores_search_path_shadowing() {
    let (_fixture, service) = PostgresFixture::start().await;
    service
        .execute(
            "CREATE SCHEMA user_shadow;
             CREATE OR REPLACE FUNCTION user_shadow.unnest(anyarray) RETURNS setof anyelement LANGUAGE sql AS $$ SELECT NULL::anyelement WHERE false $$;
             CREATE TABLE user_shadow.items(id integer PRIMARY KEY, label text);
             SET search_path TO user_shadow, public;"
                .into(),
        )
        .await
        .unwrap();
    assert!(service.execute("BEGIN; SELECT 1/0".into()).await.is_err());
    assert_eq!(service.transaction_status().await.unwrap().state, "failed");

    let summary = service.catalog(CatalogLoadRequest::Summary).await.unwrap();
    assert!(
        summary
            .tables
            .iter()
            .any(|t| t.schema == "user_shadow" && t.name == "items")
    );
    let full = service.catalog(CatalogLoadRequest::Full).await.unwrap();
    let table = full
        .tables
        .iter()
        .find(|t| t.schema == "user_shadow" && t.name == "items")
        .unwrap();
    assert_eq!(table.columns.len(), 2);
    service.finish_transaction(false).await.unwrap();
}

#[tokio::test]
async fn catalog_introspects_indexes_constraints_triggers_policies_partitions_and_sequences() {
    let (_fixture, service) = PostgresFixture::start().await;
    service
        .execute(
            "CREATE SEQUENCE public.order_seq START 100;
             CREATE TABLE public.orders (
               id integer PRIMARY KEY,
               amount numeric CHECK (amount >= 0),
               code text UNIQUE
             );
             CREATE INDEX idx_orders_amount ON public.orders (amount);
             CREATE FUNCTION public.touch_orders() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$;
             CREATE TRIGGER trg_orders_touch BEFORE INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.touch_orders();
             ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
             CREATE POLICY orders_select_all ON public.orders FOR SELECT USING (amount >= 0);
             CREATE TABLE public.events (id integer, created_at date) PARTITION BY RANGE (created_at);
             CREATE TABLE public.events_2026 PARTITION OF public.events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
             CREATE PUBLICATION taube_pub FOR ALL TABLES;"
                .into(),
        )
        .await
        .unwrap();

    let full = service.schema().await.unwrap();
    let orders = full.tables.iter().find(|t| t.name == "orders").unwrap();
    assert!(
        orders
            .indexes
            .iter()
            .any(|idx| idx.name == "idx_orders_amount")
    );
    assert!(orders.constraints.iter().any(|c| c.kind == "check"));
    assert!(
        orders
            .triggers
            .iter()
            .any(|t| t.name == "trg_orders_touch" && t.timing == "BEFORE")
    );
    assert!(
        orders
            .policies
            .iter()
            .any(|p| p.name == "orders_select_all" && p.command == "SELECT")
    );
    assert!(orders.total_bytes.is_some());

    let events = full.tables.iter().find(|t| t.name == "events").unwrap();
    assert!(events.partitions.iter().any(|p| p == "public.events_2026"));

    assert!(full.sequences.iter().any(|s| s.name == "order_seq"));
    assert!(!full.roles.is_empty());
    assert!(
        full.publications
            .iter()
            .any(|p| p.name == "taube_pub" && p.all_tables)
    );
}
