use fieldwork_lib::completion_learning::CompletionLearning;
use std::fs;
use std::sync::Arc;

fn key(value: usize) -> String {
    format!("{value:032x}")
}

#[test]
fn accepted_choices_persist_with_recent_frequency_and_idempotent_retries() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("learning.json");
    let service = CompletionLearning::default();
    for at in 0..10 {
        service
            .record(&path, key(0), key(1), key(at % 2), key(100 + at))
            .unwrap();
    }
    let before = service.load(&path).unwrap();
    let after = service
        .record(&path, key(0), key(1), key(1), key(109))
        .unwrap();
    assert_eq!(before.revision, after.revision);
    assert_eq!(after.contexts[0].sequence, 10);
    assert_eq!(after.contexts[0].recent.len(), 7);
    assert_eq!(
        after.contexts[0]
            .recent
            .iter()
            .filter(|value| **value == key(1))
            .count(),
        4
    );
    let restarted = CompletionLearning::default().load(&path).unwrap();
    assert_eq!(restarted.contexts[0].sequence, 10);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[test]
fn project_source_and_context_buckets_are_independent() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("learning.json");
    let service = CompletionLearning::default();
    for (scope, context, candidate) in [(0, 1, 10), (2, 1, 11), (0, 3, 12)] {
        service
            .record(
                &path,
                key(scope),
                key(context),
                key(candidate),
                key(100 + candidate),
            )
            .unwrap();
    }
    let state = service.load(&path).unwrap();
    assert_eq!(state.contexts.len(), 3);
    assert!(
        state
            .contexts
            .iter()
            .all(|value| value.sequence == 1 && value.values.len() == 1)
    );
}

#[test]
fn concurrent_windows_share_an_atomic_serialized_store() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("learning.json");
    let service = Arc::new(CompletionLearning::default());
    let threads: Vec<_> = (0..16)
        .map(|at| {
            let service = Arc::clone(&service);
            let path = path.clone();
            std::thread::spawn(move || {
                service
                    .record(&path, key(0), key(1), key(at), key(100 + at))
                    .unwrap()
            })
        })
        .collect();
    for thread in threads {
        thread.join().unwrap();
    }
    let state = service.load(&path).unwrap();
    assert_eq!(state.revision, 16);
    assert_eq!(state.contexts[0].sequence, 16);
    assert_eq!(state.seen.len(), 16);
}

#[test]
fn disable_and_reset_preserve_the_setting_and_do_not_relearn_while_disabled() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("learning.json");
    let service = CompletionLearning::default();
    service
        .record(&path, key(0), key(1), key(2), key(3))
        .unwrap();
    let disabled = service.configure(&path, Some(false), false).unwrap();
    let ignored = service
        .record(&path, key(0), key(1), key(2), key(4))
        .unwrap();
    assert_eq!(ignored.revision, disabled.revision);
    assert_eq!(ignored.contexts[0].sequence, 1);
    let reset = service.configure(&path, None, true).unwrap();
    assert!(!reset.enabled);
    assert!(reset.contexts.is_empty());
    assert!(reset.seen.is_empty());
    service.configure(&path, Some(true), false).unwrap();
    assert_eq!(
        service
            .record(&path, key(0), key(1), key(2), key(5))
            .unwrap()
            .contexts[0]
            .sequence,
        1
    );
}

#[test]
fn bounds_evict_old_contexts_values_and_seen_choices() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("learning.json");
    let service = CompletionLearning::default();
    for at in 0..260 {
        service
            .record(&path, key(0), key(at), key(at), key(1000 + at))
            .unwrap();
    }
    for at in 0..68 {
        service
            .record(&path, key(0), key(259), key(at), key(2000 + at))
            .unwrap();
    }
    let state = service.load(&path).unwrap();
    assert_eq!(state.contexts.len(), 256);
    assert_eq!(state.seen.len(), 64);
    let latest = state.contexts.last().unwrap();
    assert_eq!(latest.values.len(), 64);
    assert_eq!(latest.recent.len(), 7);
    assert_eq!(latest.sequence, 69);
    assert!(!state.contexts.iter().any(|value| value.context == key(0)));
}

#[test]
fn invalid_input_and_corrupt_files_do_not_overwrite_existing_statistics() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("learning.json");
    let service = CompletionLearning::default();
    service
        .record(&path, key(0), key(1), key(2), key(3))
        .unwrap();
    let before = fs::read(&path).unwrap();
    assert!(
        service
            .record(&path, "SELECT password".into(), key(1), key(2), key(4))
            .is_err()
    );
    assert_eq!(fs::read(&path).unwrap(), before);
    fs::write(&path, b"invalid").unwrap();
    assert!(service.load(&path).is_err());
    assert!(
        service
            .record(&path, key(0), key(1), key(2), key(5))
            .is_err()
    );
    assert_eq!(fs::read(&path).unwrap(), b"invalid");
    let recovered = service.configure(&path, Some(false), true).unwrap();
    assert!(!recovered.enabled);
    assert!(recovered.contexts.is_empty());
}

#[test]
fn failed_atomic_replacement_preserves_destination_and_cleans_temporary_files() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("learning.json");
    fs::create_dir(&path).unwrap();
    fs::write(path.join("owned"), b"retained").unwrap();
    assert!(
        CompletionLearning::default()
            .configure(&path, None, true)
            .is_err()
    );
    assert_eq!(fs::read(path.join("owned")).unwrap(), b"retained");
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn corrupt_store_reset_retains_a_monotonic_revision_for_all_open_windows() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("learning.json");
    let service = CompletionLearning::default();
    for at in 0..10 {
        service
            .record(&path, key(0), key(1), key(2), key(100 + at))
            .unwrap();
    }
    let first_window = service.load(&path).unwrap();
    let second_window = service.load(&path).unwrap();
    fs::write(&path, b"corrupt").unwrap();
    assert!(
        service
            .record(&path, key(0), key(1), key(2), key(200))
            .is_err()
    );
    let recovered = service.configure(&path, None, true).unwrap();
    assert!(
        recovered.revision > first_window.revision && recovered.revision > second_window.revision
    );
    assert!(recovered.contexts.is_empty());
    let next = service
        .record(&path, key(0), key(1), key(3), key(201))
        .unwrap();
    assert!(next.revision > recovered.revision);
    assert_eq!(next.contexts[0].sequence, 1);
}
