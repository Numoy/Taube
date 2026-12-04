use crate::ai::grants::{self, Agent};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Manager, State};
use tempfile::TempDir;
use tokio::sync::{Mutex as AsyncMutex, mpsc, oneshot, watch};

static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);
const CHUNK: usize = 8192;
const CLOSED: &str = "This terminal session has ended.";
const UNAVAILABLE: &str = "The terminal is unavailable.";

type Output = Arc<AsyncMutex<mpsc::Receiver<Vec<u8>>>>;

struct Session {
    id: u64,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    input: mpsc::Sender<Vec<u8>>,
    output: Output,
    grant: watch::Receiver<u64>,
    _workspace: TempDir,
    _closed: oneshot::Sender<()>,
}

impl Drop for Session {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            #[cfg(unix)]
            if let Some(pid) = self
                .child
                .process_id()
                .and_then(|n| i32::try_from(n).ok())
                .filter(|&pid| pid > 0)
            {
                use nix::sys::signal::{Signal, killpg};
                use nix::unistd::Pid;
                let _ = killpg(Pid::from_raw(pid), Signal::SIGKILL);
            }
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn terminal_size(cols: u16, rows: u16) -> Result<PtySize, String> {
    if !(1..=512).contains(&cols) || !(1..=256).contains(&rows) {
        return Err("The terminal dimensions are out of range.".into());
    }
    Ok(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })
}

fn cli_environment(name: &str) -> bool {
    matches!(
        name,
        "HOME"
            | "USER"
            | "LOGNAME"
            | "SHELL"
            | "PATH"
            | "LANG"
            | "TMPDIR"
            | "TMP"
            | "TEMP"
            | "SystemRoot"
            | "USERPROFILE"
            | "APPDATA"
            | "LOCALAPPDATA"
            | "HTTP_PROXY"
            | "HTTPS_PROXY"
            | "NO_PROXY"
            | "ALL_PROXY"
            | "http_proxy"
            | "https_proxy"
            | "no_proxy"
            | "all_proxy"
            | "SSL_CERT_FILE"
            | "SSL_CERT_DIR"
            | "NODE_EXTRA_CA_CERTS"
            | "NODE_USE_SYSTEM_CA"
            | "REQUESTS_CA_BUNDLE"
            | "CLAUDE_CONFIG_DIR"
            | "CLAUDE_CODE_OAUTH_TOKEN"
            | "XDG_CONFIG_HOME"
            | "XDG_CACHE_HOME"
            | "XDG_DATA_HOME"
            | "XDG_RUNTIME_DIR"
    ) || [
        "LC_",
        "ANTHROPIC_",
        "CLAUDE_CODE_USE_",
        "CLAUDE_CODE_CLIENT_",
        "AWS_",
        "GOOGLE_",
        "GCLOUD_",
        "CLOUDSDK_",
        "VERTEX_",
        "AZURE_",
        "FOUNDRY_",
    ]
    .iter()
    .any(|prefix| name.starts_with(prefix))
}

fn command(program: &Path, workspace: &Path) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(program);
    for (name, _) in std::env::vars_os() {
        if !name.to_str().is_some_and(cli_environment) {
            cmd.env_remove(name);
        }
    }
    let inherited_path = std::env::var_os("PATH").unwrap_or_default();
    let paths = program
        .parent()
        .into_iter()
        .map(Path::to_owned)
        .chain(std::env::split_paths(&inherited_path).filter(|p| p.is_absolute()))
        .chain(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(Into::into));
    if let Ok(path) = std::env::join_paths(paths) {
        cmd.env("PATH", path);
    }
    cmd.cwd(workspace);
    cmd.env("PWD", workspace);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.args([
        "--safe-mode",
        "--strict-mcp-config",
        "--tools",
        "",
        "--disallowedTools",
        "mcp__*",
    ]);
    cmd
}

#[derive(Default, Clone)]
pub(crate) struct ClaudeTerminals(Arc<Mutex<HashMap<String, Session>>>);

impl ClaudeTerminals {
    fn launch(
        &self,
        owner: &str,
        size: PtySize,
        mut grant: watch::Receiver<u64>,
        build: impl FnOnce(&Path) -> Result<CommandBuilder, String>,
    ) -> Result<u64, String> {
        let mut sessions = self.0.lock().map_err(|_| UNAVAILABLE)?;
        if sessions.contains_key(owner) {
            return Err(
                "End this window’s current terminal session before starting another.".into(),
            );
        }
        let workspace = tempfile::Builder::new()
            .prefix("birdsql-claude-")
            .tempdir()
            .map_err(|_| "Could not create an empty terminal workspace.")?;
        let cmd = build(workspace.path())?;
        let pair = native_pty_system()
            .openpty(size)
            .map_err(|_| "Could not open a native terminal.")?;
        let mut reader = pair.master.try_clone_reader().map_err(|_| UNAVAILABLE)?;
        let mut writer = pair.master.take_writer().map_err(|_| UNAVAILABLE)?;
        if !matches!(grant.has_changed(), Ok(false)) {
            return Err("Review the updated assistant permissions before starting.".into());
        }
        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|_| "Could not start the installed Claude Code executable.")?;
        drop(pair.slave);
        let (input, mut incoming) = mpsc::channel::<Vec<u8>>(16);
        let (outgoing, output) = mpsc::channel(8);
        let (closed, ended) = oneshot::channel();
        let id = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
        let write_grant = grant.clone();
        sessions.insert(
            owner.into(),
            Session {
                id,
                master: pair.master,
                child,
                input,
                output: Arc::new(AsyncMutex::new(output)),
                grant: grant.clone(),
                _workspace: workspace,
                _closed: closed,
            },
        );
        drop(sessions);
        tauri::async_runtime::spawn_blocking(move || {
            while let Some(bytes) = incoming.blocking_recv() {
                if !matches!(write_grant.has_changed(), Ok(false))
                    || writer.write_all(&bytes).is_err()
                    || writer.flush().is_err()
                {
                    break;
                }
            }
        });
        tauri::async_runtime::spawn_blocking(move || {
            let mut buffer = [0; CHUNK];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(count) => {
                        if outgoing.blocking_send(buffer[..count].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        });
        let state = self.clone();
        let owner = owner.to_owned();
        tauri::async_runtime::spawn(async move {
            tokio::select! { _ = grant.changed() => state.close(&owner, id), _ = ended => {} }
        });
        Ok(id)
    }

    fn access<T>(
        &self,
        owner: &str,
        id: u64,
        f: impl FnOnce(&Session) -> Result<T, String>,
    ) -> Result<T, String> {
        let sessions = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let s = sessions
            .get(owner)
            .filter(|s| s.id == id && matches!(s.grant.has_changed(), Ok(false)))
            .ok_or(CLOSED)?;
        f(s)
    }

    async fn read(&self, owner: &str, id: u64) -> Result<Option<Vec<u8>>, String> {
        let output = self.access(owner, id, |s| Ok(s.output.clone()))?;
        let bytes = output.lock().await.recv().await;
        self.access(owner, id, |_| Ok(()))?;
        if bytes.is_none() {
            self.close(owner, id);
        }
        Ok(bytes)
    }

    async fn write(&self, owner: &str, id: u64, bytes: Vec<u8>) -> Result<(), String> {
        if bytes.len() > CHUNK {
            return Err("The terminal input chunk is too large.".into());
        }
        let input = self.access(owner, id, |s| Ok(s.input.clone()))?;
        input.send(bytes).await.map_err(|_| CLOSED.to_owned())
    }

    fn resize(&self, owner: &str, id: u64, cols: u16, rows: u16) -> Result<(), String> {
        let size = terminal_size(cols, rows)?;
        self.access(owner, id, |s| {
            s.master
                .resize(size)
                .map_err(|_| "Could not resize the terminal.".into())
        })
    }

    fn close(&self, owner: &str, id: u64) {
        let removed = self.0.lock().ok().and_then(|mut sessions| {
            if sessions.get(owner).is_some_and(|s| s.id == id) {
                sessions.remove(owner)
            } else {
                None
            }
        });
        drop(removed);
    }

    pub(crate) fn close_window(&self, owner: &str) {
        let removed = self
            .0
            .lock()
            .ok()
            .and_then(|mut sessions| sessions.remove(owner));
        drop(removed);
    }

    pub(crate) fn close_all(&self) {
        let removed = self.0.lock().ok().map(|mut sessions| {
            sessions
                .drain()
                .map(|(_, session)| session)
                .collect::<Vec<_>>()
        });
        drop(removed);
    }
}

#[tauri::command]
pub(crate) async fn claude_terminal_start(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, ClaudeTerminals>,
    expected_revision: u64,
    cols: u16,
    rows: u16,
) -> Result<u64, String> {
    let grant = grants::subscribe(&app, Agent::Claude, expected_revision)?;
    state.launch(
        window.label(),
        terminal_size(cols, rows)?,
        grant,
        |workspace| {
            if app.get_webview_window(window.label()).is_none() {
                return Err(CLOSED.into());
            }
            let program = crate::ai::installed::detect("claude")
                .ok_or("Install Claude Code to start a terminal session.")?;
            Ok(command(&program, workspace))
        },
    )
}

#[tauri::command]
pub(crate) async fn claude_terminal_read(
    window: tauri::WebviewWindow,
    state: State<'_, ClaudeTerminals>,
    session: u64,
) -> Result<Option<Vec<u8>>, String> {
    state.read(window.label(), session).await
}

#[tauri::command]
pub(crate) async fn claude_terminal_write(
    window: tauri::WebviewWindow,
    state: State<'_, ClaudeTerminals>,
    session: u64,
    bytes: Vec<u8>,
) -> Result<(), String> {
    state.write(window.label(), session, bytes).await
}

#[tauri::command]
pub(crate) async fn claude_terminal_resize(
    window: tauri::WebviewWindow,
    state: State<'_, ClaudeTerminals>,
    session: u64,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.resize(window.label(), session, cols, rows)
}

#[tauri::command]
pub(crate) async fn claude_terminal_close(
    window: tauri::WebviewWindow,
    state: State<'_, ClaudeTerminals>,
    session: u64,
) -> Result<(), String> {
    state.close(window.label(), session);
    Ok(())
}

#[cfg(test)]
mod tests;
