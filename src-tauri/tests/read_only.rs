mod support;

use fieldwork_lib::database::{DatabaseService, TlsMode};
use fieldwork_lib::grid::{GridChange, GridDirection, GridSort};
use serde_json::json;
use support::PostgresFixture;

#[tokio::test]
async fn read_only_sessions_reject_writes_and_policy_overrides_but_keep_paging() {
    let (mut fixture, writable) = PostgresFixture::start().await;
    writable.disconnect().await.unwrap();
    fixture.config.ssl_root_cert = Some(fixture.enable_tls().to_string_lossy().into_owned());
    fixture.config.tls = TlsMode::VerifyCa;
    writable.connect(fixture.config.clone()).await.unwrap();
    writable.execute("CREATE TABLE protected_rows (id integer PRIMARY KEY, note text); INSERT INTO protected_rows VALUES (1, 'original'), (2, 'second'); CREATE FUNCTION attempt_write() RETURNS integer LANGUAGE plpgsql AS 'BEGIN INSERT INTO protected_rows VALUES (3, ''function write''); RETURN 3; END;'".into()).await.unwrap();
    let service = DatabaseService::default();
    let mut config = fixture.config.clone();
    config.read_only = true;
    service.connect(config).await.unwrap();
    for sql in [
        "INSERT INTO protected_rows VALUES (3, 'blocked')",
        "UPDATE protected_rows SET note = 'blocked'",
        "DELETE FROM protected_rows",
        "CREATE TABLE forbidden(id integer)",
        "WITH changed AS (DELETE FROM protected_rows RETURNING *) SELECT * FROM changed",
        "SET default_transaction_read_only = off",
        "RESET ALL",
        "DISCARD ALL",
        "BEGIN READ WRITE",
        "SELECT pg_catalog.set_config('transaction_read_only', 'off', true)",
        "SELECT 1; COMMIT; DELETE FROM protected_rows",
    ] {
        let error = service.execute(sql.into()).await.unwrap_err();
        assert_eq!(error.code.as_deref(), Some("25006"), "{sql}");
    }
    assert_eq!(
        service
            .execute("SELECT attempt_write()".into())
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("25006")
    );
    let result = service
        .open_table("public".into(), "protected_rows".into())
        .await
        .unwrap();
    let rows = &result.statements[0];
    let descriptor = rows.edit.as_ref().unwrap();
    assert!(descriptor.read_only);
    assert_eq!(descriptor.table, "protected_rows");
    let result_id = descriptor.result_id.clone();
    service
        .manage_grid_results(vec![result_id.clone()], vec![])
        .unwrap();
    service.execute("SELECT 99".into()).await.unwrap();
    assert!(service.describe_grid_result(result_id.clone()).is_ok());
    assert!(
        rows.read_only_reason
            .as_ref()
            .unwrap()
            .contains("read only")
    );
    let page = rows.page.as_ref().unwrap();
    let sorted = service
        .grid_page(
            page.token.clone(),
            0,
            1,
            vec![GridSort {
                column: 0,
                direction: GridDirection::Desc,
            }],
        )
        .await
        .unwrap();
    assert_eq!(sorted.statements[0].rows[0][0], json!("2"));
    assert!(sorted.statements[0].edit.as_ref().unwrap().read_only);
    assert_eq!(
        sorted.statements[0].edit.as_ref().unwrap().result_id,
        result_id
    );
    assert_eq!(
        service
            .submit_grid(
                sorted.statements[0].edit.as_ref().unwrap().token.clone(),
                vec![GridChange::Delete { row: 0 }]
            )
            .await
            .unwrap_err()
            .code
            .as_deref(),
        Some("25006")
    );
    service
        .manage_grid_results(vec![], vec![result_id.clone()])
        .unwrap();
    assert!(service.describe_grid_result(result_id).is_err());
    service.execute("BEGIN".into()).await.unwrap();
    assert_eq!(
        service
            .execute("SHOW transaction_read_only".into())
            .await
            .unwrap()
            .statements[0]
            .rows,
        vec![vec![json!("on")]]
    );
    service.execute("COMMIT".into()).await.unwrap();
    let unchanged = writable
        .execute(
            "SELECT count(*)::text FROM protected_rows WHERE note IN ('original', 'second')".into(),
        )
        .await
        .unwrap();
    assert_eq!(unchanged.statements[0].rows, vec![vec![json!("2")]]);
    service.disconnect().await.unwrap();
}

#[tokio::test]
async fn read_only_result_keeps_the_display_limit_explanation_and_export_token() {
    let (fixture, service) = PostgresFixture::start().await;
    let mut config = fixture.config.clone();
    config.read_only = true;
    service.connect(config).await.unwrap();
    let result = service
        .execute("SELECT repeat('x', 1048576) FROM generate_series(1, 33)".into())
        .await
        .unwrap();
    let statement = &result.statements[0];
    assert_eq!(statement.row_count, 33);
    assert!(statement.truncated);
    assert!(statement.rows.len() < 33);
    assert!(
        statement
            .read_only_reason
            .as_deref()
            .unwrap()
            .contains("32 MiB")
    );
    assert!(statement.export_token.is_some());
    assert!(statement.page.is_none() && statement.edit.is_none());
}

#[tokio::test]
async fn read_only_restore_is_rejected_before_reading_files_or_credentials() {
    use fieldwork_lib::pg_tools::{
        BackupContent, BackupFile, BackupFormat, RestoreOptions, restore,
    };
    let (fixture, _) = PostgresFixture::start().await;
    let mut config = fixture.config.clone();
    config.read_only = true;
    let options = RestoreOptions {
        file: BackupFile {
            path: "/nonexistent/owned-fixture.sql".into(),
            format: BackupFormat::Plain,
            bytes: 10,
        },
        content: BackupContent::All,
        clean: false,
        include_owner: false,
        include_privileges: false,
        tool_path: None,
        jobs: None,
        selected: None,
    };
    let (_cancel, receiver) = tokio::sync::watch::channel(false);
    let error = restore(config, options, receiver).await.err().unwrap();
    assert!(error.message.contains("read only"));
}

#[tokio::test]
async fn read_only_rows_return_bounded_text_and_cannot_write_or_run_scripts() {
    let (fixture, owner) = PostgresFixture::start().await;
    owner.execute("CREATE TABLE shared_rows (id integer PRIMARY KEY, note text); INSERT INTO shared_rows SELECT n, 'row ' || n FROM generate_series(1, 5) n".into()).await.unwrap();
    owner
        .execute("BEGIN; UPDATE shared_rows SET note = 'pending' WHERE id = 1".into())
        .await
        .unwrap();
    let rows = DatabaseService::read_only_rows(
        fixture.config.clone(),
        "SELECT id, note, NULL::text AS missing FROM shared_rows WHERE id <= $1::text::int ORDER BY id;",
        &["4".into()],
        3,
    )
    .await
    .unwrap();
    assert_eq!(rows.columns, ["id", "note", "missing"]);
    assert_eq!(rows.rows.len(), 3);
    assert!(rows.truncated);
    assert_eq!(
        rows.rows[0],
        [Some("1".to_owned()), Some("row 1".to_owned()), None]
    );
    let empty = DatabaseService::read_only_rows(
        fixture.config.clone(),
        "SELECT 1 AS one WHERE false",
        &[],
        5,
    )
    .await
    .unwrap();
    assert_eq!(empty.columns, ["one"]);
    assert!(empty.rows.is_empty() && !empty.truncated);
    for sql in [
        "INSERT INTO shared_rows VALUES (9, 'blocked') RETURNING id",
        "WITH gone AS (DELETE FROM shared_rows RETURNING id) SELECT * FROM gone",
        "SELECT 1; DROP TABLE shared_rows",
        "SELECT 1) ; DROP TABLE shared_rows; --",
        "SELECT set_config('transaction_read_only', 'off', true), nextval(pg_get_serial_sequence('shared_rows', 'id'))",
        "SELECT U&\"set\\005fconfig\"('transaction_read_only', 'off', true)",
        "CREATE TABLE forbidden(id integer)",
        "CALL pg_sleep(0)",
        "DO $$ BEGIN PERFORM 1; END $$",
        "COPY shared_rows TO STDOUT",
        "LOCK TABLE shared_rows IN ACCESS SHARE MODE",
        "MERGE INTO shared_rows USING (SELECT 1 AS id) s ON shared_rows.id = s.id WHEN MATCHED THEN DO NOTHING",
        "TRUNCATE shared_rows",
        "EXPLAIN ANALYZE INSERT INTO shared_rows VALUES (10, 'no')",
        "",
    ] {
        assert!(
            DatabaseService::read_only_rows(fixture.config.clone(), sql, &[], 5)
                .await
                .is_err(),
            "{sql}"
        );
    }
    let comment_rows = DatabaseService::read_only_rows(
        fixture.config.clone(),
        "SELECT note, 'comment 42' ~ '\\d+' AS matched FROM shared_rows WHERE note IS NOT NULL ORDER BY id",
        &[],
        5,
    )
    .await
    .unwrap();
    assert_eq!(comment_rows.rows[0][1].as_deref(), Some("t"));
    let mut ro_config = fixture.config.clone();
    ro_config.read_only = true;
    let ro_service = DatabaseService::default();
    ro_service.connect(ro_config).await.unwrap();
    ro_service
        .execute("BEGIN TRANSACTION READ ONLY".into())
        .await
        .unwrap();
    ro_service.execute("SELECT 1".into()).await.unwrap();
    ro_service.execute("COMMIT".into()).await.unwrap();
    ro_service
        .execute("BEGIN WORK READ ONLY".into())
        .await
        .unwrap();
    ro_service.execute("SELECT 2".into()).await.unwrap();
    ro_service.execute("COMMIT".into()).await.unwrap();
    assert!(ro_service.execute("SELECT E'\\\\x' ".into()).await.is_err());
    assert!(
        ro_service
            .execute("SELECT 'comment' ~ '\\d+'".into())
            .await
            .is_ok()
    );
    ro_service.disconnect().await.unwrap();
    assert_eq!(
        owner.transaction_status().await.unwrap().state,
        "transaction"
    );
    owner.execute("ROLLBACK".into()).await.unwrap();
    let rows = owner
        .execute("SELECT count(*), to_regclass('forbidden')::text FROM shared_rows".into())
        .await
        .unwrap();
    assert_eq!(rows.statements[0].rows[0][0].as_str(), Some("5"));
    assert!(rows.statements[0].rows[0][1].is_null());
}
