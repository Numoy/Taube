use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager};
use tokio::sync::watch;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Codex,
    Gemini,
    Claude,
}

impl Agent {
    const ALL: [Self; 3] = [Self::Codex, Self::Gemini, Self::Claude];

    pub(crate) fn id(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Gemini => "gemini",
            Self::Claude => "claude",
        }
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    revision: u64,
    approved: BTreeSet<Agent>,
    #[serde(default)]
    revisions: BTreeMap<Agent, u64>,
}

#[derive(Clone, Serialize)]
struct ProviderStatus {
    id: Agent,
    revision: u64,
    approved: bool,
    installed: bool,
}

#[derive(Clone, Serialize)]
pub(crate) struct Status {
    revision: u64,
    providers: Vec<ProviderStatus>,
}

impl Settings {
    fn grant_revision(&self, agent: Agent) -> u64 {
        self.revisions.get(&agent).copied().unwrap_or_default()
    }

    fn status(&self) -> Status {
        Status {
            revision: self.revision,
            providers: Agent::ALL
                .map(|id| ProviderStatus {
                    id,
                    revision: self.grant_revision(id),
                    approved: self.approved.contains(&id),
                    installed: crate::ai::installed::detect(id.id()).is_some(),
                })
                .into(),
        }
    }

    fn load(path: &Path) -> Result<Self, String> {
        use std::io::Read;
        let entry = match std::fs::symlink_metadata(path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self::default());
            }
            Ok(entry) if entry.file_type().is_file() && entry.len() <= 4096 => entry,
            _ => {
                return Err(
                    "Installed assistant permissions must be a readable regular file.".into(),
                );
            }
        };
        let file = std::fs::File::open(path)
            .map_err(|_| "Cannot read installed assistant permissions.")?;
        if !file
            .metadata()
            .is_ok_and(|metadata| metadata.is_file() && metadata.len() <= 4096)
            || !entry.file_type().is_file()
        {
            return Err("Installed assistant permissions must be a readable regular file.".into());
        }
        let mut bytes = Vec::new();
        file.take(4097)
            .read_to_end(&mut bytes)
            .map_err(|_| "Cannot read installed assistant permissions.")?;
        if bytes.len() > 4096 {
            return Err("Installed assistant permissions must be a readable regular file.".into());
        }
        let mut saved: Self = serde_json::from_slice(&bytes)
            .map_err(|_| "Installed assistant permissions are invalid.")?;
        for agent in &saved.approved {
            saved.revisions.entry(*agent).or_insert(saved.revision);
        }
        Ok(saved)
    }
}

pub(crate) struct Grants {
    settings: Mutex<Option<Settings>>,
    changes: [watch::Sender<u64>; Agent::ALL.len()],
}

impl Default for Grants {
    fn default() -> Self {
        Self {
            settings: Mutex::default(),
            changes: Agent::ALL.map(|_| watch::channel(0).0),
        }
    }
}

impl Grants {
    fn with_settings<T>(
        &self,
        path: &Path,
        action: impl FnOnce(&mut Settings) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut settings = self
            .settings
            .lock()
            .map_err(|_| "Installed assistant settings are unavailable.")?;
        let current = match settings.as_mut() {
            Some(current) => current,
            None => {
                let saved = Settings::load(path)?;
                settings.insert(saved)
            }
        };
        action(current)
    }

    fn configure(
        &self,
        path: &Path,
        provider: Agent,
        approved: bool,
        expected_revision: u64,
    ) -> Result<Settings, String> {
        self.with_settings(path, |current| {
            if current.revision != expected_revision {
                return Err("Installed assistant settings changed in another window. Reload settings before saving.".into());
            }
            let mut next = current.clone();
            let changed = if approved { next.approved.insert(provider) } else { next.approved.remove(&provider) };
            if changed {
                next.revision = next.revision.checked_add(1).ok_or("Installed assistant settings revision is invalid.")?;
                next.revisions.insert(provider, next.revision);
                crate::ai::save_settings(path, &next)?;
                *current = next;
                self.changes[provider as usize].send_replace(current.revision);
            }
            Ok(current.clone())
        })
    }

    fn subscribe(
        &self,
        path: &Path,
        agent: Agent,
        revision: u64,
    ) -> Result<watch::Receiver<u64>, String> {
        self.with_settings(path, |current| {
            if !current.approved.contains(&agent) || current.grant_revision(agent) != revision {
                return Err(
                    "Review and approve this installed assistant in AI settings before sending."
                        .into(),
                );
            }
            Ok(self.changes[agent as usize].subscribe())
        })
    }
}

fn path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| "Installed assistant settings are unavailable.")?
        .join("ai-installed.json"))
}

pub(crate) fn subscribe(
    app: &tauri::AppHandle,
    agent: Agent,
    revision: u64,
) -> Result<watch::Receiver<u64>, String> {
    app.state::<Grants>()
        .subscribe(&path(app)?, agent, revision)
}

#[tauri::command]
pub(crate) fn installed_assistant_status(app: tauri::AppHandle) -> Result<Status, String> {
    app.state::<Grants>()
        .with_settings(&path(&app)?, |settings| Ok(settings.clone()))
        .map(|settings| settings.status())
}

#[tauri::command]
pub(crate) fn configure_installed_assistant(
    app: tauri::AppHandle,
    provider: Agent,
    approved: bool,
    expected_revision: u64,
) -> Result<Status, String> {
    let saved = app
        .state::<Grants>()
        .configure(&path(&app)?, provider, approved, expected_revision)?
        .status();
    let _ = app.emit("installed-assistants-changed", &saved);
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sharing_is_opt_in_per_agent_and_stale_grants_cannot_be_replayed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("grants.json");
        let grants = Grants::default();
        assert!(grants.subscribe(&path, Agent::Codex, 0).is_err());
        let approved = grants.configure(&path, Agent::Codex, true, 0).unwrap();
        let active = grants
            .subscribe(&path, Agent::Codex, approved.revision)
            .unwrap();
        assert!(
            grants
                .subscribe(&path, Agent::Gemini, approved.revision)
                .is_err()
        );
        assert!(
            grants
                .subscribe(&path, Agent::Claude, approved.revision)
                .is_err()
        );
        assert!(!active.has_changed().unwrap());
        let revoked = grants
            .configure(&path, Agent::Codex, false, approved.revision)
            .unwrap();
        assert!(active.has_changed().unwrap());
        assert!(
            grants
                .configure(&path, Agent::Codex, true, approved.revision)
                .is_err()
        );
        let restarted = Grants::default();
        assert!(
            restarted
                .subscribe(&path, Agent::Codex, revoked.revision)
                .is_err()
        );
        let again = restarted
            .configure(&path, Agent::Codex, true, revoked.revision)
            .unwrap();
        assert!(
            restarted
                .subscribe(&path, Agent::Codex, approved.revision)
                .is_err()
        );
        assert!(
            Grants::default()
                .subscribe(&path, Agent::Codex, again.revision)
                .is_ok()
        );
    }

    #[test]
    fn unrelated_grants_preserve_live_and_saved_authorizations() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("grants.json");
        std::fs::write(&path, r#"{"revision":7,"approved":["codex","claude"]}"#).unwrap();
        let grants = Grants::default();
        let codex = grants.subscribe(&path, Agent::Codex, 7).unwrap();
        let claude = grants.subscribe(&path, Agent::Claude, 7).unwrap();
        let allowed = grants.configure(&path, Agent::Gemini, true, 7).unwrap();
        let google = grants
            .subscribe(&path, Agent::Gemini, allowed.revision)
            .unwrap();
        assert!(!codex.has_changed().unwrap() && !claude.has_changed().unwrap());
        assert!(grants.subscribe(&path, Agent::Codex, 7).is_ok());
        assert!(grants.subscribe(&path, Agent::Gemini, 7).is_err());
        let revoked = grants
            .configure(&path, Agent::Gemini, false, allowed.revision)
            .unwrap();
        assert!(google.has_changed().unwrap());
        assert!(!codex.has_changed().unwrap() && !claude.has_changed().unwrap());
        let restarted = Grants::default();
        assert!(restarted.subscribe(&path, Agent::Claude, 7).is_ok());
        assert!(restarted.subscribe(&path, Agent::Codex, 7).is_ok());
        let regranted = restarted
            .configure(&path, Agent::Gemini, true, revoked.revision)
            .unwrap();
        assert!(
            restarted
                .subscribe(&path, Agent::Gemini, allowed.revision)
                .is_err()
        );
        assert!(
            restarted
                .subscribe(&path, Agent::Gemini, regranted.revision)
                .is_ok()
        );
    }

    #[test]
    fn malformed_permissions_never_enable_transport() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("grants.json");
        std::fs::write(&path, r#"{"approved":["codex"]}"#).unwrap();
        assert!(Grants::default().subscribe(&path, Agent::Codex, 0).is_err());
    }
}
