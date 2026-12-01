use llama_cpp_2::context::params::LlamaContextParams;
use llama_cpp_2::llama_backend::LlamaBackend;
use llama_cpp_2::llama_batch::LlamaBatch;
use llama_cpp_2::model::params::LlamaModelParams;
use llama_cpp_2::model::{LlamaChatMessage, LlamaModel};
use llama_cpp_2::sampling::LlamaSampler;
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

static BACKEND: OnceLock<Result<LlamaBackend, String>> = OnceLock::new();
static CACHE: OnceLock<Mutex<Option<CachedModel>>> = OnceLock::new();
static VERIFIED: Mutex<Vec<Identity>> = Mutex::new(Vec::new());
static PREPARATION_EPOCH: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, PartialEq, Eq)]
struct Identity {
    path: PathBuf,
    length: u64,
    modified: SystemTime,
    #[cfg(unix)]
    node: (u64, u64, i64, i64),
}

struct CachedModel {
    identity: Identity,
    model: LlamaModel,
    used: Instant,
}

#[derive(Clone)]
pub struct GenerationOptions {
    pub max_input_tokens: usize,
    pub max_output_tokens: usize,
    pub timeout: Duration,
    pub allow_partial: bool,
    pub keep_warm_on_cancel: bool,
    pub history: Vec<crate::ai::ChatMessage>,
    pub preparation_canceled: Option<Arc<dyn Fn() -> bool + Send + Sync>>,
}

impl Default for GenerationOptions {
    fn default() -> Self {
        Self {
            max_input_tokens: 6144,
            max_output_tokens: 1536,
            timeout: Duration::from_secs(180),
            allow_partial: false,
            keep_warm_on_cancel: false,
            history: Vec::new(),
            preparation_canceled: None,
        }
    }
}

fn identity(path: &Path) -> Result<Identity, String> {
    let metadata = std::fs::symlink_metadata(path).map_err(|_| "Download the model first.")?;
    if !metadata.file_type().is_file() {
        return Err("The local model must be a regular file.".into());
    }
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    Ok(Identity {
        path: path.to_path_buf(),
        length: metadata.len(),
        modified: metadata
            .modified()
            .map_err(|_| "The model identity is unavailable.")?,
        #[cfg(unix)]
        node: (
            metadata.dev(),
            metadata.ino(),
            metadata.ctime(),
            metadata.ctime_nsec(),
        ),
    })
}

fn cache() -> &'static Mutex<Option<CachedModel>> {
    CACHE.get_or_init(|| {
        std::thread::spawn(|| {
            loop {
                std::thread::sleep(Duration::from_secs(30));
                if let Some(cache) = CACHE.get()
                    && let Ok(mut cached) = cache.try_lock()
                    && cached
                        .as_ref()
                        .is_some_and(|model| model.used.elapsed() > Duration::from_secs(120))
                {
                    *cached = None;
                }
            }
        });
        Mutex::new(None)
    })
}

pub fn unload() {
    PREPARATION_EPOCH.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut cached) = cache().lock() {
        *cached = None;
        if let Ok(mut verified) = VERIFIED.lock() {
            verified.clear();
        }
    }
}

pub fn generate(
    path: &Path,
    instructions: &str,
    prompt: &str,
    started: Instant,
    canceled: impl Fn() -> bool,
) -> Result<String, String> {
    generate_with_options(
        path,
        instructions,
        prompt,
        started,
        canceled,
        GenerationOptions::default(),
        |_| {},
    )
}

pub fn generate_with_options(
    path: &Path,
    instructions: &str,
    prompt: &str,
    started: Instant,
    canceled: impl Fn() -> bool,
    options: GenerationOptions,
    mut progress: impl FnMut(&str),
) -> Result<String, String> {
    let check = || {
        if canceled() {
            Err("Generation canceled.".to_string())
        } else if !options.keep_warm_on_cancel && started.elapsed() > options.timeout {
            Err("Generation took too long. Try a shorter request or the compact model.".into())
        } else {
            Ok(())
        }
    };
    check()?;
    let epoch = PREPARATION_EPOCH.load(Ordering::SeqCst);
    let backend = BACKEND
        .get_or_init(|| {
            let mut backend =
                LlamaBackend::init().map_err(|_| "The local model runtime could not start.")?;
            backend.void_logs();
            Ok(backend)
        })
        .as_ref()
        .map_err(Clone::clone)?;
    let mut cached = loop {
        check()?;
        match cache().try_lock() {
            Ok(cached) => break cached,
            Err(std::sync::TryLockError::WouldBlock) => {
                std::thread::sleep(Duration::from_millis(10))
            }
            Err(_) => return Err("The local model runtime is unavailable.".into()),
        }
    };
    let current_identity = identity(path)?;
    if cached
        .as_ref()
        .is_none_or(|model| model.identity != current_identity)
    {
        *cached = None;
        if PREPARATION_EPOCH.load(Ordering::SeqCst) != epoch {
            return Err("Model preparation canceled.".into());
        }
        let spec = crate::assistant::catalog()
            .into_iter()
            .find(|spec| {
                path.file_name()
                    .is_some_and(|name| name == spec.filename.as_str())
            })
            .ok_or("Choose a supported local model.")?;
        let preparation_started = Instant::now();
        let verified = VERIFIED
            .lock()
            .map_err(|_| "The model verification cache is unavailable.")?
            .contains(&current_identity);
        if !verified {
            crate::assistant::verify_model(path, &spec, || {
                PREPARATION_EPOCH.load(Ordering::SeqCst) != epoch
                    || preparation_started.elapsed() > Duration::from_secs(180)
                    || (!options.keep_warm_on_cancel && canceled())
            })?;
        }
        if PREPARATION_EPOCH.load(Ordering::SeqCst) != epoch {
            return Err("Model preparation canceled.".into());
        }
        let preparation_canceled = options.preparation_canceled.clone();
        let model = LlamaModel::load_from_file(
            backend,
            path,
            &LlamaModelParams::default()
                .with_n_gpu_layers(1000)
                .with_progress_callback(move |_| {
                    PREPARATION_EPOCH.load(Ordering::SeqCst) == epoch
                        && preparation_started.elapsed() <= Duration::from_secs(180)
                        && !preparation_canceled
                            .as_ref()
                            .is_some_and(|canceled| canceled())
                }),
        )
        .map_err(
            |_| "The model could not load. Close other memory-heavy apps or try the compact model.",
        )?;
        if identity(path)? != current_identity {
            return Err("The model changed while loading. Try again.".into());
        }
        {
            let mut verified = VERIFIED
                .lock()
                .map_err(|_| "The model verification cache is unavailable.")?;
            verified.retain(|value| value.path != current_identity.path);
            if verified.len() >= 2 {
                verified.remove(0);
            }
            verified.push(current_identity.clone());
        }
        *cached = Some(CachedModel {
            identity: current_identity,
            model,
            used: Instant::now(),
        });
    }
    let decode_started = if options.keep_warm_on_cancel {
        Instant::now()
    } else {
        started
    };
    let check = || {
        if canceled() {
            Err("Generation canceled.".to_string())
        } else if decode_started.elapsed() > options.timeout {
            Err("Generation took too long. Try a shorter request or the compact model.".into())
        } else {
            Ok(())
        }
    };
    check()?;
    let cached_model = cached.as_mut().ok_or("The model could not load.")?;
    cached_model.used = Instant::now();
    let model = &cached_model.model;
    let template = model
        .chat_template(None)
        .map_err(|_| "The model chat template is unavailable.")?;
    let mut messages = vec![
        LlamaChatMessage::new("system".into(), instructions.into())
            .map_err(|_| "The request contains unsupported characters.")?,
    ];
    for message in &options.history {
        let role = match message.role {
            crate::ai::MessageRole::User => "user",
            crate::ai::MessageRole::Assistant => "assistant",
        };
        messages.push(
            LlamaChatMessage::new(role.into(), message.content.clone())
                .map_err(|_| "The request contains unsupported characters.")?,
        );
    }
    messages.push(
        LlamaChatMessage::new("user".into(), prompt.into())
            .map_err(|_| "The request contains unsupported characters.")?,
    );
    let text = model
        .apply_chat_template(&template, &messages, true)
        .map_err(|_| "The model request could not be formatted.")?;
    let vocab = model.vocab();
    let tokens = vocab.tokenize(text.as_bytes(), true, true);
    if tokens.is_empty() || tokens.len() > options.max_input_tokens.min(6144) {
        return Err("The selected schema and SQL exceed the model context. Select fewer tables or shorten the request.".into());
    }
    let params = LlamaContextParams::default()
        .with_n_ctx(NonZeroU32::new(8192))
        .with_n_batch(128)
        .with_n_threads(4)
        .with_n_threads_batch(4);
    let mut context = model
        .new_context(backend, params)
        .map_err(|_| "There is not enough memory for the model context.")?;
    let mut batch = LlamaBatch::new(128, 1);
    for (chunk_index, chunk) in tokens.chunks(128).enumerate() {
        check()?;
        batch.clear();
        for (index, token) in chunk.iter().enumerate() {
            let position = chunk_index * 128 + index;
            batch
                .add(*token, position as i32, &[0], position + 1 == tokens.len())
                .map_err(|_| "The model input could not be prepared.")?;
        }
        context
            .decode(&mut batch)
            .map_err(|_| "The local model could not process this request.")?;
    }
    let mut sampler = LlamaSampler::greedy();
    let mut output = Vec::new();
    let mut emitted = Instant::now();
    for index in 0..options.max_output_tokens.min(1536) {
        check()?;
        let token = sampler.sample(&context, batch.n_tokens() - 1);
        if vocab.is_eog(token) {
            let result = String::from_utf8(vocab.detokenize(&output, true, false))
                .map_err(|_| "The model returned invalid text.".to_string())?;
            progress(&result);
            return Ok(result);
        }
        sampler.accept(token);
        output.push(token);
        if emitted.elapsed() >= Duration::from_millis(45)
            && let Ok(text) = String::from_utf8(vocab.detokenize(&output, true, false))
        {
            progress(&text);
            emitted = Instant::now();
        }
        batch.clear();
        batch
            .add(token, (tokens.len() + index) as i32, &[0], true)
            .map_err(|_| "The model output could not be prepared.")?;
        context
            .decode(&mut batch)
            .map_err(|_| "The local model could not finish generating SQL.")?;
    }
    if options.allow_partial {
        let result = String::from_utf8(vocab.detokenize(&output, true, false))
            .map_err(|_| "The model returned invalid text.".to_string())?;
        progress(&result);
        Ok(result)
    } else {
        Err("The model reached its output limit. Ask for a smaller response and try again.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_identity_changes_when_same_length_model_bytes_are_replaced() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("model.gguf");
        std::fs::write(&path, b"first").unwrap();
        let first = identity(&path).unwrap();
        let replacement = directory.path().join("replacement");
        std::fs::write(&replacement, b"other").unwrap();
        std::fs::rename(replacement, &path).unwrap();
        assert!(identity(&path).unwrap() != first);
        #[cfg(unix)]
        {
            let before = identity(&path).unwrap();
            std::fs::write(&path, b"newer").unwrap();
            std::fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_times(std::fs::FileTimes::new().set_modified(before.modified))
                .unwrap();
            assert!(identity(&path).unwrap() != before);
            let link = directory.path().join("link");
            std::os::unix::fs::symlink(&path, &link).unwrap();
            assert!(identity(&link).is_err());
        }
    }
}
