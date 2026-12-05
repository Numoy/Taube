use crate::assistant::Cancellation;
use crate::secret_sources::SecretSource;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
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
    use std::io::Read;
    let config = match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_file() && metadata.len() <= 16384 => {
            let file =
                std::fs::File::open(path).map_err(|_| "AI provider settings could not be read.")?;
            if !file
                .metadata()
                .is_ok_and(|meta| meta.is_file() && meta.len() <= 16384)
            {
                return Err("AI provider settings must be a small regular file.".into());
            }
            let mut bytes = Vec::new();
            file.take(16385)
                .read_to_end(&mut bytes)
                .map_err(|_| "AI provider settings could not be read.")?;
            if bytes.len() > 16384 {
                return Err("AI provider settings must be a small regular file.".into());
            }
            serde_json::from_slice::<CloudConfig>(&bytes)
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
        crate::ai::save_settings(path, &config)?;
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

fn settings_path(
    app: &tauri::AppHandle<impl tauri::Runtime>,
) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| "AI settings storage is unavailable.")?
        .join("ai-cloud.json"))
}

pub fn status(app: &tauri::AppHandle<impl tauri::Runtime>) -> Result<CloudStatus, String> {
    app.state::<CloudState>().status_at(&settings_path(app)?)
}

pub fn configure(
    app: &tauri::AppHandle<impl tauri::Runtime>,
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
        if self.seen > 2 * 1024 * 1024 {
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
                if content.contains('\0') || self.text.len() + content.len() > 128_000 {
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
    body[limit_field] = serde_json::json!(if inline { 96 } else { 4096 });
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

pub(crate) fn snapshot<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<Snapshot, String> {
    app.state::<CloudState>().snapshot(&settings_path(app)?)
}

pub async fn generate<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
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
mod tests;
