#[allow(dead_code)]
mod support;

use support::PostgresFixture;
use taube_lib::database::{
    BulkImportFormat, BulkImportOptions, DatabaseService, inspect_import_file,
};

#[tokio::test]
async fn bulk_import_streams_csv_tsv_ndjson_and_rolls_back_dry_runs() {
    let (fixture, db) = PostgresFixture::start().await;
    db.execute("CREATE TABLE imports (id int primary key, label text not null, note text);".into())
        .await
        .unwrap();

    let dir = tempfile::tempdir().unwrap();
    let csv_path = dir.path().join("rows.csv");
    std::fs::write(
        &csv_path,
        "\u{feff}id,label,note\n1,alpha,\"hello, world\"\n2,beta,\n",
    )
    .unwrap();
    let preview = inspect_import_file(csv_path.clone()).unwrap();
    assert_eq!(preview.suggested_format, BulkImportFormat::Csv);
    assert_eq!(preview.headers, vec!["id", "label", "note"]);

    let dry = DatabaseService::bulk_import(
        fixture.config.clone(),
        BulkImportOptions {
            path: csv_path.to_string_lossy().into_owned(),
            schema: "public".into(),
            table: "imports".into(),
            format: BulkImportFormat::Csv,
            delimiter: ",".into(),
            has_header: true,
            null_string: String::new(),
            columns: vec!["id".into(), "label".into(), "note".into()],
            dry_run: true,
        },
    )
    .await
    .unwrap();
    assert_eq!(dry.rows, 2);
    assert!(dry.rolled_back);
    let after_dry = db
        .execute("SELECT count(*) FROM imports".into())
        .await
        .unwrap();
    assert_eq!(after_dry.statements[0].rows[0][0].as_str(), Some("0"));

    let committed = DatabaseService::bulk_import(
        fixture.config.clone(),
        BulkImportOptions {
            path: csv_path.to_string_lossy().into_owned(),
            schema: "public".into(),
            table: "imports".into(),
            format: BulkImportFormat::Csv,
            delimiter: ",".into(),
            has_header: true,
            null_string: String::new(),
            columns: vec!["id".into(), "label".into(), "note".into()],
            dry_run: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(committed.rows, 2);
    assert!(!committed.rolled_back);

    let tsv_path = dir.path().join("more.tsv");
    std::fs::write(&tsv_path, "id\tlabel\tnote\n3\tgamma\t\\N\n").unwrap();
    let tsv_preview = inspect_import_file(tsv_path.clone()).unwrap();
    assert_eq!(tsv_preview.suggested_format, BulkImportFormat::Tsv);
    let tsv_res = DatabaseService::bulk_import(
        fixture.config.clone(),
        BulkImportOptions {
            path: tsv_path.to_string_lossy().into_owned(),
            schema: "public".into(),
            table: "imports".into(),
            format: BulkImportFormat::Tsv,
            delimiter: "\t".into(),
            has_header: true,
            null_string: "\\N".into(),
            columns: vec!["id".into(), "label".into(), "note".into()],
            dry_run: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(tsv_res.rows, 1);

    let ndjson_path = dir.path().join("json.ndjson");
    std::fs::write(
        &ndjson_path,
        "{\"id\":4,\"label\":\"delta\",\"note\":\"from json\"}\n{\"id\":5,\"label\":\"eps\",\"note\":null}\n",
    )
    .unwrap();
    let ndjson_res = DatabaseService::bulk_import(
        fixture.config.clone(),
        BulkImportOptions {
            path: ndjson_path.to_string_lossy().into_owned(),
            schema: "public".into(),
            table: "imports".into(),
            format: BulkImportFormat::Ndjson,
            delimiter: ",".into(),
            has_header: false,
            null_string: String::new(),
            columns: vec![],
            dry_run: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(ndjson_res.rows, 2);

    let total = db
        .execute("SELECT count(*) FROM imports".into())
        .await
        .unwrap();
    assert_eq!(total.statements[0].rows[0][0].as_str(), Some("5"));

    let mut read_only = fixture.config.clone();
    read_only.read_only = true;
    let refused = DatabaseService::bulk_import(
        read_only,
        BulkImportOptions {
            path: csv_path.to_string_lossy().into_owned(),
            schema: "public".into(),
            table: "imports".into(),
            format: BulkImportFormat::Csv,
            delimiter: ",".into(),
            has_header: true,
            null_string: String::new(),
            columns: vec![],
            dry_run: true,
        },
    )
    .await
    .unwrap_err();
    assert!(refused.message.contains("read only"));

    let bad_opts = |mut opts: BulkImportOptions| {
        let cfg = fixture.config.clone();
        opts.dry_run = true;
        async move { DatabaseService::bulk_import(cfg, opts).await }
    };
    let base = BulkImportOptions {
        path: csv_path.to_string_lossy().into_owned(),
        schema: "public".into(),
        table: "imports".into(),
        format: BulkImportFormat::Csv,
        delimiter: ",".into(),
        has_header: true,
        null_string: String::new(),
        columns: vec!["id".into(), "label".into(), "note".into()],
        dry_run: true,
    };

    let mut bad_schema = base.clone();
    bad_schema.schema = "  ".into();
    assert!(bad_opts(bad_schema).await.is_err());

    let mut bad_delim = base.clone();
    bad_delim.delimiter = "::".into();
    assert!(bad_opts(bad_delim).await.is_err());

    let mut bad_null = base.clone();
    bad_null.null_string = "bad\nnull".into();
    assert!(bad_opts(bad_null).await.is_err());

    let mut bad_path = base.clone();
    bad_path.path = dir.path().to_string_lossy().into_owned();
    assert!(bad_opts(bad_path).await.is_err());

    let bad_json = dir.path().join("bad.ndjson");
    std::fs::write(&bad_json, "not-json\n").unwrap();
    let mut bad_ndjson = base.clone();
    bad_ndjson.path = bad_json.to_string_lossy().into_owned();
    bad_ndjson.format = BulkImportFormat::Ndjson;
    assert!(bad_opts(bad_ndjson).await.is_err());

    let array_json = dir.path().join("arr.ndjson");
    std::fs::write(&array_json, "[1,2,3]\n").unwrap();
    let mut arr_ndjson = base.clone();
    arr_ndjson.path = array_json.to_string_lossy().into_owned();
    arr_ndjson.format = BulkImportFormat::Ndjson;
    assert!(bad_opts(arr_ndjson).await.is_err());

    let empty_json = dir.path().join("empty.ndjson");
    std::fs::write(&empty_json, "\n").unwrap();
    let mut empty_ndjson = base.clone();
    empty_ndjson.path = empty_json.to_string_lossy().into_owned();
    empty_ndjson.format = BulkImportFormat::Ndjson;
    empty_ndjson.columns = vec![];
    assert!(bad_opts(empty_ndjson).await.is_err());

    let dup_csv = dir.path().join("dup.csv");
    std::fs::write(&dup_csv, "id,label,note\n1,dup,fail\n").unwrap();
    let mut dup_opts = base.clone();
    dup_opts.path = dup_csv.to_string_lossy().into_owned();
    dup_opts.dry_run = false;
    assert!(
        DatabaseService::bulk_import(fixture.config.clone(), dup_opts)
            .await
            .is_err()
    );

    let big_ndjson = dir.path().join("big.ndjson");
    let mut big_content = String::new();
    for i in 1000..2200 {
        big_content.push_str(&format!(
            "{{\"id\":{i},\"label\":\"row-{i}\",\"note\":\"{}\"}}\n\n",
            "x".repeat(60)
        ));
    }
    std::fs::write(&big_ndjson, big_content).unwrap();
    let mut big_opts = base;
    big_opts.path = big_ndjson.to_string_lossy().into_owned();
    big_opts.format = BulkImportFormat::Ndjson;
    big_opts.dry_run = true;
    let big_res = DatabaseService::bulk_import(fixture.config.clone(), big_opts)
        .await
        .unwrap();
    assert_eq!(big_res.rows, 1200);
}
