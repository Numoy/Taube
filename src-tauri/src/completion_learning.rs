use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Mutex;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionValue {
    pub candidate: String,
    pub last_used: u64,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionContext {
    pub scope: String,
    pub context: String,
    pub sequence: u64,
    pub recent: Vec<String>,
    pub values: Vec<SelectionValue>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionLearningState {
    pub version: u32,
    pub revision: u64,
    pub enabled: bool,
    pub contexts: Vec<SelectionContext>,
    pub seen: Vec<String>,
}

impl Default for CompletionLearningState {
    fn default() -> Self {
        Self {
            version: 1,
            revision: 0,
            enabled: true,
            contexts: Vec::new(),
            seen: Vec::new(),
        }
    }
}

#[derive(Default)]
pub struct CompletionLearning {
    gate: Mutex<u64>,
}

fn valid_key(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn read(path: &Path) -> Result<CompletionLearningState, String> {
    const LIMIT: usize = 2 * 1024 * 1024;
    let metadata = match fs::symlink_metadata(path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(CompletionLearningState::default());
        }
        Err(error) => return Err(error.to_string()),
    };
    if !metadata.file_type().is_file() {
        return Err(
            "Completion learning data must be a regular file. Reset learned completions to recover."
                .into(),
        );
    }
    if metadata.len() > LIMIT as u64 {
        return Err(
            "Completion learning data is oversized. Reset learned completions to recover.".into(),
        );
    }
    let file = File::open(path).map_err(|error| error.to_string())?;
    if !file
        .metadata()
        .is_ok_and(|meta| meta.is_file() && meta.len() <= LIMIT as u64)
    {
        return Err(
            "Completion learning data is oversized or irregular. Reset learned completions to recover."
                .into(),
        );
    }
    let mut bytes = Vec::new();
    file.take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > LIMIT {
        return Err(
            "Completion learning data is oversized. Reset learned completions to recover.".into(),
        );
    }
    let state: CompletionLearningState = serde_json::from_slice(&bytes).map_err(
        |_| "Completion learning data is invalid. Reset learned completions to recover.",
    )?;
    let mut contexts = HashSet::new();
    if state.version != 1
        || state.contexts.len() > 256
        || state.seen.len() > 64
        || state.seen.iter().any(|key| !valid_key(key))
    {
        return Err(
            "Completion learning data is unsupported. Reset learned completions to recover.".into(),
        );
    }
    for context in &state.contexts {
        let mut values = HashSet::new();
        if !valid_key(&context.scope)
            || !valid_key(&context.context)
            || !contexts.insert((&context.scope, &context.context))
            || context.recent.len() > 7
            || context.values.len() > 64
            || context.recent.iter().any(|key| !valid_key(key))
            || context.values.iter().any(|value| {
                !valid_key(&value.candidate)
                    || value.last_used > context.sequence
                    || !values.insert(&value.candidate)
            })
        {
            return Err(
                "Completion learning data is invalid. Reset learned completions to recover.".into(),
            );
        }
    }
    Ok(state)
}

fn write(path: &Path, state: &CompletionLearningState) -> Result<(), String> {
    let directory = path
        .parent()
        .ok_or("Completion learning directory is unavailable.")?;
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let mut staging = tempfile::Builder::new();
    staging.prefix(".completion-learning-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        staging.permissions(fs::Permissions::from_mode(0o600));
    }
    let mut temporary = staging
        .tempfile_in(directory)
        .map_err(|error| error.to_string())?;
    temporary
        .as_file_mut()
        .write_all(&serde_json::to_vec(state).map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    temporary
        .persist(path)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

impl CompletionLearning {
    pub fn load(&self, path: &Path) -> Result<CompletionLearningState, String> {
        let mut revision = self
            .gate
            .lock()
            .map_err(|_| "Completion learning is unavailable.")?;
        let mut state = read(path)?;
        *revision = (*revision).max(state.revision);
        state.revision = *revision;
        Ok(state)
    }

    pub fn configure(
        &self,
        path: &Path,
        enabled: Option<bool>,
        reset: bool,
    ) -> Result<CompletionLearningState, String> {
        let mut revision = self
            .gate
            .lock()
            .map_err(|_| "Completion learning is unavailable.")?;
        let mut state = match read(path) {
            Ok(value) => value,
            Err(_) if reset => CompletionLearningState::default(),
            Err(error) => return Err(error),
        };
        *revision = (*revision).max(state.revision);
        state.revision = (*revision)
            .checked_add(1)
            .ok_or("Completion learning revision is exhausted.")?;
        if let Some(enabled) = enabled {
            state.enabled = enabled;
        }
        if reset {
            state.contexts.clear();
            state.seen.clear();
        }
        write(path, &state)?;
        *revision = state.revision;
        Ok(state)
    }

    pub fn record(
        &self,
        path: &Path,
        scope: String,
        context: String,
        candidate: String,
        selection_id: String,
    ) -> Result<CompletionLearningState, String> {
        if [&scope, &context, &candidate, &selection_id]
            .iter()
            .any(|key| !valid_key(key))
        {
            return Err("Completion learning identifiers are invalid.".into());
        }
        let mut revision = self
            .gate
            .lock()
            .map_err(|_| "Completion learning is unavailable.")?;
        let mut state = read(path)?;
        if !state.enabled || state.seen.contains(&selection_id) {
            return Ok(state);
        }
        *revision = (*revision).max(state.revision);
        state.revision = (*revision)
            .checked_add(1)
            .ok_or("Completion learning revision is exhausted.")?;
        let position = state
            .contexts
            .iter()
            .position(|value| value.scope == scope && value.context == context);
        let mut bucket = position
            .map(|position| state.contexts.remove(position))
            .unwrap_or_else(|| SelectionContext {
                scope,
                context,
                ..Default::default()
            });
        bucket.sequence = bucket
            .sequence
            .checked_add(1)
            .ok_or("Completion learning sequence is exhausted.")?;
        bucket.recent.push(candidate.clone());
        if bucket.recent.len() > 7 {
            bucket.recent.remove(0);
        }
        bucket.values.retain(|value| {
            value.candidate != candidate && bucket.sequence.saturating_sub(value.last_used) < 10_000
        });
        bucket.values.push(SelectionValue {
            candidate,
            last_used: bucket.sequence,
        });
        if bucket.values.len() > 64 {
            bucket.values.remove(0);
        }
        state.contexts.push(bucket);
        if state.contexts.len() > 256 {
            state.contexts.remove(0);
        }
        state.seen.push(selection_id);
        if state.seen.len() > 64 {
            state.seen.remove(0);
        }
        write(path, &state)?;
        *revision = state.revision;
        Ok(state)
    }
}
