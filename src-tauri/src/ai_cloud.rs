use crate::assistant::Cancellation;
use crate::secret_sources::SecretSource;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::Manager;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudConfig {
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
    pub inline_model: String,
    pub approved_for_sql_schema: bool,
    pub secret_source: Option<SecretSource>,
}

impl Default for CloudConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: "https://api.openai.com/v1".into(),
            model: String::new(),
            inline_model: String::new(),
            approved_for_sql_schema: false,
            secret_source: None,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    pub config: CloudConfig,
    pub session_key_present: bool,
    pub revision: u64,
}

struct Settings {
    config: CloudConfig,
    session_key: Option<String>,
}

pub struct CloudState {
    settings: Mutex<Option<Settings>>,
    revision: Arc<AtomicU64>,
    changes: tokio::sync::watch::Sender<u64>,
}

impl Default for CloudState {
    fn default() -> Self {
        Self {
            settings: Mutex::new(None),
            revision: Arc::new(AtomicU64::new(0)),
            changes: tokio::sync::watch::channel(0).0,
        }
    }
}

#[derive(Clone)]
pub(crate) struct Snapshot {
    config: CloudConfig,
    session_key: Option<String>,
    revision: Arc<AtomicU64>,
    expected: u64,
    changes: tokio::sync::watch::Receiver<u64>,
}

pub fn endpoint(base_url: &str) -> Result<url::Url, String> {
    if base_url.len() > 2048 || base_url.chars().any(char::is_control) {
        return Err("Enter a valid AI server base URL.".into());
    }
    let mut url = url::Url::parse(base_url).map_err(|_| "Enter a valid AI server base URL.")?;
    let loopback = match url.host() {
        Some(url::Host::Domain(host)) => host == "localhost",
        Some(url::Host::Ipv4(address)) => address.is_loopback(),
        Some(url::Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    };
    if (url.scheme() != "https" && !(url.scheme() == "http" && loopback))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.host().is_none()
    {
        return Err("Use HTTPS for cloud AI, or HTTP on a loopback server. Keep credentials out of the URL.".into());
    }
    let path = format!("{}/chat/completions", url.path().trim_end_matches('/'));
    url.set_path(&path);
    Ok(url)
}

fn validate(config: &CloudConfig) -> Result<(), String> {
    endpoint(&config.base_url)?;
    for model in [&config.model, &config.inline_model] {
        if model.len() > 256 || model.chars().any(char::is_control) {
            return Err("Enter a model identifier of at most 256 characters.".into());
        }
    }
    if config.enabled && !config.approved_for_sql_schema {
        return Err("Approve sending SQL and schema context before enabling cloud AI.".into());
    }
    if config.enabled && config.model.trim().is_empty() {
        return Err("Enter the model identifier supplied by your AI provider.".into());
    }
    if let Some(source) = &config.secret_source {
        source.validate().map_err(|error| error.message)?;
    }
    Ok(())
}

fn read(path: &Path) -> Result<Settings, String> {
    let config = match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_file() && metadata.len() <= 16384 => {
            serde_json::from_slice::<CloudConfig>(
                &std::fs::read(path).map_err(|_| "AI provider settings could not be read.")?,
            )
            .map_err(|_| "AI provider settings are invalid.")?
        }
        Ok(_) => return Err("AI provider settings must be a small regular file.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => CloudConfig::default(),
        Err(_) => return Err("AI provider settings could not be read.".into()),
    };
    validate(&config)?;
    Ok(Settings {
        config,
        session_key: None,
    })
}

fn write(path: &Path, config: &CloudConfig) -> Result<(), String> {
    let directory = path.parent().ok_or("AI settings storage is unavailable.")?;
    std::fs::create_dir_all(directory).map_err(|_| "AI settings storage could not be created.")?;
    if !std::fs::symlink_metadata(directory).is_ok_and(|metadata| metadata.file_type().is_dir())
        || std::fs::symlink_metadata(path).is_ok_and(|metadata| !metadata.file_type().is_file())
    {
        return Err("AI settings storage must be a regular directory and file.".into());
    }
    let mut file = tempfile::NamedTempFile::new_in(directory)
        .map_err(|_| "AI settings could not be saved.")?;
    file.write_all(&serde_json::to_vec(config).map_err(|_| "AI settings could not be encoded.")?)
        .map_err(|_| "AI settings could not be saved.")?;
    file.as_file()
        .sync_all()
        .map_err(|_| "AI settings could not be saved.")?;
    file.persist(path)
        .map_err(|_| "AI settings could not be installed.")?;
    Ok(())
}

impl CloudState {
    fn status_at(&self, path: &Path) -> Result<CloudStatus, String> {
        let mut settings = self
            .settings
            .lock()
            .map_err(|_| "AI settings are unavailable.")?;
        if settings.is_none() {
            *settings = Some(read(path)?);
        }
        let settings = settings.as_ref().ok_or("AI settings are unavailable.")?;
        Ok(CloudStatus {
            config: settings.config.clone(),
            session_key_present: settings.session_key.is_some(),
            revision: self.revision.load(Ordering::SeqCst),
        })
    }

    fn configure_at(
        &self,
        path: &Path,
        config: CloudConfig,
        key: Option<String>,
        expected_revision: u64,
    ) -> Result<CloudStatus, String> {
        validate(&config)?;
        if key
            .as_ref()
            .is_some_and(|key| key.len() > 16384 || key.chars().any(char::is_control))
        {
            return Err("The session API key is invalid or too long.".into());
        }
        let mut settings = self
            .settings
            .lock()
            .map_err(|_| "AI settings are unavailable.")?;
        if settings.is_none() {
            *settings = Some(read(path)?);
        }
        let old = settings.as_ref().ok_or("AI settings are unavailable.")?;
        if self.revision.load(Ordering::SeqCst) != expected_revision {
            return Err("Cloud settings changed in another window. Reload the saved settings before saving your changes.".into());
        }
        let same_target = old.config.base_url == config.base_url
            && old.config.secret_source == config.secret_source;
        let session_key = if config.secret_source.is_some() {
            None
        } else {
            match key {
                Some(key) => (!key.is_empty()).then_some(key),
                None if same_target => old.session_key.clone(),
                None => None,
            }
        };
        write(path, &config)?;
        let revision = self.revision.fetch_add(1, Ordering::SeqCst) + 1;
        self.changes.send_replace(revision);
        let status = CloudStatus {
            config: config.clone(),
            session_key_present: session_key.is_some(),
            revision,
        };
        *settings = Some(Settings {
            config,
            session_key,
        });
        Ok(status)
    }

    fn snapshot(&self, path: &Path) -> Result<Snapshot, String> {
        self.status_at(path)?;
        let settings = self
            .settings
            .lock()
            .map_err(|_| "AI settings are unavailable.")?;
        let settings = settings.as_ref().ok_or("AI settings are unavailable.")?;
        if !settings.config.enabled || !settings.config.approved_for_sql_schema {
            return Err(
                "Enable cloud AI and approve sending SQL and schema context in AI settings first."
                    .into(),
            );
        }
        Ok(Snapshot {
            config: settings.config.clone(),
            session_key: settings.session_key.clone(),
            revision: self.revision.clone(),
            expected: self.revision.load(Ordering::SeqCst),
            changes: self.changes.subscribe(),
        })
    }
}

fn settings_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| "AI settings storage is unavailable.")?
        .join("ai-cloud.json"))
}

pub fn status(app: &tauri::AppHandle) -> Result<CloudStatus, String> {
    app.state::<CloudState>().status_at(&settings_path(app)?)
}

pub fn configure(
    app: &tauri::AppHandle,
    config: CloudConfig,
    key: Option<String>,
    expected_revision: u64,
) -> Result<CloudStatus, String> {
    app.state::<CloudState>()
        .configure_at(&settings_path(app)?, config, key, expected_revision)
}

#[derive(Default)]
struct EventStream {
    pending: Vec<u8>,
    text: String,
    finished: bool,
    seen: usize,
}

impl EventStream {
    fn push(&mut self, bytes: &[u8], mut progress: impl FnMut(&str)) -> Result<(), String> {
        self.seen += bytes.len();
        if self.seen > 512 * 1024 {
            return Err("The AI response exceeded its size limit.".into());
        }
        self.pending.extend_from_slice(bytes);
        while let Some(end) = self.pending.iter().position(|byte| *byte == b'\n') {
            let line: Vec<_> = self.pending.drain(..=end).collect();
            let line = std::str::from_utf8(&line)
                .map_err(|_| "The AI server returned invalid text.")?
                .trim_end_matches(['\r', '\n']);
            let Some(data) = line.strip_prefix("data:").map(str::trim) else {
                continue;
            };
            if data == "[DONE]" {
                self.finished = true;
                continue;
            }
            if data.is_empty() {
                continue;
            }
            let value: serde_json::Value = serde_json::from_str(data)
                .map_err(|_| "The AI server returned an invalid stream.")?;
            if value.get("error").is_some() {
                return Err("The AI server reported a generation error. Check the provider and model settings.".into());
            }
            let Some(choice) = value
                .get("choices")
                .and_then(|choices| choices.as_array())
                .and_then(|choices| choices.first())
            else {
                continue;
            };
            if let Some(reason) = choice
                .get("finish_reason")
                .and_then(|reason| reason.as_str())
            {
                if reason != "stop" {
                    return Err(
                        "The AI response was stopped before it finished. Try a smaller request."
                            .into(),
                    );
                }
                self.finished = true;
            }
            if let Some(content) = choice
                .pointer("/delta/content")
                .and_then(|content| content.as_str())
            {
                if content.contains('\0') || self.text.len() + content.len() > 32000 {
                    return Err("The AI response exceeded its text limit.".into());
                }
                self.text.push_str(content);
                progress(&self.text);
            }
        }
        if self.pending.len() > 65536 {
            return Err("The AI server returned an oversized stream event.".into());
        }
        Ok(())
    }

    fn finish(mut self, progress: impl FnMut(&str)) -> Result<String, String> {
        if !self.pending.is_empty() {
            self.push(b"\n", progress)?;
        }
        if !self.finished || self.text.trim().is_empty() {
            return Err("The AI server ended its response before completion.".into());
        }
        Ok(self.text)
    }
}

struct CloudRequest<'a> {
    url: url::Url,
    model: &'a str,
    key: Option<String>,
    instructions: &'a str,
    prompt: &'a str,
    history: &'a [crate::ai::ChatMessage],
    inline: bool,
}

async fn request(
    input: CloudRequest<'_>,
    canceled: &Cancellation,
    still_current: impl Fn() -> bool,
    progress: impl FnMut(&str),
) -> Result<String, String> {
    canceled.check()?;
    tokio::select! {
        result = send_request(input, canceled, still_current, progress) => result,
        () = canceled.wake.notified() => Err("Generation canceled.".into()),
    }
}

async fn send_request(
    input: CloudRequest<'_>,
    canceled: &Cancellation,
    still_current: impl Fn() -> bool,
    mut progress: impl FnMut(&str),
) -> Result<String, String> {
    let CloudRequest {
        url,
        model,
        key,
        instructions,
        prompt,
        history,
        inline,
    } = input;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(if inline { 15 } else { 120 }))
        .build()
        .map_err(|_| "The AI HTTP client could not start.")?;
    let mut messages = vec![serde_json::json!({"role":"system","content":instructions})];
    messages.extend(history.iter().map(|message| serde_json::json!(message)));
    messages.push(serde_json::json!({"role":"user","content":prompt}));
    let mut body = serde_json::json!({"model":model,"messages":messages,"stream":true});
    let limit_field = if url.host_str() == Some("api.openai.com") {
        "max_completion_tokens"
    } else {
        "max_tokens"
    };
    body[limit_field] = serde_json::json!(if inline { 96 } else { 1536 });
    let mut request = client.post(url).json(&body);
    if let Some(key) = key {
        request = request.bearer_auth(key);
    }
    canceled.check()?;
    if !still_current() {
        return Err("AI provider settings changed. Send the request again.".into());
    }
    let response = request
        .send()
        .await
        .map_err(|_| "The AI server could not be reached. Check its URL and network connection.")?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 | 403 => "The AI server rejected authorization. Check its API key and account permissions.",
            429 => "The AI server is rate limited. Wait and try again.",
            300..=399 => "The AI server redirected the request. Set its final HTTPS base URL explicitly.",
            _ => "The AI server rejected the request. Check its model name and Chat Completions compatibility.",
        }.into());
    }
    if !response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("text/event-stream"))
    {
        return Err("The AI server did not return a Chat Completions event stream.".into());
    }
    let mut body = response.bytes_stream();
    let mut stream = EventStream::default();
    while let Some(chunk) = body.next().await {
        canceled.check()?;
        if !still_current() {
            return Err("AI provider settings changed. Send the request again.".into());
        }
        stream.push(
            &chunk.map_err(|_| "The AI connection ended before completion.")?,
            |text| {
                if still_current() && !canceled.stopped() {
                    progress(text);
                }
            },
        )?;
        if stream.finished {
            break;
        }
    }
    canceled.check()?;
    if !still_current() {
        return Err("AI provider settings changed. Send the request again.".into());
    }
    let text = stream.finish(|text| {
        if still_current() && !canceled.stopped() {
            progress(text);
        }
    })?;
    canceled.check()?;
    if !still_current() {
        return Err("AI provider settings changed. Send the request again.".into());
    }
    Ok(text)
}

pub(crate) fn snapshot(app: &tauri::AppHandle) -> Result<Snapshot, String> {
    app.state::<CloudState>().snapshot(&settings_path(app)?)
}

pub async fn generate(
    app: &tauri::AppHandle,
    instructions: &str,
    prompt: &str,
    inline: bool,
    canceled: &Cancellation,
    progress: impl FnMut(&str),
) -> Result<String, String> {
    canceled.check()?;
    let snapshot = app.state::<CloudState>().snapshot(&settings_path(app)?)?;
    generate_snapshot(
        snapshot,
        instructions,
        prompt,
        inline,
        &[],
        canceled,
        progress,
    )
    .await
}

pub(crate) async fn generate_snapshot(
    snapshot: Snapshot,
    instructions: &str,
    prompt: &str,
    inline: bool,
    history: &[crate::ai::ChatMessage],
    canceled: &Cancellation,
    progress: impl FnMut(&str),
) -> Result<String, String> {
    canceled.check()?;
    let mut changes = snapshot.changes.clone();
    if *changes.borrow_and_update() != snapshot.expected {
        return Err("AI provider settings changed. Send the request again.".into());
    }
    let operation = async {
        let key = if let Some(source) = &snapshot.config.secret_source {
            Some(crate::secret_sources::resolve_source(source).await.map_err(|_| "The AI credential source could not be resolved. Check the environment variable or approve 1Password locally.")?)
        } else {
            snapshot.session_key.clone()
        };
        let model = if inline && !snapshot.config.inline_model.trim().is_empty() {
            &snapshot.config.inline_model
        } else {
            &snapshot.config.model
        };
        request(
            CloudRequest {
                url: endpoint(&snapshot.config.base_url)?,
                model,
                key,
                instructions,
                prompt,
                history,
                inline,
            },
            canceled,
            || snapshot.revision.load(Ordering::SeqCst) == snapshot.expected,
            progress,
        )
        .await
    };
    tokio::select! {
        result = operation => result,
        () = canceled.wake.notified() => Err("Generation canceled.".into()),
        _ = changes.changed() => Err("AI provider settings changed. Send the request again.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_enforces_https_no_credentials_no_redirect_targets() {
        for url in [
            "http://example.com/v1",
            "https://key@example.com/v1",
            "https://example.com/v1?key=secret",
            "file:///tmp/server",
            "https://example.com/v1#key",
        ] {
            assert!(endpoint(url).is_err(), "{url}");
        }
        for url in [
            "https://example.com/v1",
            "http://127.0.0.1:5123/v1",
            "http://[::1]:5123/v1",
            "http://localhost:5123/v1",
        ] {
            assert!(endpoint(url).unwrap().path().ends_with("/chat/completions"));
        }
    }

    #[test]
    fn session_secret_is_never_persisted_and_is_cleared_on_target_change() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ai.json");
        let state = CloudState::default();
        let mut config = CloudConfig {
            enabled: true,
            model: "fixture-model".into(),
            approved_for_sql_schema: true,
            ..CloudConfig::default()
        };
        let save = |config: &CloudConfig, key| {
            let revision = state.status_at(&path).unwrap().revision;
            state.configure_at(&path, config.clone(), key, revision)
        };
        assert!(
            save(&config, Some("fixture-secret-token".into()))
                .unwrap()
                .session_key_present
        );
        assert!(
            !std::fs::read_to_string(&path)
                .unwrap()
                .contains("fixture-secret-token")
        );
        assert!(
            !CloudState::default()
                .status_at(&path)
                .unwrap()
                .session_key_present
        );
        config.model = "another-model".into();
        assert!(save(&config, None).unwrap().session_key_present);
        assert!(
            !save(&config, Some(String::new()))
                .unwrap()
                .session_key_present
        );
        assert!(
            save(&config, Some("replacement-fixture-key".into()))
                .unwrap()
                .session_key_present
        );
        config.base_url = "https://another.example/v1".into();
        assert!(!save(&config, None).unwrap().session_key_present);
        config.approved_for_sql_schema = false;
        assert!(save(&config, None).is_err());
        config.enabled = false;
        save(&config, None).unwrap();
        assert!(state.snapshot(&path).is_err());
    }

    #[test]
    fn stale_window_cannot_restore_revoked_consent_or_replace_a_session_key() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        let state = CloudState::default();
        let initial = state.status_at(&path).unwrap();
        let mut approved = initial.config;
        approved.enabled = true;
        approved.model = "fixture".into();
        approved.approved_for_sql_schema = true;
        let saved = state
            .configure_at(&path, approved.clone(), None, initial.revision)
            .unwrap();
        let mut revoked = saved.config;
        revoked.enabled = false;
        revoked.approved_for_sql_schema = false;
        let latest = state
            .configure_at(&path, revoked, Some(String::new()), saved.revision)
            .unwrap();
        approved.model = "stale edit".into();
        let result = state.configure_at(&path, approved, Some("stale-key".into()), saved.revision);
        assert!(result.err().is_some_and(|error| error.contains("Reload")));
        let current = state.status_at(&path).unwrap();
        assert_eq!(current.revision, latest.revision);
        assert!(!current.session_key_present);
        assert!(state.snapshot(&path).is_err());
        let reloaded = CloudState::default().status_at(&path).unwrap();
        assert!(!reloaded.config.enabled && !reloaded.config.approved_for_sql_schema);
        assert_eq!(reloaded.config.model, "fixture");
    }

    #[test]
    fn streaming_handles_fragmented_utf8_and_requires_completed_bounded_response() {
        let body = "data: {\"choices\":[{\"delta\":{\"content\":\"Ä 😀\"},\"finish_reason\":null}]}\r\n\r\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
        let mut stream = EventStream::default();
        let mut updates = vec![];
        for byte in body.as_bytes() {
            stream
                .push(&[*byte], |text| updates.push(text.to_string()))
                .unwrap();
        }
        assert_eq!(stream.finish(|_| {}).unwrap(), "Ä 😀");
        assert_eq!(updates, vec!["Ä 😀"]);
        assert!(EventStream::default().finish(|_| {}).is_err());
        let mut stream = EventStream::default();
        assert!(
            stream
                .push(
                    b"data: {\"choices\":[{\"finish_reason\":\"length\"}]}\n",
                    |_| {}
                )
                .is_err()
        );
    }

    async fn server(response: Vec<u8>) -> (url::Url, tokio::task::JoinHandle<Vec<u8>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let worker = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut input = Vec::new();
            loop {
                let mut block = [0; 4096];
                let count = stream.read(&mut block).await.unwrap();
                if count == 0 {
                    break;
                }
                input.extend_from_slice(&block[..count]);
                assert!(input.len() < 65536);
                if let Some(end) = input.windows(4).position(|value| value == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&input[..end]);
                    let length = headers
                        .lines()
                        .find_map(|line| {
                            line.to_lowercase()
                                .strip_prefix("content-length:")
                                .map(|value| value.trim().parse::<usize>().unwrap())
                        })
                        .unwrap();
                    if input.len() >= end + 4 + length {
                        break;
                    }
                }
            }
            for bytes in response.chunks(17) {
                if stream.write_all(bytes).await.is_err() {
                    break;
                }
                tokio::task::yield_now().await;
            }
            input
        });
        (endpoint(&format!("http://{address}/v1")).unwrap(), worker)
    }

    #[tokio::test]
    async fn compatible_http_stream_preserves_authorization_and_cumulative_text() {
        let body = "data: {\"choices\":[{\"delta\":{\"content\":\"SELECT \"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"1;\"},\"finish_reason\":\"stop\"}]}\n\n";
        let response = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).into_bytes();
        let (url, worker) = server(response).await;
        let canceled = Cancellation::default();
        let mut updates = Vec::new();
        let result = request(
            CloudRequest {
                url,
                model: "fixture-model",
                key: Some("synthetic-key".into()),
                instructions: "Complete SQL",
                prompt: "SELECT",
                history: &[
                    crate::ai::ChatMessage {
                        role: crate::ai::MessageRole::User,
                        content: "Read the user names".into(),
                    },
                    crate::ai::ChatMessage {
                        role: crate::ai::MessageRole::Assistant,
                        content: "SELECT \"name\" FROM \"public\".\"User\"".into(),
                    },
                ],
                inline: false,
            },
            &canceled,
            || true,
            |value| updates.push(value.to_string()),
        )
        .await
        .unwrap();
        assert_eq!(result, "SELECT 1;");
        assert_eq!(updates, vec!["SELECT ", "SELECT 1;"]);
        let captured = String::from_utf8(worker.await.unwrap()).unwrap();
        assert!(
            captured
                .to_lowercase()
                .contains("authorization: bearer synthetic-key")
        );
        assert!(captured.starts_with("POST /v1/chat/completions "));
        let (_, body) = captured.split_once("\r\n\r\n").unwrap();
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(body["model"], "fixture-model");
        assert_eq!(body["stream"], true);
        assert_eq!(body["messages"][0]["role"], "system");
        assert_eq!(body["messages"][1]["role"], "user");
        assert_eq!(body["messages"][1]["content"], "Read the user names");
        assert_eq!(body["messages"][2]["role"], "assistant");
        assert_eq!(
            body["messages"][2]["content"],
            "SELECT \"name\" FROM \"public\".\"User\""
        );
        assert_eq!(body["messages"][3]["role"], "user");
        assert_eq!(body["messages"][3]["content"], "SELECT");
    }

    #[tokio::test]
    async fn cloud_failures_do_not_echo_response_secrets_or_follow_redirects() {
        for status in ["401 Unauthorized", "302 Found"] {
            let body = "provider-body-secret";
            let response = format!("HTTP/1.1 {status}\r\nLocation: http://127.0.0.1:1/do-not-follow\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).into_bytes();
            let (url, worker) = server(response).await;
            let error = request(
                CloudRequest {
                    url,
                    model: "fixture",
                    key: Some("secret".into()),
                    instructions: "SQL",
                    prompt: "SELECT",
                    history: &[],
                    inline: false,
                },
                &Cancellation::default(),
                || true,
                |_| {},
            )
            .await
            .unwrap_err();
            assert!(!error.contains(body));
            assert!(!error.contains("secret"));
            assert!(error.contains(if status.starts_with("401") {
                "authorization"
            } else {
                "redirected"
            }));
            worker.await.unwrap();
        }
    }

    #[tokio::test]
    async fn cancellation_interrupts_a_server_that_never_sends_headers() {
        use tokio::io::AsyncReadExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = endpoint(&format!("http://{}/v1", listener.local_addr().unwrap())).unwrap();
        let (sent, received) = tokio::sync::oneshot::channel();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = vec![0; 4096];
            assert!(stream.read(&mut buffer).await.unwrap() > 0);
            sent.send(()).unwrap();
            let mut count = stream.read(&mut buffer).await.unwrap();
            while count > 0 {
                count = stream.read(&mut buffer).await.unwrap();
            }
        });
        let canceled = Arc::new(Cancellation::default());
        let worker_cancel = canceled.clone();
        let worker = tokio::spawn(async move {
            request(
                CloudRequest {
                    url,
                    model: "fixture",
                    key: None,
                    instructions: "SQL",
                    prompt: "SELECT",
                    history: &[],
                    inline: false,
                },
                &worker_cancel,
                || true,
                |_| {},
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(2), received)
            .await
            .unwrap()
            .unwrap();
        canceled.cancel();
        let error = tokio::time::timeout(Duration::from_secs(1), worker)
            .await
            .unwrap()
            .unwrap()
            .unwrap_err();
        assert!(error.contains("canceled"));
        tokio::time::timeout(Duration::from_secs(1), server)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn changed_provider_context_cannot_publish_a_completed_stale_response() {
        let body = "data: {\"choices\":[{\"delta\":{\"content\":\"First\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\" stale\"},\"finish_reason\":\"stop\"}]}\n\n";
        let response = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).into_bytes();
        let (url, worker) = server(response).await;
        let current = std::sync::atomic::AtomicBool::new(true);
        let mut updates = Vec::new();
        let error = request(
            CloudRequest {
                url,
                model: "fixture",
                key: None,
                instructions: "SQL",
                prompt: "SELECT",
                history: &[],
                inline: false,
            },
            &Cancellation::default(),
            || current.load(Ordering::SeqCst),
            |text| {
                updates.push(text.to_string());
                current.store(false, Ordering::SeqCst);
            },
        )
        .await
        .unwrap_err();
        assert!(error.contains("settings changed"));
        assert_eq!(updates, vec!["First"]);
        worker.await.unwrap();
    }

    #[tokio::test]
    async fn revoking_cloud_consent_interrupts_a_stalled_provider_immediately() {
        use tokio::io::AsyncReadExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        let state = CloudState::default();
        let mut config = CloudConfig {
            base_url: format!("http://{}/v1", listener.local_addr().unwrap()),
            enabled: true,
            model: "fixture".into(),
            approved_for_sql_schema: true,
            ..CloudConfig::default()
        };
        let saved = state.configure_at(&path, config.clone(), None, 0).unwrap();
        let snapshot = state.snapshot(&path).unwrap();
        let (sent, received) = tokio::sync::oneshot::channel();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = vec![0; 4096];
            assert!(stream.read(&mut buffer).await.unwrap() > 0);
            sent.send(()).unwrap();
            while stream.read(&mut buffer).await.unwrap() > 0 {}
        });
        let worker = tokio::spawn(async move {
            generate_snapshot(
                snapshot,
                "SQL",
                "SELECT",
                false,
                &[],
                &Cancellation::default(),
                |_| {},
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(2), received)
            .await
            .unwrap()
            .unwrap();
        config.enabled = false;
        config.approved_for_sql_schema = false;
        state
            .configure_at(&path, config, None, saved.revision)
            .unwrap();
        let error = tokio::time::timeout(Duration::from_secs(1), worker)
            .await
            .unwrap()
            .unwrap()
            .unwrap_err();
        assert!(error.contains("settings changed"));
        tokio::time::timeout(Duration::from_secs(1), server)
            .await
            .unwrap()
            .unwrap();
    }
}
