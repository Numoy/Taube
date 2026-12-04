mod support;
use fieldwork_lib::ddl_export::{DdlExportOptions, DdlScope};
use fieldwork_lib::pg_tools::{
    BackupContent, BackupFormat, BackupOptions, RestoreOptions, backup, inspect_backup,
    list_backup, restore,
};
use support::PostgresFixture;
use tokio::sync::watch;

fn tool(name: &str) -> String {
    support::postgres_bin().join(name).display().to_string()
}
fn options(format: BackupFormat, content: BackupContent) -> BackupOptions {
    BackupOptions {
        export: DdlExportOptions {
            scope: DdlScope::Database,
            include_owner: false,
            include_privileges: false,
            pg_dump_path: Some(tool("pg_dump")),
        },
        format,
        content,
        jobs: None,
        globals: false,
    }
}
async fn restore_options(path: &std::path::Path) -> RestoreOptions {
    let file = inspect_backup(path.into()).await.unwrap();
    let name = if file.format == BackupFormat::Plain {
        "psql"
    } else {
        "pg_restore"
    };
    RestoreOptions {
        file,
        content: BackupContent::All,
        clean: false,
        include_owner: false,
        include_privileges: false,
        tool_path: Some(tool(name)),
        jobs: None,
        selected: None,
    }
}

#[tokio::test]
async fn full_sql_custom_and_tar_backups_restore_rows_sequences_and_binary_data() {
    let (mut source, original) = PostgresFixture::start().await;
    original.disconnect().await.unwrap();
    let ca = source.enable_tls();
    source.config.tls = fieldwork_lib::database::TlsMode::VerifyCa;
    source.config.ssl_root_cert = Some(ca.to_string_lossy().into_owned());
    original.connect(source.config.clone()).await.unwrap();
    original.execute("CREATE TABLE public.birds(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL, bytes bytea); INSERT INTO public.birds(name,bytes) VALUES ('雪🦜',decode('00ff10','hex')), ('robin',NULL)".into()).await.unwrap();
    original
        .execute("BEGIN; INSERT INTO public.birds(name) VALUES ('uncommitted')".into())
        .await
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let (_sender, cancel) = watch::channel(false);
    for format in [BackupFormat::Plain, BackupFormat::Custom, BackupFormat::Tar] {
        let path = directory
            .path()
            .join(format!("backup.{}", format.extension()));
        let result = backup(
            source.config.clone(),
            options(format, BackupContent::All),
            &path,
            cancel.clone(),
        )
        .await
        .unwrap();
        assert_eq!(result.bytes, std::fs::metadata(&path).unwrap().len());
        assert_eq!(
            std::os::unix::fs::PermissionsExt::mode(
                &std::fs::metadata(&path).unwrap().permissions()
            ) & 0o777,
            0o600
        );
        assert_eq!(inspect_backup(path.clone()).await.unwrap().format, format);
        let (target, restored) = PostgresFixture::start().await;
        restore(
            target.config.clone(),
            restore_options(&path).await,
            cancel.clone(),
        )
        .await
        .unwrap();
        let rows = restored
            .execute("SELECT name,encode(bytes,'hex') FROM birds ORDER BY id".into())
            .await
            .unwrap();
        assert_eq!(
            rows.statements[0].rows,
            serde_json::json!([["雪🦜", "00ff10"], ["robin", null]])
                .as_array()
                .unwrap()
                .iter()
                .map(|row| row.as_array().unwrap().clone())
                .collect::<Vec<_>>()
        );
        let inserted = restored
            .execute("INSERT INTO birds(name) VALUES ('after restore') RETURNING id".into())
            .await
            .unwrap();
        assert_eq!(inserted.statements[0].rows[0][0].as_str(), Some("4"));
    }
    assert_eq!(
        original.transaction_status().await.unwrap().state,
        "transaction"
    );
    original.execute("ROLLBACK".into()).await.unwrap();
}

#[tokio::test]
async fn schema_then_data_only_and_clean_restore_work_without_touching_unrelated_objects() {
    let (source, original) = PostgresFixture::start().await;
    original.execute("CREATE TABLE birds(id int PRIMARY KEY, name text); INSERT INTO birds VALUES(1,'robin')".into()).await.unwrap();
    let (target, restored) = PostgresFixture::start().await;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("backup.dump");
    let (_sender, cancel) = watch::channel(false);
    for content in [BackupContent::Schema, BackupContent::Data] {
        backup(
            source.config.clone(),
            options(BackupFormat::Custom, content),
            &path,
            cancel.clone(),
        )
        .await
        .unwrap();
        restore(
            target.config.clone(),
            restore_options(&path).await,
            cancel.clone(),
        )
        .await
        .unwrap();
        let count = restored
            .execute("SELECT count(*) FROM birds".into())
            .await
            .unwrap();
        assert_eq!(
            count.statements[0].rows[0][0].as_str(),
            Some(if content == BackupContent::Schema {
                "0"
            } else {
                "1"
            })
        );
    }
    backup(
        source.config.clone(),
        options(BackupFormat::Custom, BackupContent::All),
        &path,
        cancel.clone(),
    )
    .await
    .unwrap();
    restored.execute("UPDATE birds SET name='changed'; CREATE TABLE unrelated(id int); INSERT INTO unrelated VALUES(7)".into()).await.unwrap();
    let mut selected = restore_options(&path).await;
    selected.clean = true;
    restore(target.config.clone(), selected, cancel.clone())
        .await
        .unwrap();
    assert_eq!(
        restored
            .execute("SELECT name FROM birds".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0]
            .as_str(),
        Some("robin")
    );
    assert_eq!(
        restored
            .execute("SELECT id FROM unrelated".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0]
            .as_str(),
        Some("7")
    );
    let (filtered_target, filtered) = PostgresFixture::start().await;
    let mut selected = restore_options(&path).await;
    selected.content = BackupContent::Schema;
    restore(filtered_target.config.clone(), selected, cancel.clone())
        .await
        .unwrap();
    assert_eq!(
        filtered
            .execute("SELECT count(*) FROM birds".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0]
            .as_str(),
        Some("0")
    );
    let mut selected = restore_options(&path).await;
    selected.content = BackupContent::Data;
    restore(filtered_target.config.clone(), selected, cancel)
        .await
        .unwrap();
    assert_eq!(
        filtered
            .execute("SELECT count(*) FROM birds".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0]
            .as_str(),
        Some("1")
    );
}

#[tokio::test]
async fn restore_errors_roll_back_and_pending_sessions_are_guarded() {
    let (fixture, service) = PostgresFixture::start().await;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("invalid.sql");
    std::fs::write(
        &path,
        "CREATE TABLE must_rollback(id int); SELECT missing_column;",
    )
    .unwrap();
    let (_sender, cancel) = watch::channel(false);
    let error = restore(
        fixture.config.clone(),
        restore_options(&path).await,
        cancel.clone(),
    )
    .await
    .err()
    .unwrap();
    assert!(error.message.contains("missing_column"));
    assert!(
        service
            .execute("SELECT to_regclass('must_rollback')".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0]
            .is_null()
    );
    service.execute("BEGIN; SELECT 1".into()).await.unwrap();
    let guarded = service
        .run_database_tool(async {
            Err::<(), _>(fieldwork_lib::database::AppError::message(
                "restore should not run",
            ))
        })
        .await;
    assert!(guarded.unwrap_err().message.contains("transaction"));
    assert_eq!(
        service.transaction_status().await.unwrap().state,
        "transaction"
    );
    service.execute("ROLLBACK".into()).await.unwrap();
    let mut changed = restore_options(&path).await;
    changed.file.bytes += 1;
    assert!(
        restore(fixture.config.clone(), changed, cancel)
            .await
            .err()
            .unwrap()
            .message
            .contains("changed")
    );
}

#[tokio::test]
async fn cancellation_stops_running_tools_and_preserves_existing_backup() {
    let (fixture, service) = PostgresFixture::start().await;
    service
        .execute("CREATE TABLE birds(id int)".into())
        .await
        .unwrap();
    service
        .execute("BEGIN; LOCK TABLE birds IN ACCESS EXCLUSIVE MODE".into())
        .await
        .unwrap();
    let observer = fieldwork_lib::database::DatabaseService::default();
    observer.connect(fixture.config.clone()).await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("backup.dump");
    std::fs::write(&path, "keep original").unwrap();
    let (sender, cancel) = watch::channel(false);
    let config = fixture.config.clone();
    let destination = path.clone();
    let task = tokio::spawn(async move {
        backup(
            config,
            options(BackupFormat::Custom, BackupContent::All),
            &destination,
            cancel,
        )
        .await
    });
    wait_for_tool(&observer, true).await;
    sender.send(true).unwrap();
    assert!(
        task.await
            .unwrap()
            .err()
            .unwrap()
            .message
            .contains("cancelled")
    );
    wait_for_tool(&observer, false).await;
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "keep original");
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    service.execute("ROLLBACK".into()).await.unwrap();
    let sql = directory.path().join("slow.sql");
    std::fs::write(
        &sql,
        "CREATE TABLE cancel_restore(id int); SELECT pg_sleep(30);",
    )
    .unwrap();
    let config = fixture.config.clone();
    let selected = restore_options(&sql).await;
    let (sender, cancel) = watch::channel(false);
    let task = tokio::spawn(async move { restore(config, selected, cancel).await });
    wait_for_tool(&observer, true).await;
    sender.send(true).unwrap();
    assert!(
        task.await
            .unwrap()
            .err()
            .unwrap()
            .message
            .contains("cancelled")
    );
    wait_for_tool(&observer, false).await;
    assert!(
        service
            .execute("SELECT to_regclass('cancel_restore')".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0]
            .is_null()
    );
}

async fn wait_for_tool(observer: &fieldwork_lib::database::DatabaseService, present: bool) {
    for _ in 0..100 {
        let count = observer.execute("SELECT count(*) FROM pg_stat_activity WHERE application_name='BirdSQL PostgreSQL Tools'".into()).await.unwrap();
        let active = count.statements[0].rows[0][0].as_str() != Some("0");
        if active == present {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("tool session presence did not become {present}");
}

#[tokio::test]
async fn archive_restore_failure_rolls_back_earlier_objects() {
    let (source, original) = PostgresFixture::start().await;
    original.execute("CREATE TABLE a_created_first(id int); CREATE TABLE z_conflict(id int); INSERT INTO a_created_first VALUES (1)".into()).await.unwrap();
    let (target, restored) = PostgresFixture::start().await;
    restored
        .execute("CREATE TABLE z_conflict(id int); INSERT INTO z_conflict VALUES(7)".into())
        .await
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("backup.dump");
    let (_sender, cancel) = watch::channel(false);
    backup(
        source.config.clone(),
        options(BackupFormat::Custom, BackupContent::All),
        &path,
        cancel.clone(),
    )
    .await
    .unwrap();
    assert!(
        restore(target.config.clone(), restore_options(&path).await, cancel)
            .await
            .is_err()
    );
    assert!(
        restored
            .execute("SELECT to_regclass('a_created_first')".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0]
            .is_null()
    );
    assert_eq!(
        restored
            .execute("SELECT id FROM z_conflict".into())
            .await
            .unwrap()
            .statements[0]
            .rows[0][0]
            .as_str(),
        Some("7")
    );
}

#[tokio::test]
async fn directory_parallel_selected_and_globals_backups_restore_only_what_was_chosen() {
    let (source, original) = PostgresFixture::start().await;
    original.execute("CREATE TABLE birds(id int PRIMARY KEY, name text); INSERT INTO birds VALUES(1,'robin'); CREATE TABLE nests(id int PRIMARY KEY); INSERT INTO nests VALUES(7); SELECT lo_from_bytea(0, 'synthetic large object'::bytea)".into()).await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let (_sender, cancel) = watch::channel(false);
    let path = directory.path().join("archive");
    let mut parallel = options(BackupFormat::Directory, BackupContent::All);
    parallel.jobs = Some(2);
    let completed = backup(
        source.config.clone(),
        parallel.clone(),
        &path,
        cancel.clone(),
    )
    .await
    .unwrap();
    assert!(
        backup(source.config.clone(), parallel, &path, cancel.clone())
            .await
            .err()
            .unwrap()
            .message
            .contains("new folder name")
    );
    let mut rejected = options(BackupFormat::Custom, BackupContent::All);
    rejected.jobs = Some(2);
    assert!(
        backup(
            source.config.clone(),
            rejected,
            &directory.path().join("no.dump"),
            cancel.clone()
        )
        .await
        .is_err()
    );
    assert_eq!(
        std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&path).unwrap().permissions())
            & 0o777,
        0o700
    );
    let outside = directory.path().join("unrelated");
    std::fs::write(&outside, b"outside the selected folder").unwrap();
    std::os::unix::fs::symlink(&outside, path.join("unrelated-link")).unwrap();
    let file = inspect_backup(path.clone()).await.unwrap();
    assert_eq!(file.format, BackupFormat::Directory);
    assert!(completed.bytes > std::fs::metadata(path.join("toc.dat")).unwrap().len());
    assert_eq!(file.bytes, completed.bytes);
    let entries = list_backup(file, Some(tool("pg_restore"))).await.unwrap();
    let birds: Vec<u32> = entries
        .iter()
        .filter(|entry| entry.label.contains(" birds"))
        .map(|entry| entry.id)
        .collect();
    assert!(birds.len() >= 2 && birds.len() < entries.len());

    let (target, restored) = PostgresFixture::start().await;
    let mut selected = restore_options(&path).await;
    selected.selected = Some(vec![u32::MAX]);
    assert!(
        restore(target.config.clone(), selected.clone(), cancel.clone())
            .await
            .is_err()
    );
    selected.selected = Some(birds);
    restore(target.config.clone(), selected, cancel.clone())
        .await
        .unwrap();
    let tables = restored
        .execute("SELECT (SELECT name FROM birds), to_regclass('public.nests')::text".into())
        .await
        .unwrap();
    assert_eq!(tables.statements[0].rows[0][0].as_str(), Some("robin"));
    assert!(tables.statements[0].rows[0][1].is_null());

    let (target, restored) = PostgresFixture::start().await;
    let mut jobs = restore_options(&path).await;
    jobs.jobs = Some(2);
    restore(target.config.clone(), jobs, cancel.clone())
        .await
        .unwrap();
    let count = restored
        .execute("SELECT (SELECT count(*) FROM birds) + (SELECT count(*) FROM nests)".into())
        .await
        .unwrap();
    assert_eq!(count.statements[0].rows[0][0].as_str(), Some("2"));

    let reviewed = restore_options(&path).await;
    let payload = std::fs::read_dir(&path)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|file| {
            file.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("blob_")
        })
        .unwrap();
    std::fs::rename(payload, directory.path().join("moved-payload")).unwrap();
    let error = restore(target.config.clone(), reviewed, cancel.clone())
        .await
        .err()
        .unwrap();
    assert!(error.message.contains("backup changed after selection"));

    original
        .execute("CREATE ROLE birdsql_globals_probe NOLOGIN".into())
        .await
        .unwrap();
    let mut globals = options(BackupFormat::Plain, BackupContent::All);
    globals.globals = true;
    globals.export.pg_dump_path = Some(tool("pg_dumpall"));
    let script = directory.path().join("globals.sql");
    backup(source.config.clone(), globals, &script, cancel.clone())
        .await
        .unwrap();
    let text = std::fs::read_to_string(&script).unwrap();
    assert!(text.contains("birdsql_globals_probe") && !text.contains("CREATE TABLE"));

    let filtered_script = directory.path().join("globals_filtered.sql");
    let filtered_text: String = text
        .lines()
        .filter(|line| !line.contains("fieldwork_test"))
        .map(|line| format!("{line}\n"))
        .collect();
    std::fs::write(&filtered_script, filtered_text).unwrap();

    let globals_restore = restore_options(&filtered_script).await;
    restore(target.config.clone(), globals_restore, cancel.clone())
        .await
        .unwrap();
    let roles = restored
        .execute("SELECT rolname FROM pg_roles WHERE rolname = 'birdsql_globals_probe'".into())
        .await
        .unwrap();
    assert_eq!(
        roles.statements[0].rows[0][0].as_str(),
        Some("birdsql_globals_probe")
    );

    let dash_path = directory.path().join("-leading-dash.dump");
    backup(
        source.config.clone(),
        options(BackupFormat::Custom, BackupContent::All),
        &dash_path,
        cancel.clone(),
    )
    .await
    .unwrap();
    let dash_file = inspect_backup(dash_path.clone()).await.unwrap();
    let dash_entries = list_backup(dash_file, Some(tool("pg_restore")))
        .await
        .unwrap();
    assert!(!dash_entries.is_empty());
    let (dash_target, _) = PostgresFixture::start().await;
    let dash_restore = restore_options(&dash_path).await;
    restore(dash_target.config.clone(), dash_restore, cancel)
        .await
        .unwrap();
}
