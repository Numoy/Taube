pub(super) const SQL_FILE_LIMIT: usize = 2 * 1024 * 1024;

#[derive(serde::Deserialize)]
pub(super) struct SqlFileBaseline {
    path: std::path::PathBuf,
    sql: String,
}

#[derive(serde::Serialize)]
pub(super) struct SqlFile {
    path: String,
    name: String,
    sql: String,
}

#[derive(serde::Serialize)]
pub(super) struct SavedSqlFile {
    path: String,
    name: String,
}

fn sql_file_identity(path: &std::path::Path) -> Result<SavedSqlFile, String> {
    if !path.is_absolute() {
        return Err("Select an absolute SQL file path.".into());
    }
    let name = path
        .file_name()
        .ok_or_else(|| "The SQL file requires a file name.".to_string())?
        .to_string_lossy()
        .into_owned();
    Ok(SavedSqlFile {
        path: path.to_string_lossy().into_owned(),
        name,
    })
}

pub(super) fn read(path: &std::path::Path) -> Result<SqlFile, String> {
    let identity = sql_file_identity(path)?;
    let metadata = std::fs::metadata(path)
        .map_err(|_| "The selected SQL file could not be opened.".to_string())?;
    if !metadata.is_file() {
        return Err("Select a regular SQL file.".into());
    }
    if metadata.len() > SQL_FILE_LIMIT as u64 {
        return Err("SQL files must be 2 MiB or smaller.".into());
    }
    let file = std::fs::File::open(path)
        .map_err(|_| "The selected SQL file could not be opened.".to_string())?;
    let sql = read_sql_text(&file)?;
    Ok(SqlFile {
        path: identity.path,
        name: identity.name,
        sql: sql.strip_prefix('\u{feff}').unwrap_or(&sql).to_string(),
    })
}

fn read_sql_text(file: &std::fs::File) -> Result<String, String> {
    use std::io::Read;
    let mut bytes = Vec::new();
    file.take(SQL_FILE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The selected SQL file could not be read.".to_string())?;
    if bytes.len() > SQL_FILE_LIMIT {
        return Err("SQL files must be 2 MiB or smaller.".into());
    }
    String::from_utf8(bytes)
        .map_err(|_| "The selected SQL file must use UTF-8 text encoding.".to_string())
}

fn same_destination(path: &std::path::Path, baseline: &std::path::Path) -> bool {
    if path == baseline {
        return true;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let same_file = |a: &std::path::Path, b: &std::path::Path| {
            std::fs::metadata(a)
                .ok()
                .zip(std::fs::metadata(b).ok())
                .is_some_and(|(a, b)| (a.dev(), a.ino()) == (b.dev(), b.ino()))
        };
        same_file(path, baseline)
            || (path.file_name() == baseline.file_name()
                && path
                    .parent()
                    .zip(baseline.parent())
                    .is_some_and(|(a, b)| same_file(a, b)))
    }
    #[cfg(not(unix))]
    {
        path.canonicalize()
            .ok()
            .zip(baseline.canonicalize().ok())
            .is_some_and(|(a, b)| a == b)
    }
}

pub(super) fn write(
    path: &std::path::Path,
    sql: &str,
    baseline: Option<&SqlFileBaseline>,
) -> Result<SavedSqlFile, String> {
    use std::io::Write;
    if sql.len() > SQL_FILE_LIMIT
        || baseline.is_some_and(|original| original.sql.len() > SQL_FILE_LIMIT)
    {
        return Err("SQL files must be 2 MiB or smaller.".into());
    }
    let identity = sql_file_identity(path)?;
    let expected = baseline.filter(|original| same_destination(path, &original.path));
    replace_sql_file(
        path,
        expected.map(|original| original.sql.as_str()),
        |file| file.write_all(sql.as_bytes()),
    )?;
    Ok(identity)
}

fn same_version(original: &std::fs::Metadata, current: &std::fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let version = |metadata: &std::fs::Metadata| {
            (
                metadata.dev(),
                metadata.ino(),
                metadata.len(),
                metadata.mtime(),
                metadata.mtime_nsec(),
                metadata.ctime(),
                metadata.ctime_nsec(),
                metadata.nlink(),
            )
        };
        version(original) == version(current)
    }
    #[cfg(not(unix))]
    {
        original.len() == current.len()
            && original.modified().ok() == current.modified().ok()
            && original.created().ok() == current.created().ok()
    }
}

fn replace_sql_file(
    path: &std::path::Path,
    expected_sql: Option<&str>,
    write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> Result<(), String> {
    use std::fs;
    let destination = match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_symlink() => path
            .canonicalize()
            .map_err(|_| "The SQL file link cannot be resolved. Choose Save As.")?,
        Ok(_) => path.to_owned(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => path.to_owned(),
        Err(_) => return Err("The SQL file could not be inspected.".into()),
    };
    let original = match fs::metadata(&destination) {
        Ok(metadata) if metadata.is_file() => {
            #[cfg(unix)]
            if std::os::unix::fs::MetadataExt::nlink(&metadata) > 1 {
                return Err("This SQL file has multiple hard links. Choose Save As to save a separate file.".into());
            }
            Some(
                fs::File::options()
                    .read(expected_sql.is_some())
                    .write(true)
                    .open(&destination)
                    .map_err(|_| "The SQL file could not be opened for writing.")?,
            )
        }
        Ok(_) => return Err("Select a regular SQL file.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err("The SQL file could not be inspected.".into()),
    };
    let original_version = original
        .as_ref()
        .map(std::fs::File::metadata)
        .transpose()
        .map_err(|_| "The SQL file could not be inspected.")?;
    if let Some(expected) = expected_sql {
        let conflict = "The SQL file changed or was removed since it was opened or last saved. Use Save As with a different name to keep your draft.";
        let text = read_sql_text(original.as_ref().ok_or(conflict)?).map_err(|_| conflict)?;
        let without_bom = text.strip_prefix('\u{feff}').unwrap_or(&text);
        let matches = text == expected
            || without_bom == expected
            || (without_bom.contains('\r')
                && !expected.contains('\r')
                && without_bom.replace("\r\n", "\n").replace('\r', "\n") == expected);
        if !matches {
            return Err(conflict.into());
        }
    }
    let mut staging = tempfile::Builder::new();
    staging.prefix(".birdsql-save-");
    #[cfg(unix)]
    if original.is_none() {
        use std::os::unix::fs::PermissionsExt;
        staging.permissions(fs::Permissions::from_mode(0o666));
    }
    let mut temporary = staging
        .tempfile_in(
            destination
                .parent()
                .ok_or("Select a SQL file destination.")?,
        )
        .map_err(|_| "The SQL file could not be staged for saving.")?;
    write(temporary.as_file_mut()).map_err(|_| "The SQL file could not be saved.")?;
    if let Some(original) = &original {
        #[cfg(target_os = "macos")]
        {
            use nix::libc;
            use std::os::fd::AsRawFd;
            use std::os::unix::fs::MetadataExt;
            if unsafe {
                libc::fcopyfile(
                    original.as_raw_fd(),
                    temporary.as_raw_fd(),
                    std::ptr::null_mut(),
                    libc::COPYFILE_METADATA,
                )
            } != 0
            {
                return Err(
                    "The SQL file's permissions and metadata could not be preserved.".into(),
                );
            }
            let source = original
                .metadata()
                .map_err(|_| "The SQL file could not be inspected.")?;
            let staged = temporary
                .as_file()
                .metadata()
                .map_err(|_| "The staged SQL file could not be inspected.")?;
            if (source.uid(), source.gid()) != (staged.uid(), staged.gid()) {
                return Err(
                    "The SQL file's ownership could not be preserved. Choose Save As.".into(),
                );
            }
            temporary
                .as_file()
                .set_modified(std::time::SystemTime::now())
                .map_err(|_| "The SQL file modification time could not be set.")?;
        }
        #[cfg(not(target_os = "macos"))]
        original
            .metadata()
            .and_then(|metadata| temporary.as_file().set_permissions(metadata.permissions()))
            .map_err(|_| "The SQL file's permissions could not be preserved.")?;
    }
    temporary
        .as_file()
        .sync_all()
        .map_err(|_| "The SQL file could not be saved.")?;
    static PUBLISH: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _publish = PUBLISH
        .lock()
        .map_err(|_| "SQL file saving is unavailable.")?;
    if let Some(version) = &original_version
        && !fs::symlink_metadata(&destination)
            .is_ok_and(|current| current.is_file() && same_version(version, &current))
    {
        return Err("The SQL file changed or was removed while saving. Review the file or choose Save As before trying again.".into());
    }
    if original.is_some() {
        temporary.persist(destination)
    } else {
        temporary.persist_noclobber(destination)
    }
    .map_err(|_| "The SQL file could not be published at its destination.")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{SQL_FILE_LIMIT, read, replace_sql_file, write};

    #[test]
    fn sql_files_round_trip_utf8_and_utf8_bom() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("query.sql");
        let saved = write(&path, "SELECT 'ü';", None).unwrap();
        assert_eq!(saved.name, "query.sql");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let ordinary = directory.path().join("mode-reference.sql");
            std::fs::write(&ordinary, "").unwrap();
            assert_eq!(
                path.metadata().unwrap().permissions().mode(),
                ordinary.metadata().unwrap().permissions().mode()
            );
        }
        assert_eq!(read(&path).unwrap().sql, "SELECT 'ü';");
        std::fs::write(&path, "\u{feff}SELECT 1;").unwrap();
        assert_eq!(read(&path).unwrap().sql, "SELECT 1;");
    }

    #[test]
    fn invalid_or_large_sql_files_are_rejected_before_existing_content_changes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("query.sql");
        std::fs::write(&path, "SELECT 1;").unwrap();
        assert!(write(&path, &"x".repeat(SQL_FILE_LIMIT + 1), None).is_err());
        assert_eq!(read(&path).unwrap().sql, "SELECT 1;");
        std::fs::write(&path, [0xff]).unwrap();
        assert!(read(&path).is_err());
        std::fs::write(&path, "x".repeat(SQL_FILE_LIMIT + 1)).unwrap();
        assert!(read(&path).is_err());
        assert!(read(directory.path()).is_err());
        assert!(write(std::path::Path::new("relative.sql"), "SELECT 1;", None).is_err());
    }

    #[test]
    fn partial_sql_write_leaves_the_original_and_removes_the_temporary_file() {
        use std::io::{Error, Write};
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("query.sql");
        std::fs::write(&path, "SELECT 'original';").unwrap();
        let error = replace_sql_file(&path, None, |file| {
            file.write_all(b"SELECT 'incomplete")?;
            assert_eq!(
                std::fs::read_to_string(&path).unwrap(),
                "SELECT 'original';"
            );
            Err(Error::other("write interrupted"))
        })
        .unwrap_err();
        assert_eq!(error, "The SQL file could not be saved.");
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "SELECT 'original';"
        );
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn concurrent_saves_from_the_same_baseline_publish_only_one_draft() {
        use std::io::Write;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("shared.sql");
        let baseline = "SELECT 1;";
        std::fs::write(&path, baseline).unwrap();
        let staged = std::sync::Barrier::new(2);
        let save = |sql: &str| {
            replace_sql_file(&path, Some(baseline), |file| {
                file.write_all(sql.as_bytes())?;
                staged.wait();
                Ok(())
            })
        };
        let (first, second) = std::thread::scope(|scope| {
            let first = scope.spawn(|| save("SELECT 2;"));
            let second = scope.spawn(|| save("SELECT 3;"));
            (first.join().unwrap(), second.join().unwrap())
        });
        let saved = match (first, second) {
            (Ok(()), Err(_)) => "SELECT 2;",
            (Err(_), Ok(())) => "SELECT 3;",
            result => panic!("Expected exactly one successful save, got {result:?}"),
        };
        assert_eq!(std::fs::read_to_string(&path).unwrap(), saved);
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_replacement_during_sql_save_is_preserved() {
        use std::fs;
        use std::io::Write;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("query.sql");
        fs::write(&path, "SELECT 'original';").unwrap();
        let error = replace_sql_file(&path, None, |file| {
            file.write_all(b"SELECT 'staged';")?;
            let newer = directory.path().join("newer.sql");
            fs::write(&newer, "SELECT 'newer';")?;
            fs::rename(newer, &path)
        })
        .unwrap_err();
        assert!(error.contains("changed or was removed"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "SELECT 'newer';");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_deleted_file_is_not_recreated_by_sql_save() {
        use std::fs;
        use std::io::Write;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("query.sql");
        fs::write(&path, "SELECT 'original';").unwrap();
        let error = replace_sql_file(&path, None, |file| {
            file.write_all(b"SELECT 'staged';")?;
            fs::remove_file(&path)
        })
        .unwrap_err();
        assert!(error.contains("changed or was removed"));
        assert!(!path.exists());
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
    }

    #[test]
    fn an_in_place_change_during_sql_save_is_preserved() {
        use std::fs;
        use std::io::Write;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("query.sql");
        fs::write(&path, "SELECT 1;").unwrap();
        let error = replace_sql_file(&path, None, |file| {
            file.write_all(b"SELECT 'staged';")?;
            fs::write(&path, "SELECT 'updated by another writer';")
        })
        .unwrap_err();
        assert!(error.contains("changed or was removed"));
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "SELECT 'updated by another writer';"
        );
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn sql_save_preserves_the_symlink_target_and_its_permissions() {
        use std::fs;
        use std::os::unix::fs::{PermissionsExt, symlink};
        use std::time::{Duration, SystemTime};
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("query.sql");
        let link = directory.path().join("alias.sql");
        fs::write(&target, "SELECT 1;").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o640)).unwrap();
        symlink("query.sql", &link).unwrap();
        let earlier = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000_000);
        fs::File::open(&target)
            .unwrap()
            .set_modified(earlier)
            .unwrap();
        write(&link, "", None).unwrap();
        assert!(fs::metadata(&target).unwrap().modified().unwrap() > earlier);
        assert_eq!(write(&link, "SELECT 2;", None).unwrap().name, "alias.sql");
        assert_eq!(
            fs::read_link(&link).unwrap(),
            std::path::Path::new("query.sql")
        );
        assert_eq!(
            fs::metadata(&target).unwrap().permissions().mode() & 0o777,
            0o640
        );
        assert_eq!(fs::read_to_string(&target).unwrap(), "SELECT 2;");
        let hard_link = directory.path().join("hard-link.sql");
        fs::hard_link(&target, &hard_link).unwrap();
        assert!(write(&link, "SELECT 3;", None).is_err());
        assert_eq!(fs::read_to_string(&hard_link).unwrap(), "SELECT 2;");
        assert_eq!(fs::read_to_string(&link).unwrap(), "SELECT 2;");
        fs::remove_file(&target).unwrap();
        assert!(write(&link, "SELECT 4;", None).is_err());
        assert!(link.is_symlink());
        assert!(!target.exists());
    }
}
