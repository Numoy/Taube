use super::*;

#[test]
fn launcher_uses_the_installed_cli_without_adding_project_context() {
    let scratch = tempfile::tempdir().unwrap();
    let cmd = command(Path::new("/fixture/claude"), scratch.path());
    assert_eq!(cmd.get_cwd().unwrap(), scratch.path().as_os_str());
    let args: Vec<_> = cmd
        .get_argv()
        .iter()
        .map(|arg| arg.to_str().unwrap())
        .collect();
    assert_eq!(
        args,
        [
            "/fixture/claude",
            "--safe-mode",
            "--strict-mcp-config",
            "--tools",
            "",
            "--disallowedTools",
            "mcp__*"
        ]
    );
    for key in [
        "PGPASSWORD",
        "BIRDSQL_CREDENTIAL_BROKER",
        "TAURI_SIGNING_PRIVATE_KEY",
        "DATABASE_URL",
        "GITHUB_TOKEN",
        "SSH_AUTH_SOCK",
        "CLAUDE_PROJECT_DIR",
    ] {
        assert!(!cli_environment(key));
    }
    for key in [
        "HOME",
        "ANTHROPIC_API_KEY",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "AWS_PROFILE",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "CLAUDE_CODE_USE_FOUNDRY",
        "AZURE_TENANT_ID",
    ] {
        assert!(cli_environment(key));
    }
    assert!(terminal_size(0, 20).is_err());
    assert!(terminal_size(80, 257).is_err());
}

#[cfg(unix)]
fn fixture(workspace: &Path) -> Result<CommandBuilder, String> {
    let mut cmd = CommandBuilder::new("/bin/sh");
    cmd.cwd(workspace);
    cmd.args(["-c", "test -t 0 && test -t 1 && test -t 2 || exit 7; stty -echo; printf 'READY\\n'; IFS= read -r line; stty size; printf 'received=%s\\n' \"$line\""]);
    Ok(cmd)
}

#[cfg(unix)]
async fn until(state: &ClaudeTerminals, owner: &str, id: u64, marker: &str) -> String {
    tokio::time::timeout(std::time::Duration::from_secs(8), async {
        let mut bytes = vec![];
        loop {
            bytes.extend(
                state
                    .read(owner, id)
                    .await
                    .unwrap()
                    .expect("unexpected EOF"),
            );
            if String::from_utf8_lossy(&bytes).contains(marker) {
                return String::from_utf8(bytes).unwrap();
            }
        }
    })
    .await
    .expect("timed out waiting for fixture")
}

#[cfg(unix)]
#[tokio::test]
async fn interactive_session_owns_its_terminal_input_size_and_directory() {
    let state = ClaudeTerminals::default();
    let (_authorizer, grant) = watch::channel(10);
    let mut directory = None;
    let session = state
        .launch(
            "one",
            terminal_size(80, 24).unwrap(),
            grant.clone(),
            |workspace| {
                assert!(workspace.read_dir().unwrap().next().is_none());
                directory = Some(workspace.to_owned());
                fixture(workspace)
            },
        )
        .unwrap();
    assert!(
        state
            .launch("one", terminal_size(80, 24).unwrap(), grant, fixture)
            .is_err()
    );
    until(&state, "one", session, "READY").await;
    assert!(state.read("two", session).await.is_err());
    assert!(
        state
            .write("two", session, b"other\n".to_vec())
            .await
            .is_err()
    );
    assert!(state.resize("two", session, 40, 20).is_err());
    state.close("two", session);
    state.resize("one", session, 94, 31).unwrap();
    state
        .write("one", session, "tést row\r".as_bytes().to_vec())
        .await
        .unwrap();
    let output = until(&state, "one", session, "received=tést row").await;
    assert!(output.contains("31 94"), "{output}");
    while state.read("one", session).await.unwrap().is_some() {}
    assert!(!directory.unwrap().exists());
    assert!(state.write("one", session, vec![1]).await.is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn revocation_and_window_destruction_release_only_the_owned_session() {
    let state = ClaudeTerminals::default();
    let (authorizer, grant) = watch::channel(1);
    let size = terminal_size(56, 12).unwrap();
    let one = state.launch("one", size, grant.clone(), fixture).unwrap();
    let two = state.launch("two", size, grant, fixture).unwrap();
    until(&state, "one", one, "READY").await;
    until(&state, "two", two, "READY").await;
    state.close_window("one");
    assert!(state.read("one", one).await.is_err());
    let stale = authorizer.subscribe();
    authorizer.send_replace(2);
    assert!(state.write("two", two, b"x".to_vec()).await.is_err());
    assert!(state.launch("one", size, stale, fixture).is_err());
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while state.0.lock().unwrap().contains_key("two") {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let fresh = state
        .launch("two", size, authorizer.subscribe(), fixture)
        .unwrap();
    state.close("two", two);
    until(&state, "two", fresh, "READY").await;
    state.close_window("two");
}

#[cfg(unix)]
#[tokio::test]
async fn large_paste_waits_for_the_terminal_to_consume_input() {
    let state = ClaudeTerminals::default();
    let (_authorizer, grant) = watch::channel(0);
    let id = state.launch("paste", terminal_size(80, 24).unwrap(), grant, |workspace| {
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.cwd(workspace);
        cmd.args(["-c", "stty raw -echo; printf 'READY\\n'; sleep 0.3; head -c 196608 | wc -c; printf 'DONE\\n'"]);
        Ok(cmd)
    }).unwrap();
    until(&state, "paste", id, "READY").await;
    tokio::time::timeout(std::time::Duration::from_secs(8), async {
        for _ in 0..24 {
            state.write("paste", id, vec![b'x'; CHUNK]).await.unwrap();
        }
    })
    .await
    .unwrap();
    assert!(until(&state, "paste", id, "DONE").await.contains("196608"));
    state.close_window("paste");
}
