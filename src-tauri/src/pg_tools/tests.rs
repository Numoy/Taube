use super::*;

#[tokio::test]
async fn cancellation_is_scoped_to_the_request_and_window() {
    let jobs = ToolOperations::default();
    let first = jobs.start("one", "a".into()).unwrap();
    let second = jobs.start("two", "b".into()).unwrap();
    assert!(jobs.start("one", "other".into()).is_err());
    assert!(!jobs.cancel("one", Some("b")));
    assert!(!*first.cancelled.borrow());
    assert!(jobs.cancel("one", Some("a")));
    assert!(!*second.cancelled.borrow());
    let result = controlled(first.cancelled.clone(), async { Ok(1) }).await;
    assert!(result.unwrap_err().message.contains("cancelled"));
    drop(first);
    assert!(jobs.start("one", "new".into()).is_ok());
}
