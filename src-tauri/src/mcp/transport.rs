use super::{DATABASE_TOOLS, DATABASE_TOOLS_NEED_APPLICATION, execute, tools};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs::{self, File, Permissions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub(super) const SOCKET: &str = "mcp.sock";
pub(super) const LOCK: &str = "mcp.lock";
const REQUEST_LIMIT: u64 = 8 * 1024 * 1024;

pub(super) fn answer(
    stream: &UnixStream,
    run: &impl Fn(&str, &Value) -> Result<Value, String>,
) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut line = String::new();
    BufReader::new(stream.take(REQUEST_LIMIT)).read_line(&mut line)?;
    let request: Value = serde_json::from_str(&line).unwrap_or_default();
    let reply = match run(
        request["tool"].as_str().unwrap_or_default(),
        &request["arguments"],
    ) {
        Ok(value) => json!({ "ok": value }),
        Err(error) => json!({ "error": error }),
    };
    let mut stream = stream;
    writeln!(stream, "{reply}")
}

fn serve_socket(listener: &UnixListener, run: &impl Fn(&str, &Value) -> Result<Value, String>) {
    for stream in listener.incoming().flatten() {
        let _ = answer(&stream, run);
    }
}

pub fn listen(
    directory: PathBuf,
    run: impl Fn(&str, &Value) -> Result<Value, String> + Send + 'static,
) {
    std::thread::spawn(move || {
        if fs::create_dir_all(&directory).is_err()
            || fs::set_permissions(&directory, Permissions::from_mode(0o700)).is_err()
        {
            return;
        }
        let Ok(lock) = File::create(directory.join(LOCK)) else {
            return;
        };
        if lock.lock().is_err() {
            return;
        }
        std::mem::forget(lock);
        let socket = directory.join(SOCKET);
        let _ = fs::remove_file(&socket);
        let Ok(listener) = UnixListener::bind(&socket) else {
            return;
        };
        if fs::set_permissions(&socket, Permissions::from_mode(0o600)).is_ok() {
            serve_socket(&listener, &run);
        }
    });
}

fn request(socket: &Path, tool: &str, arguments: &Value) -> Option<Result<Value, String>> {
    let mut stream = UnixStream::connect(socket).ok()?;
    let unanswered = |_| "BirdSQL did not answer. Retry.".to_string();
    Some((|| {
        writeln!(
            stream,
            "{}",
            json!({ "tool": tool, "arguments": arguments })
        )
        .map_err(unanswered)?;
        let mut line = String::new();
        BufReader::new(&stream)
            .read_line(&mut line)
            .map_err(unanswered)?;
        let reply: Value =
            serde_json::from_str(&line).map_err(|_| "BirdSQL did not answer. Retry.")?;
        match reply.get("ok") {
            Some(value) => Ok(value.clone()),
            None => Err(reply["error"]
                .as_str()
                .unwrap_or("BirdSQL did not answer. Retry.")
                .to_string()),
        }
    })())
}

pub(super) fn dispatch(directory: &Path, tool: &str, arguments: &Value) -> Result<Value, String> {
    if let Some(reply) = request(&directory.join(SOCKET), tool, arguments) {
        return reply;
    }
    if DATABASE_TOOLS.contains(&tool) {
        return Err(DATABASE_TOOLS_NEED_APPLICATION.into());
    }
    let lock = fs::create_dir_all(directory)
        .and_then(|()| File::create(directory.join(LOCK)))
        .map_err(|_| "The BirdSQL data directory is unavailable.".to_string())?;
    lock.try_lock().map_err(|_| {
        "BirdSQL is running but its project service is unreachable. Quit BirdSQL and retry."
            .to_string()
    })?;
    execute(directory, &BTreeSet::new(), tool, arguments).map(|(result, _)| result)
}

pub(super) fn respond(directory: &Path, line: &str) -> Option<Value> {
    let Ok(message) = serde_json::from_str::<Value>(line) else {
        return (!line.trim().is_empty()).then(|| {
            json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } })
        });
    };
    let id = message.get("id")?.clone();
    let parameters = &message["params"];
    let result = match message["method"].as_str().unwrap_or_default() {
        "initialize" => json!({
            "protocolVersion": parameters["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "birdsql", "version": env!("CARGO_PKG_VERSION") }
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => {
            let (text, failed) = match dispatch(
                directory,
                parameters["name"].as_str().unwrap_or_default(),
                &parameters["arguments"],
            ) {
                Ok(value) => (value.to_string(), false),
                Err(error) => (error, true),
            };
            json!({ "content": [{ "type": "text", "text": text }], "isError": failed })
        }
        _ => {
            return Some(
                json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Method not found" } }),
            );
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

pub fn serve_stdio(directory: &Path) {
    let mut output = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if let Some(reply) = respond(directory, &line)
            && writeln!(output, "{reply}")
                .and_then(|()| output.flush())
                .is_err()
        {
            break;
        }
    }
}
