mod models;
mod prompt;
#[cfg(test)]
use crate::database::ForeignKeyInfo;
use crate::database::{AppError, TableInfo};
pub(crate) use models::directory;
use models::model;
pub use models::{
    AssistantStatus, ModelSpec, ModelStatus, catalog, download, remove, status, verify_model,
};
#[cfg(test)]
use prompt::INSTRUCTIONS;
pub use prompt::{AssistantMode, QueryRequest, clean_explanation, clean_sql, request_prompt};
pub(crate) use prompt::{DISCOVERY_INSTRUCTIONS, catalog_batches, discovered_ids};
use prompt::{infer_request, validation_error};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::Manager;

#[derive(Default)]
pub struct Cancellation {
    stopped: AtomicBool,
    pub(crate) wake: tokio::sync::Notify,
}

impl Cancellation {
    pub(crate) fn cancel(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.wake.notify_one();
    }
    pub fn stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }
    pub(crate) fn check(&self) -> Result<(), String> {
        if self.stopped() {
            Err("Operation canceled.".into())
        } else {
            Ok(())
        }
    }
}

struct ActiveJob {
    owner: String,
    id: String,
    cancellation: Arc<Cancellation>,
    inline: bool,
}

#[derive(Default)]
struct Jobs {
    active: Option<ActiveJob>,
    canceled: BTreeSet<(String, String)>,
    waiting: BTreeMap<String, (String, bool)>,
}

#[derive(Default)]
struct Inner {
    jobs: Mutex<Jobs>,
    progress: Mutex<BTreeMap<String, ModelStatus>>,
    finished: tokio::sync::Notify,
}

#[derive(Clone, Default)]
pub struct Assistant(Arc<Inner>);

pub(crate) struct Job {
    owner: String,
    inner: Arc<Inner>,
    id: String,
    pub(crate) cancellation: Arc<Cancellation>,
}

impl Drop for Job {
    fn drop(&mut self) {
        self.cancellation.cancel();
        if let Ok(mut jobs) = self.inner.jobs.lock()
            && jobs
                .active
                .as_ref()
                .is_some_and(|job| job.id == self.id && job.owner == self.owner)
        {
            jobs.active = None;
            self.inner.finished.notify_waiters();
        }
    }
}

struct PendingRequest {
    inner: Arc<Inner>,
    owner: String,
    id: String,
}

impl Drop for PendingRequest {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.inner.jobs.lock()
            && jobs
                .waiting
                .get(&self.owner)
                .is_some_and(|(id, _)| id == &self.id)
        {
            jobs.waiting.remove(&self.owner);
            self.inner.finished.notify_waiters();
        }
    }
}

impl Assistant {
    #[cfg(test)]
    fn start(&self, owner: &str, id: &str) -> Result<Job, String> {
        self.try_start(owner, id, false)
    }

    #[cfg(test)]
    fn try_start(&self, owner: &str, id: &str, inline: bool) -> Result<Job, String> {
        if id.len() < 8
            || id.len() > 64
            || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        {
            return Err("Invalid local assistant request.".into());
        }
        let mut jobs = self
            .0
            .jobs
            .lock()
            .map_err(|_| "Local assistant is unavailable.")?;
        if jobs.canceled.remove(&(owner.into(), id.into())) {
            return Err("Operation canceled.".into());
        }
        if jobs.active.is_some() {
            return Err("The local assistant is busy in another operation. Wait or cancel it before trying again.".into());
        }
        let cancellation = Arc::new(Cancellation::default());
        jobs.active = Some(ActiveJob {
            owner: owner.into(),
            id: id.into(),
            cancellation: cancellation.clone(),
            inline,
        });
        Ok(Job {
            owner: owner.into(),
            inner: self.0.clone(),
            id: id.into(),
            cancellation,
        })
    }

    pub(crate) async fn acquire(
        &self,
        owner: &str,
        id: &str,
        inline: bool,
    ) -> Result<Option<Job>, String> {
        if id.len() < 8
            || id.len() > 64
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        {
            return Err("Invalid assistant request.".into());
        }
        {
            let mut jobs = self
                .0
                .jobs
                .lock()
                .map_err(|_| "Local assistant is unavailable.")?;
            if jobs.canceled.remove(&(owner.into(), id.into())) {
                return Err("Operation canceled.".into());
            }
            if jobs.waiting.values().any(|(_, inline)| !inline) {
                return if inline {
                    Ok(None)
                } else {
                    Err("The assistant is busy. Finish or cancel the current request.".into())
                };
            }
            if jobs
                .active
                .as_ref()
                .is_some_and(|active| active.owner == owner && active.id == id)
            {
                return Err("This assistant request is already running.".into());
            }
            jobs.waiting.insert(owner.into(), (id.into(), inline));
            self.0.finished.notify_waiters();
        }
        let _pending = PendingRequest {
            inner: self.0.clone(),
            owner: owner.into(),
            id: id.into(),
        };
        loop {
            let notified = self.0.finished.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            {
                let mut jobs = self
                    .0
                    .jobs
                    .lock()
                    .map_err(|_| "Local assistant is unavailable.")?;
                if jobs.canceled.remove(&(owner.into(), id.into())) {
                    return Err("Operation canceled.".into());
                }
                if jobs
                    .waiting
                    .get(owner)
                    .is_none_or(|(waiting, _)| waiting != id)
                {
                    return Ok(None);
                }
                if inline && jobs.waiting.values().any(|(_, inline)| !inline) {
                    return Ok(None);
                }
                if let Some(active) = &jobs.active {
                    if active.inline && (!inline || active.owner == owner) {
                        active.cancellation.cancel();
                    } else if inline {
                        return Ok(None);
                    } else {
                        return Err(
                            "The assistant is busy. Finish or cancel the current request.".into(),
                        );
                    }
                } else {
                    jobs.waiting.remove(owner);
                    let cancellation = Arc::new(Cancellation::default());
                    jobs.active = Some(ActiveJob {
                        owner: owner.into(),
                        id: id.into(),
                        cancellation: cancellation.clone(),
                        inline,
                    });
                    return Ok(Some(Job {
                        owner: owner.into(),
                        inner: self.0.clone(),
                        id: id.into(),
                        cancellation,
                    }));
                }
            }
            notified.await;
        }
    }

    pub fn cancel(&self, owner: &str, id: &str) {
        if let Ok(mut jobs) = self.0.jobs.lock() {
            if let Some(active) = &jobs.active
                && active.owner == owner
                && active.id == id
            {
                active.cancellation.cancel();
                return;
            }
            if id.len() <= 64 {
                if jobs.canceled.len() >= 64 {
                    jobs.canceled.pop_first();
                }
                jobs.canceled.insert((owner.into(), id.into()));
                self.0.finished.notify_waiters();
            }
        }
    }

    pub(crate) fn shutdown(&self) {
        if let Ok(mut jobs) = self.0.jobs.lock() {
            if let Some(active) = &jobs.active {
                active.cancellation.cancel();
            }
            jobs.waiting.clear();
            self.0.finished.notify_waiters();
        }
    }

    pub fn close_window(&self, owner: &str) {
        if let Ok(mut jobs) = self.0.jobs.lock() {
            if let Some(active) = &jobs.active
                && active.owner == owner
            {
                active.cancellation.cancel();
            }
            jobs.canceled.retain(|(window, _)| window != owner);
            jobs.waiting.remove(owner);
            self.0.finished.notify_waiters();
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuerySuggestion {
    pub sql: String,
    pub model_id: String,
    pub elapsed_ms: u128,
    pub validated: bool,
    pub context_tables: Vec<TableInfo>,
    pub mode: AssistantMode,
    pub explanation: Option<String>,
}

pub async fn generate<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    owner: String,
    id: String,
    model_id: String,
    mut request: QueryRequest,
) -> Result<QuerySuggestion, AppError> {
    request_prompt(&request).map_err(AppError::message)?;
    let database = if let Some(session_id) = &request.connection_id {
        let database = app
            .state::<crate::windows::ProjectWindows>()
            .database_by_connection(&owner, session_id)
            .map_err(AppError::message)?;
        database.check_session(session_id)?;
        Some(database)
    } else {
        if !request.tables.is_empty() {
            return Err(AppError::message(
                "Connect to the selected data source before generating SQL for its tables.",
            ));
        }
        None
    };
    let model = model(&model_id).map_err(AppError::message)?;
    let directory = directory(&app).map_err(AppError::message)?;
    let state = app.state::<Assistant>();
    let job = state
        .acquire(&owner, &id, false)
        .await
        .map_err(AppError::message)?
        .ok_or_else(|| AppError::message("The assistant is busy."))?;
    let path = directory.join(&model.filename);
    let started = Instant::now();
    if request.automatic
        && let Some(database) = &database
    {
        let schema = database.schema().await?;
        database.check_session(request.connection_id.as_deref().unwrap_or_default())?;
        job.cancellation.check().map_err(AppError::message)?;
        request.tables = schema.tables;
        request.foreign_keys = schema.foreign_keys;
    }
    let session_id = request.connection_id.clone();
    let search_path = request.search_path.clone();
    let mode = request.mode;
    let (sql, context_tables, job) = tauri::async_runtime::spawn_blocking(move || {
        let (sql, tables) = infer_request(request, |instructions, prompt| {
            crate::local_inference::generate(&path, instructions, prompt, started, || {
                job.cancellation.stopped()
            })
        })?;
        job.cancellation.check()?;
        Ok::<_, String>((sql, tables, job))
    })
    .await
    .map_err(|_| {
        AppError::message(
            "The local model worker stopped unexpectedly. Your SQL workspace is unchanged.",
        )
    })?
    .map_err(AppError::message)?;
    job.cancellation.check().map_err(AppError::message)?;
    if let Some(database) = &database {
        database.check_session(session_id.as_deref().unwrap_or_default())?;
    }
    if mode != AssistantMode::Explain
        && let Some(database) = &database
    {
        database
            .validate_query(
                session_id.as_deref().unwrap_or_default(),
                &search_path,
                &sql,
            )
            .await
            .map_err(validation_error)?;
    }
    job.cancellation.check().map_err(AppError::message)?;
    Ok(QuerySuggestion {
        sql: if mode == AssistantMode::Explain {
            String::new()
        } else {
            sql.clone()
        },
        model_id,
        elapsed_ms: started.elapsed().as_millis(),
        validated: mode != AssistantMode::Explain && database.is_some(),
        context_tables,
        mode,
        explanation: if mode == AssistantMode::Explain {
            Some(sql)
        } else {
            None
        },
    })
}

pub fn infer_fixture(
    path: &Path,
    request: &QueryRequest,
) -> Result<(String, Vec<TableInfo>), String> {
    let started = Instant::now();
    infer_request(request.clone(), |instructions, prompt| {
        crate::local_inference::generate(path, instructions, prompt, started, || false)
    })
}

#[cfg(test)]
mod tests;
