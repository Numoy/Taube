mod support;
use fieldwork_lib::ddl_export::{DdlExportOptions, DdlScope, export};
use support::PostgresFixture;

fn options(scope: DdlScope) -> DdlExportOptions {
    DdlExportOptions {
        scope,
        include_owner: false,
        include_privileges: false,
        pg_dump_path: Some(
            support::postgres_bin()
                .join("pg_dump")
                .display()
                .to_string(),
        ),
    }
}

#[tokio::test]
async fn database_ddl_restores_dependencies_and_structure_without_data_or_pending_writes() {
    let (mut source, service) = PostgresFixture::start().await;
    service.disconnect().await.unwrap();
    let ca = source.enable_tls();
    source.config.tls = fieldwork_lib::database::TlsMode::VerifyCa;
    source.config.ssl_root_cert = Some(ca.to_string_lossy().into_owned());
    service.connect(source.config.clone()).await.unwrap();
    service.execute("CREATE SCHEMA birds; CREATE TYPE birds.mood AS ENUM ('happy','sad'); CREATE TABLE birds.parents(id integer PRIMARY KEY); CREATE TABLE birds.children(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, parent_id integer REFERENCES birds.parents(id), mood birds.mood DEFAULT 'happy', title text NOT NULL, CONSTRAINT positive CHECK(id>0)); CREATE INDEX child_title ON birds.children(title); CREATE VIEW birds.names AS SELECT title FROM birds.children; CREATE FUNCTION birds.touch() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.title=upper(NEW.title); RETURN NEW; END'; CREATE TRIGGER child_touch BEFORE INSERT ON birds.children FOR EACH ROW EXECUTE FUNCTION birds.touch(); ALTER TABLE birds.children ENABLE ROW LEVEL SECURITY; CREATE POLICY read_birds ON birds.children FOR SELECT USING (true); COMMENT ON TABLE birds.children IS 'bird definitions'; GRANT SELECT ON birds.children TO PUBLIC; INSERT INTO birds.children(title) VALUES ('secret row')".into()).await.unwrap();
    service
        .execute("BEGIN; CREATE TABLE birds.uncommitted(id integer)".into())
        .await
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let destination = directory.path().join("structure.sql");
    let result = export(
        source.config.clone(),
        options(DdlScope::Database),
        &destination,
    )
    .await
    .unwrap();
    let ddl = std::fs::read_to_string(&destination).unwrap();
    assert_eq!(result.bytes, ddl.len() as u64);
    for expected in [
        "CREATE TYPE birds.mood",
        "CREATE TABLE birds.children",
        "CREATE TRIGGER child_touch",
        "CREATE POLICY read_birds",
        "ENABLE ROW LEVEL SECURITY",
        "FOREIGN KEY",
        "CREATE VIEW birds.names",
        "CREATE FUNCTION birds.touch",
        "bird definitions",
    ] {
        assert!(ddl.contains(expected), "missing {expected}: {ddl}");
    }
    for excluded in [
        "secret row",
        "uncommitted",
        "COPY birds.",
        "INSERT INTO birds.",
        "OWNER TO",
        "GRANT SELECT",
    ] {
        assert!(!ddl.contains(excluded), "unexpected {excluded}");
    }
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    service.execute("ROLLBACK".into()).await.unwrap();
    let (target, restored) = PostgresFixture::start().await;
    let applied = std::process::Command::new(support::postgres_bin().join("psql"))
        .args([
            "-X",
            "--set=ON_ERROR_STOP=1",
            "--host",
            &target.config.host,
            "--port",
            &target.config.port.to_string(),
            "--username",
            &target.config.user,
            "--dbname",
            &target.config.database,
            "--file",
        ])
        .arg(&destination)
        .output()
        .unwrap();
    assert!(
        applied.status.success(),
        "{}",
        String::from_utf8_lossy(&applied.stderr)
    );
    let rows = restored
        .execute("SELECT count(*) FROM birds.children".into())
        .await
        .unwrap();
    assert_eq!(rows.statements[0].rows[0][0].as_str(), Some("0"));
    restored
        .execute("INSERT INTO birds.children(title) VALUES ('robin')".into())
        .await
        .unwrap();
    let rows = restored
        .execute("SELECT title,mood FROM birds.children".into())
        .await
        .unwrap();
    assert_eq!(rows.statements[0].rows[0][0].as_str(), Some("ROBIN"));
    assert_eq!(rows.statements[0].rows[0][1].as_str(), Some("happy"));
    let mut grants = options(DdlScope::Database);
    grants.include_owner = true;
    grants.include_privileges = true;
    export(source.config.clone(), grants, &destination)
        .await
        .unwrap();
    let ddl = std::fs::read_to_string(&destination).unwrap();
    assert!(ddl.contains("OWNER TO fieldwork_test"));
    assert!(ddl.contains("GRANT SELECT ON TABLE birds.children TO PUBLIC"));
}

#[tokio::test]
async fn schema_and_table_selection_are_exact_even_with_pattern_and_quote_characters() {
    let (fixture, service) = PostgresFixture::start().await;
    service.execute("CREATE SCHEMA \"odd.*\"; CREATE TABLE \"odd.*\".\"bird*\"\"🚀\"(id integer PRIMARY KEY); CREATE TABLE \"odd.*\".bird_other(id integer); CREATE SCHEMA other; CREATE TABLE other.unrelated(id integer)".into()).await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("schema.sql");
    export(
        fixture.config.clone(),
        options(DdlScope::Schema {
            schema: "odd.*".into(),
        }),
        &path,
    )
    .await
    .unwrap();
    let ddl = std::fs::read_to_string(&path).unwrap();
    assert!(ddl.contains("bird_other"));
    assert!(!ddl.contains("unrelated"));
    export(
        fixture.config.clone(),
        options(DdlScope::Table {
            schema: "odd.*".into(),
            table: "bird*\"🚀".into(),
        }),
        &path,
    )
    .await
    .unwrap();
    let ddl = std::fs::read_to_string(&path).unwrap();
    assert!(ddl.contains("CREATE TABLE \"odd.*\".\"bird*\"\"🚀\""));
    assert!(!ddl.contains("bird_other"));
    let missing = export(
        fixture.config.clone(),
        options(DdlScope::Table {
            schema: "odd.*".into(),
            table: "gone".into(),
        }),
        &path,
    )
    .await
    .err()
    .unwrap();
    assert!(missing.message.contains("no matching tables"));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), ddl);
    let mut invalid = options(DdlScope::Database);
    invalid.pg_dump_path = Some("/does/not/exist/pg_dump".into());
    assert!(
        export(fixture.config.clone(), invalid, &path)
            .await
            .is_err()
    );
    assert_eq!(std::fs::read_to_string(&path).unwrap(), ddl);
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[cfg(unix)]
#[tokio::test]
async fn ddl_export_truncates_oversized_stderr_warnings_without_failing() {
    use std::os::unix::fs::PermissionsExt;
    let (fixture, _) = PostgresFixture::start().await;
    let directory = tempfile::tempdir().unwrap();
    let script = directory.path().join("pg_dump");
    let dest = directory.path().join("out.sql");
    std::fs::write(
        &script,
        r#"#!/bin/sh
awk 'BEGIN { for (i = 0; i < 8000; i++) print "NOTICE: warn" }' >&2
printf 'CREATE TABLE public.ok (id integer);\n'
"#,
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

    let mut opts = options(DdlScope::Database);
    opts.pg_dump_path = Some(script.display().to_string());
    let result = export(fixture.config.clone(), opts, &dest).await.unwrap();
    assert!(
        std::fs::read_to_string(&dest)
            .unwrap()
            .contains("CREATE TABLE public.ok")
    );
    assert!(
        result
            .warnings
            .contains("Additional diagnostics were omitted.")
    );
}
