use super::{DATABASE_TOOLS, DATABASE_TOOLS_NEED_APPLICATION, execute, tools};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs::{self, File, Permissions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub(super) const SOCKET: &str = "mcp.sock";
pub(super) const LOCK: &str = "mcp.lock";
const REQUEST_LIMIT: u64 = 8 * 1024 * 1024;
const MAX_SOCKET_WORKERS: usize = 8;

fn read_bounded_line(reader: &mut impl BufRead, limit: u64) -> io::Result<Option<String>> {
    let mut bytes = Vec::new();
    let count = reader.take(limit + 1).read_until(b'\n', &mut bytes)?;
    if count == 0 {
        return Ok(None);
    }
    if bytes.len() as u64 > limit || (!bytes.ends_with(b"\n") && bytes.len() as u64 == limit) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Request exceeds size limit.",
        ));
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Request must be UTF-8."))
}

pub(super) fn answer(
    stream: &UnixStream,
    run: &impl Fn(&str, &Value) -> Result<Value, String>,
) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    let mut reader = BufReader::new(stream);
    let reply = match read_bounded_line(&mut reader, REQUEST_LIMIT) {
        Ok(Some(line)) => {
            let request: Value = serde_json::from_str(&line).unwrap_or_default();
            match run(
                request["tool"].as_str().unwrap_or_default(),
                &request["arguments"],
            ) {
                Ok(value) => json!({ "ok": value }),
                Err(error) => json!({ "error": error }),
            }
        }
        Ok(None) => json!({ "error": "Empty request." }),
        Err(error) => json!({ "error": error.to_string() }),
    };
    let mut stream = stream;
    writeln!(stream, "{reply}")
}

fn serve_socket(
    listener: &UnixListener,
    run: Arc<impl Fn(&str, &Value) -> Result<Value, String> + Send + Sync + 'static>,
) {
    let active = Arc::new((Mutex::new(0usize), std::sync::Condvar::new()));
    for stream in listener.incoming().flatten() {
        let Ok(mut guard) = active.0.lock() else {
            break;
        };
        while *guard >= MAX_SOCKET_WORKERS {
            let Ok(next) = active.1.wait(guard) else {
                return;
            };
            guard = next;
        }
        *guard += 1;
        drop(guard);
        let active = Arc::clone(&active);
        let run = Arc::clone(&run);
        std::thread::spawn(move || {
            let _ = answer(&stream, run.as_ref());
            if let Ok(mut guard) = active.0.lock() {
                *guard = guard.saturating_sub(1);
                active.1.notify_one();
            }
        });
    }
}

pub fn listen(
    directory: PathBuf,
    run: impl Fn(&str, &Value) -> Result<Value, String> + Send + Sync + 'static,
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
            serve_socket(&listener, Arc::new(run));
        }
    });
}

fn request(socket: &Path, tool: &str, arguments: &Value) -> Option<Result<Value, String>> {
    let mut stream = UnixStream::connect(socket).ok()?;
    let unanswered = |_| "BirdSQL did not answer. Retry.".to_string();
    Some((|| {
        stream
            .set_read_timeout(Some(Duration::from_secs(180)))
            .map_err(unanswered)?;
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .map_err(unanswered)?;
        writeln!(
            stream,
            "{}",
            json!({ "tool": tool, "arguments": arguments })
        )
        .map_err(unanswered)?;
        let mut reader = BufReader::new(&stream);
        let line = read_bounded_line(&mut reader, REQUEST_LIMIT)
            .map_err(unanswered)?
            .ok_or_else(|| "BirdSQL did not answer. Retry.".to_string())?;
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
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    loop {
        let line = match read_bounded_line(&mut input, REQUEST_LIMIT) {
            Ok(Some(line)) => line,
            Ok(None) => break,
            Err(_) => {
                let _ = writeln!(
                    output,
                    "{}",
                    json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32600, "message": "Request exceeds size limit" } })
                )
                .and_then(|()| output.flush());
                break;
            }
        };
        if let Some(reply) = respond(directory, &line)
            && writeln!(output, "{reply}")
                .and_then(|()| output.flush())
                .is_err()
        {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_bounded_line_rejects_oversized_single_line_frames() {
        let oversized = vec![b'x'; REQUEST_LIMIT as usize + 1];
        let mut reader = BufReader::new(oversized.as_slice());
        assert!(read_bounded_line(&mut reader, REQUEST_LIMIT).is_err());

        let exact_without_newline = vec![b'x'; REQUEST_LIMIT as usize];
        let mut reader = BufReader::new(exact_without_newline.as_slice());
        assert!(read_bounded_line(&mut reader, REQUEST_LIMIT).is_err());
    }

    #[test]
    fn socket_answer_rejects_oversized_requests() {
        let (mut client, server) = UnixStream::pair().unwrap();
        let oversized = vec![b'x'; REQUEST_LIMIT as usize + 8];
        let writer = std::thread::spawn(move || {
            let _ = client.write_all(&oversized);
            let _ = client.shutdown(std::net::Shutdown::Write);
            let mut reply = String::new();
            let _ = client.read_to_string(&mut reply);
            reply
        });
        answer(&server, &|_tool, _args| Ok(json!({}))).unwrap();
        drop(server);
        let reply = writer.join().unwrap();
        assert!(reply.contains("size limit"), "{reply}");
    }
}
