mod support;

use serde_json::{Value, json};
use support::PostgresFixture;
use taube_lib::database::{DatabaseService, TlsMode};
use taube_lib::grid::{GridDirection, GridFilter, GridFilterOperator, GridSort};
use taube_lib::result_export::{ExportFormat, ExportScope, ResultExportRequest};

fn filter(
    column: usize,
    operator: GridFilterOperator,
    value: Option<&str>,
    upper: Option<&str>,
) -> GridFilter {
    GridFilter {
        column,
        operator,
        value: value.map(str::to_owned),
        upper: upper.map(str::to_owned),
    }
}

fn request(token: &str, format: ExportFormat) -> ResultExportRequest {
    ResultExportRequest {
        export_id: "synthetic-export".into(),
        format,
        scope: ExportScope::All,
        token: Some(token.into()),
        columns: None,
        rows: None,
        geometry_column: None,
        table_name: None,
    }
}

#[tokio::test]
async fn server_filters_compose_with_counts_sorts_pages_and_restored_recipes() {
    let (mut fixture, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    fixture.enable_tls();
    let mut config = fixture.config.clone();
    config.tls = TlsMode::Require;
    service.connect(config).await.unwrap();
    service.execute("CREATE TYPE mood AS ENUM('calm','busy'); CREATE TABLE filtered_rows(id integer PRIMARY KEY, note text, mood mood, measured date); INSERT INTO filtered_rows SELECT n, CASE WHEN n % 3 = 0 THEN NULL ELSE 'bird %_ ' || n END, 'calm', DATE '2020-01-01' + n FROM generate_series(1,12037) n".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "filtered_rows".into())
        .await
        .unwrap();
    assert_eq!(
        initial.statements[0].edit.as_ref().unwrap().columns[2].enum_values,
        ["calm", "busy"]
    );
    assert_eq!(
        initial.statements[0].edit.as_ref().unwrap().columns[3].data_type,
        "date"
    );
    let token = initial.statements[0].page.as_ref().unwrap().token.clone();
    let filters = vec![
        filter(0, GridFilterOperator::Between, Some("10000"), Some("11000")),
        filter(1, GridFilterOperator::IsNotNull, None, None),
        filter(1, GridFilterOperator::Contains, Some("%_"), None),
    ];
    let filtered = service
        .grid_page_filtered(
            token.clone(),
            20,
            10,
            vec![GridSort {
                column: 0,
                direction: GridDirection::Desc,
            }],
            Some(filters.clone()),
        )
        .await
        .unwrap();
    let page = filtered.statements[0].page.as_ref().unwrap();
    assert_eq!(page.total_rows, 668);
    assert_eq!(page.filters, filters);
    assert_eq!(filtered.statements[0].rows[0][0], json!("10970"));
    let recipe = service
        .describe_grid_result(
            filtered.statements[0]
                .edit
                .as_ref()
                .unwrap()
                .result_id
                .clone(),
        )
        .unwrap();
    assert_eq!(recipe.filters[0].column, "id");
    let restored = service
        .restore_grid_result(serde_json::from_slice(&serde_json::to_vec(&recipe).unwrap()).unwrap())
        .await
        .unwrap();
    assert_eq!(restored.statements[0].rows, filtered.statements[0].rows);
    let injection = service
        .grid_page_filtered(
            token.clone(),
            0,
            500,
            vec![],
            Some(vec![filter(
                1,
                GridFilterOperator::Eq,
                Some("' OR true --"),
                None,
            )]),
        )
        .await
        .unwrap();
    assert_eq!(injection.statements[0].page.as_ref().unwrap().total_rows, 0);
    assert!(
        service
            .grid_page_filtered(
                token.clone(),
                0,
                10,
                vec![],
                Some(vec![filter(
                    0,
                    GridFilterOperator::Between,
                    Some("1"),
                    None
                )])
            )
            .await
            .is_err()
    );
    assert!(
        service
            .grid_page_filtered(
                token.clone(),
                0,
                10,
                vec![],
                Some(vec![filter(50, GridFilterOperator::Eq, Some("1"), None)])
            )
            .await
            .is_err()
    );
    assert!(
        service
            .grid_page_filtered(
                token.clone(),
                0,
                10,
                vec![],
                Some(vec![filter(
                    0,
                    GridFilterOperator::Eq,
                    Some("not-a-number"),
                    None
                )])
            )
            .await
            .is_err()
    );
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    let comparisons = service
        .grid_page_filtered(
            token.clone(),
            0,
            10,
            vec![],
            Some(vec![
                filter(0, GridFilterOperator::Gt, Some("12030"), None),
                filter(0, GridFilterOperator::Lte, Some("12037"), None),
                filter(0, GridFilterOperator::Neq, Some("12034"), None),
                filter(0, GridFilterOperator::Lt, Some("12037"), None),
                filter(2, GridFilterOperator::Eq, Some("calm"), None),
            ]),
        )
        .await
        .unwrap();
    assert_eq!(
        comparisons.statements[0].page.as_ref().unwrap().total_rows,
        5
    );
    let nulls = service
        .grid_page_filtered(
            token.clone(),
            0,
            10,
            vec![],
            Some(vec![filter(1, GridFilterOperator::IsNull, None, None)]),
        )
        .await
        .unwrap();
    assert_eq!(nulls.statements[0].page.as_ref().unwrap().total_rows, 4012);
    let clear = service
        .grid_page_filtered(token, 0, 10, vec![], Some(vec![]))
        .await
        .unwrap();
    assert_eq!(clear.statements[0].page.as_ref().unwrap().total_rows, 12037);
}

#[tokio::test]
async fn complete_filtered_exports_use_all_matching_rows_and_preserve_order_and_nulls() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE export_rows(id integer PRIMARY KEY, note text); INSERT INTO export_rows SELECT n, CASE n WHEN 1 THEN NULL WHEN 2 THEN '' ELSE 'bird,' || n END FROM generate_series(1,6201) n".into()).await.unwrap();
    let initial = service
        .open_table("public".into(), "export_rows".into())
        .await
        .unwrap();
    let filtered = service
        .grid_page_filtered(
            initial.statements[0].page.as_ref().unwrap().token.clone(),
            10,
            5,
            vec![GridSort {
                column: 0,
                direction: GridDirection::Desc,
            }],
            Some(vec![filter(0, GridFilterOperator::Gte, Some("2"), None)]),
        )
        .await
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("all.csv");
    let progress = std::sync::Mutex::new(Vec::new());
    let result = service
        .export_result(
            request(
                filtered.statements[0].export_token.as_ref().unwrap(),
                ExportFormat::Csv,
            ),
            &path,
            |value| progress.lock().unwrap().push(value.rows),
        )
        .await
        .unwrap();
    assert_eq!(result.rows, 6200);
    let csv = std::fs::read_to_string(path).unwrap();
    assert!(csv.starts_with("id,note\r\n6201,\"bird,6201\"\r\n"));
    assert!(csv.ends_with("2,\"\"\r\n"));
    assert_eq!(csv.lines().count(), 6201);
    assert_eq!(progress.lock().unwrap().last(), Some(&6200));
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    let page = service
        .refresh_grid_result(
            filtered.statements[0]
                .edit
                .as_ref()
                .unwrap()
                .result_id
                .clone(),
        )
        .await
        .unwrap();
    assert_eq!(page.statements[0].page.as_ref().unwrap().filters.len(), 1);
}

#[tokio::test]
async fn complete_cte_join_exports_stream_beyond_loaded_rows_and_keep_duplicate_labels() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE export_many(id integer PRIMARY KEY); INSERT INTO export_many SELECT n FROM generate_series(1,6001) n".into()).await.unwrap();
    let result = service.execute("WITH valueset AS (SELECT id FROM export_many) SELECT a.id AS same, b.id AS same, NULL::text AS nullable FROM valueset a JOIN export_many b USING(id) ORDER BY a.id DESC; -- trailing comment with ;\n".into()).await.unwrap();
    assert_eq!(result.statements[0].rows.len(), 5000);
    assert!(result.statements[0].page.is_none());
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("all.json");
    let exported = service
        .export_result(
            request(
                result.statements[0].export_token.as_ref().unwrap(),
                ExportFormat::Json,
            ),
            &path,
            |_| {},
        )
        .await
        .unwrap();
    assert_eq!(exported.rows, 6001);
    let json: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(json["columns"], json!(["same", "same", "nullable"]));
    assert_eq!(json["rows"][0], json!(["6001", "6001", null]));
    assert_eq!(json["rows"][6000], json!(["1", "1", null]));
}

#[tokio::test]
async fn cancellation_preserves_destination_and_export_sessions_are_scoped() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE cancel_rows(id integer PRIMARY KEY); INSERT INTO cancel_rows SELECT n FROM generate_series(1,20000) n".into()).await.unwrap();
    let result = service
        .open_table("public".into(), "cancel_rows".into())
        .await
        .unwrap();
    let token = result.statements[0].export_token.as_ref().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("untouched.csv");
    std::fs::write(&path, "original destination").unwrap();
    let failed = service
        .export_result(request(token, ExportFormat::Csv), &path, |progress| {
            if progress.rows >= 128 {
                assert!(service.cancel_result_export(&progress.export_id).unwrap());
            }
        })
        .await
        .unwrap_err();
    assert!(failed.message.contains("canceled"));
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "original destination"
    );
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    assert!(!service.cancel_result_export("synthetic-export").unwrap());
    assert_eq!(
        service
            .execute("SELECT 42".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("42")
    );
    let other = DatabaseService::default();
    other.connect(fixture.config.clone()).await.unwrap();
    assert!(
        other
            .export_result(request(token, ExportFormat::Csv), &path, |_| {})
            .await
            .is_err()
    );
    service
        .execute("BEGIN; UPDATE cancel_rows SET id=30000 WHERE id=1".into())
        .await
        .unwrap();
    assert!(
        service
            .export_result(request(token, ExportFormat::Csv), &path, |_| {})
            .await
            .unwrap_err()
            .message
            .contains("transaction")
    );
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    service.finish_transaction(false).await.unwrap();
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "original destination"
    );
}

#[tokio::test]
async fn mutation_results_are_not_replayed_and_readonly_export_rejects_writing_functions() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE TABLE export_effects(n integer); INSERT INTO export_effects VALUES(0); CREATE FUNCTION touch_export() RETURNS integer LANGUAGE plpgsql AS 'BEGIN UPDATE export_effects SET n=n+1; RETURN 1; END'".into()).await.unwrap();
    let mutation = service
        .execute("UPDATE export_effects SET n=1 RETURNING n".into())
        .await
        .unwrap();
    assert!(mutation.statements[0].export_token.is_none());
    assert!(mutation.statements[0].export_unavailable_reason.is_some());
    let query = service
        .execute("SELECT touch_export()".into())
        .await
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("effects.json");
    std::fs::write(&path, "original").unwrap();
    let error = service
        .export_result(
            request(
                query.statements[0].export_token.as_ref().unwrap(),
                ExportFormat::Json,
            ),
            &path,
            |_| {},
        )
        .await
        .unwrap_err();
    assert_eq!(error.code.as_deref(), Some("25006"));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "original");
    assert_eq!(
        service
            .execute("SELECT n FROM export_effects".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0],
        json!("2")
    );
}

#[tokio::test]
async fn loaded_export_works_without_connection_and_validates_shape() {
    let service = DatabaseService::default();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("selected.csv");
    let request = ResultExportRequest {
        export_id: "loaded".into(),
        format: ExportFormat::Csv,
        scope: ExportScope::Selected,
        token: None,
        columns: Some(vec!["a".into(), "a".into()]),
        rows: Some(vec![
            vec![json!(""), Value::Null],
            vec![json!("x\n\"y"), json!(1)],
        ]),
        geometry_column: None,
        table_name: None,
    };
    let exported = service
        .export_result(request.clone(), &path, |_| {})
        .await
        .unwrap();
    assert_eq!(exported.rows, 2);
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "a,a\r\n\"\",\r\n\"x\n\"\"y\",1\r\n"
    );
    let mut invalid = request;
    invalid.rows = Some(vec![vec![Value::Null]]);
    assert!(service.export_result(invalid, &path, |_| {}).await.is_err());
}

#[tokio::test]
async fn cancellation_interrupts_an_export_waiting_for_postgresql() {
    let (_fixture, service) = PostgresFixture::start().await;
    service
        .execute(
            "CREATE TABLE export_flag(slow boolean); INSERT INTO export_flag VALUES(false)".into(),
        )
        .await
        .unwrap();
    let query = service.execute("SELECT n, pg_sleep(CASE WHEN slow THEN 1 ELSE 0 END)::text FROM generate_series(1,20) n CROSS JOIN export_flag".into()).await.unwrap();
    service
        .execute("UPDATE export_flag SET slow=true".into())
        .await
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("waiting.json");
    std::fs::write(&path, "keep me").unwrap();
    let started = std::time::Instant::now();
    let export = service.export_result(
        request(
            query.statements[0].export_token.as_ref().unwrap(),
            ExportFormat::Json,
        ),
        &path,
        |_| {},
    );
    let cancel = async {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(
            service
                .execute("SELECT 123".into())
                .await
                .unwrap_err()
                .message
                .contains("running query")
        );
        assert!(service.finish_transaction(true).await.is_err());
        assert!(service.finish_transaction(false).await.is_err());
        assert!(service.cancel_result_export("synthetic-export").unwrap());
    };
    let (result, ()) = tokio::join!(export, cancel);
    assert!(result.unwrap_err().message.contains("canceled"));
    assert!(started.elapsed() < std::time::Duration::from_secs(5));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "keep me");
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
}

#[tokio::test]
async fn export_preserves_session_role_row_security_and_timestamp_formatting() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE ROLE export_reader NOLOGIN; CREATE TABLE export_private(id integer PRIMARY KEY, time timestamptz); INSERT INTO export_private VALUES(1,'2024-01-01T00:00:00Z'),(2,'2024-01-02T00:00:00Z'); ALTER TABLE export_private ENABLE ROW LEVEL SECURITY; CREATE POLICY limited_export ON export_private USING(id=1); GRANT SELECT ON export_private TO export_reader; SET ROLE export_reader; SET TIME ZONE 'Pacific/Honolulu'".into()).await.unwrap();
    let result = service
        .open_table("public".into(), "export_private".into())
        .await
        .unwrap();
    assert_eq!(result.statements[0].rows.len(), 1);
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("private.json");
    service
        .export_result(
            request(
                result.statements[0].export_token.as_ref().unwrap(),
                ExportFormat::Json,
            ),
            &path,
            |_| {},
        )
        .await
        .unwrap();
    let exported: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(exported["rows"], json!(result.statements[0].rows));
    let computed = service
        .execute(
            "SELECT current_user, time + interval '1 hour' AS shifted FROM export_private".into(),
        )
        .await
        .unwrap();
    service
        .export_result(
            request(
                computed.statements[0].export_token.as_ref().unwrap(),
                ExportFormat::Json,
            ),
            &path,
            |_| {},
        )
        .await
        .unwrap();
    let exported: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(exported["rows"], json!(computed.statements[0].rows));
}

#[tokio::test]
async fn session_authorization_and_custom_rls_settings_survive_complete_export() {
    let (_fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE ROLE tenant_export NOLOGIN; CREATE TABLE tenant_rows(id integer PRIMARY KEY, note text); INSERT INTO tenant_rows VALUES(1,'first tenant'),(2,'second tenant'); ALTER TABLE tenant_rows ENABLE ROW LEVEL SECURITY; CREATE POLICY export_tenant ON tenant_rows USING(current_setting('taube.tenant', true) IS NULL OR id = current_setting('taube.tenant', true)::integer); GRANT SELECT ON tenant_rows TO tenant_export; SET taube.tenant = '2'; SET SESSION AUTHORIZATION tenant_export".into()).await.unwrap();
    let result = service
        .open_table("public".into(), "tenant_rows".into())
        .await
        .unwrap();
    assert_eq!(
        result.statements[0].rows,
        vec![vec![json!("2"), json!("second tenant")]]
    );
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("tenant.json");
    service
        .export_result(
            request(
                result.statements[0].export_token.as_ref().unwrap(),
                ExportFormat::Json,
            ),
            &path,
            |_| {},
        )
        .await
        .unwrap();
    let exported: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(exported["rows"], json!(result.statements[0].rows));
    let computed = service
        .execute(
            "WITH t AS (SELECT id,note FROM tenant_rows) SELECT session_user AS who, t.* FROM t"
                .into(),
        )
        .await
        .unwrap();
    service
        .export_result(
            request(
                computed.statements[0].export_token.as_ref().unwrap(),
                ExportFormat::Json,
            ),
            &path,
            |_| {},
        )
        .await
        .unwrap();
    let exported: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(exported["rows"], json!(computed.statements[0].rows));
    let context = service
        .execute("SELECT session_user, current_user, current_setting('taube.tenant')".into())
        .await
        .unwrap();
    assert_eq!(
        context.statements[0].rows[0],
        vec![json!("tenant_export"), json!("tenant_export"), json!("2")]
    );
}

#[tokio::test]
async fn dropping_export_future_cancels_and_rolls_back_before_releasing_its_session() {
    let (_fixture, service) = PostgresFixture::start().await;
    service
        .execute(
            "CREATE TABLE dropped_export(slow boolean); INSERT INTO dropped_export VALUES(false)"
                .into(),
        )
        .await
        .unwrap();
    let query = service.execute("SELECT n, pg_sleep(CASE WHEN slow THEN 1 ELSE 0 END)::text FROM generate_series(1,20) n CROSS JOIN dropped_export".into()).await.unwrap();
    service
        .execute("UPDATE dropped_export SET slow=true".into())
        .await
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("aborted.json");
    std::fs::write(&path, "original").unwrap();
    let service = std::sync::Arc::new(service);
    let task_service = service.clone();
    let task_path = path.clone();
    let options = request(
        query.statements[0].export_token.as_ref().unwrap(),
        ExportFormat::Json,
    );
    let task = tokio::spawn(async move {
        task_service
            .export_result(options, &task_path, |_| {})
            .await
    });
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    task.abort();
    assert!(task.await.unwrap_err().is_cancelled());
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            match service.execute("SELECT 42".into()).await {
                Ok(result) => {
                    assert_eq!(result.statements[0].rows[0][0], json!("42"));
                    break;
                }
                Err(error) => {
                    assert!(error.message.contains("running query"), "{}", error.message);
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                }
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(service.transaction_status().await.unwrap().state, "idle");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "original");
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[tokio::test]
async fn geojson_export_streams_feature_collection_for_selected_and_all_scopes() {
    let (_fixture, service) = PostgresFixture::start().await;
    let directory = tempfile::tempdir().unwrap();
    let selected_path = directory.path().join("selected.geojson");
    let point_ewkb = "0101000020E610000000000000000059C00000000000004040";
    let selected_request = ResultExportRequest {
        export_id: "geojson-selected".into(),
        format: ExportFormat::Geojson,
        scope: ExportScope::Selected,
        token: None,
        columns: Some(vec!["name".into(), "geom".into(), "name".into()]),
        rows: Some(vec![
            vec![json!("Alpha"), json!(point_ewkb), json!("Dup")],
            vec![json!("Empty"), Value::Null, json!("None")],
        ]),
        geometry_column: Some(1),
        table_name: None,
    };
    let exported = service
        .export_result(selected_request, &selected_path, |_| {})
        .await
        .unwrap();
    assert_eq!(exported.rows, 2);
    let parsed: Value = serde_json::from_slice(&std::fs::read(&selected_path).unwrap()).unwrap();
    assert_eq!(parsed["type"], "FeatureCollection");
    assert_eq!(
        parsed["features"][0],
        json!({
            "type": "Feature",
            "geometry": { "type": "Point", "coordinates": [-100.0, 32.0] },
            "properties": { "name": "Alpha", "name_2": "Dup" }
        })
    );
    assert_eq!(
        parsed["features"][1],
        json!({
            "type": "Feature",
            "geometry": Value::Null,
            "properties": { "name": "Empty", "name_2": "None" }
        })
    );

    service
        .execute("CREATE TABLE spatial_rows (id integer PRIMARY KEY, label text, wkb text); INSERT INTO spatial_rows VALUES (1, 'Origin', '0101000020E610000000000000000000000000000000000000');".into())
        .await
        .unwrap();
    let queried = service
        .execute("SELECT id, label, wkb FROM spatial_rows".into())
        .await
        .unwrap();
    let all_path = directory.path().join("all.geojson");
    let mut all_request = request(
        queried.statements[0].export_token.as_ref().unwrap(),
        ExportFormat::Geojson,
    );
    all_request.geometry_column = Some(2);
    service
        .export_result(all_request, &all_path, |_| {})
        .await
        .unwrap();
    let all_parsed: Value = serde_json::from_slice(&std::fs::read(&all_path).unwrap()).unwrap();
    assert_eq!(all_parsed["features"][0]["geometry"]["type"], "Point");
    assert_eq!(
        all_parsed["features"][0]["properties"],
        json!({"id": "1", "label": "Origin"})
    );
}

#[tokio::test]
async fn geojson_invalid_or_projected_local_rows_preserve_the_destination() {
    let service = DatabaseService::default();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("existing.geojson");
    std::fs::write(&path, "original").unwrap();
    for (geometry, reason) in [
        ("SRID=25832;POINT(500000 0)", "25832"),
        ("0101000020110F000000000000000000000000000000000000", "3857"),
        ("POINT(10 20)", "no known SRID"),
        ("SRID=4326;POINT(0 100)", "Invalid geometry"),
        ("not a spatial value", "Invalid geometry"),
    ] {
        let request = ResultExportRequest {
            export_id: "geojson-offline".into(),
            format: ExportFormat::Geojson,
            scope: ExportScope::Loaded,
            token: None,
            columns: Some(vec!["geom".into()]),
            rows: Some(vec![vec![Value::Null], vec![json!(geometry)]]),
            geometry_column: Some(0),
            table_name: None,
        };
        let error = service
            .export_result(request, &path, |_| {})
            .await
            .unwrap_err();
        assert!(error.message.contains("row 2"), "{error}");
        assert!(error.message.contains(reason), "{error}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "original");
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    }
}

#[tokio::test]
async fn geojson_postgis_transforms_and_streams_across_cursor_batches() {
    let custom = std::env::var_os("TAUBE_POSTGIS_BIN");
    let required = custom.is_some() || std::env::var_os("TAUBE_TEST_POSTGIS").is_some();
    let binaries = custom.map_or_else(support::postgres_bin, std::path::PathBuf::from);
    let (fixture, service) = PostgresFixture::start_with_bin(binaries).await;
    let connection_id = service
        .connect(fixture.config.clone())
        .await
        .unwrap()
        .session_id;
    let available = service
        .execute(
            "SELECT name FROM pg_catalog.pg_available_extensions WHERE name = 'postgis'".into(),
        )
        .await
        .unwrap();
    if available.statements[0].rows.is_empty() {
        assert!(
            !required,
            "PostGIS is required but missing from the fixture PostgreSQL distribution."
        );
        eprintln!(
            "Skipping the real PostGIS fixture. Set TAUBE_POSTGIS_BIN to a PostGIS-enabled PostgreSQL bin directory to require it."
        );
        return;
    }
    service
        .execute(
            "CREATE SCHEMA spatial;
         CREATE EXTENSION postgis WITH SCHEMA spatial;
         CREATE TABLE locations (id integer PRIMARY KEY, geom spatial.geometry(Point,25832));
         INSERT INTO locations SELECT n, spatial.st_setsrid(spatial.st_point(500000 + n, 0), 25832)
         FROM generate_series(0, 500) n;
         INSERT INTO locations VALUES (501, NULL)"
                .into(),
        )
        .await
        .unwrap();
    let transformed = service
        .transform_postgis_geometries(
            &connection_id,
            vec![
                "SRID=25832;POINT(500000 0)".into(),
                "SRID=3857;POINT(0 0)".into(),
            ],
            4326,
        )
        .await
        .unwrap();
    let decoded = transformed
        .iter()
        .map(|value| {
            taube_lib::extensions::postgis::ewkb_hex_to_geojson(value.as_deref().unwrap()).unwrap()
        })
        .collect::<Vec<_>>();
    assert!((decoded[0]["coordinates"][0].as_f64().unwrap() - 9.0).abs() < 1e-8);
    assert_eq!(decoded[1]["coordinates"], json!([0.0, 0.0]));

    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("places.geojson");
    for sql in [
        "SELECT id, geom FROM locations ORDER BY id",
        "SELECT id, spatial.st_asewkt(geom) AS geom FROM locations ORDER BY id",
    ] {
        let queried = service.execute(sql.into()).await.unwrap();
        let mut export = request(
            queried.statements[0].export_token.as_ref().unwrap(),
            ExportFormat::Geojson,
        );
        export.geometry_column = Some(1);
        let result = service.export_result(export, &path, |_| {}).await.unwrap();
        assert_eq!(result.rows, 502);
        let parsed: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let features = parsed["features"].as_array().unwrap();
        assert_eq!(features.len(), 502);
        for (index, feature) in features.iter().take(501).enumerate() {
            assert_eq!(feature["properties"]["id"], json!(index.to_string()));
            let coords = &feature["geometry"]["coordinates"];
            let expected = 9.0 + index as f64 / 111_274.96;
            assert!((coords[0].as_f64().unwrap() - expected).abs() < 1e-7);
            assert!(coords[1].as_f64().unwrap().abs() < 1e-8);
        }
        assert!(features[501]["geometry"].is_null());
    }
    let previous = std::fs::read(&path).unwrap();
    let broken = service
        .execute("SELECT 'SRID=25832;POINT(bad)' AS geom".into())
        .await
        .unwrap();
    let export = request(
        broken.statements[0].export_token.as_ref().unwrap(),
        ExportFormat::Geojson,
    );
    let error = service
        .export_result(export, &path, |_| {})
        .await
        .unwrap_err();
    assert!(error.code.is_some(), "{error}");
    assert_eq!(std::fs::read(&path).unwrap(), previous);
    service.execute("SELECT 1".into()).await.unwrap();
}
