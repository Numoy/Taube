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
#[serde(rename_all = "camelCase")]
struct ProviderStatus {
    id: Agent,
    revision: u64,
    approved: bool,
    installed: bool,
    authenticated: Option<bool>,
    auth_detail: Option<String>,
    binary_path: Option<String>,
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
                    authenticated: None,
                    auth_detail: None,
                    binary_path: None,
                })
                .into(),
        }
    }

    async fn status_with_auth(&self) -> Status {
        async fn probe(agent: Agent) -> (bool, Option<bool>, Option<String>, Option<String>) {
            match crate::ai::installed::detect(agent.id()) {
                Some(path) => {
                    let (authenticated, auth_detail) =
                        crate::ai::installed::check_auth(agent.id(), &path).await;
                    (
                        true,
                        authenticated,
                        auth_detail,
                        Some(path.display().to_string()),
                    )
                }
                None => (false, None, None, None),
            }
        }
        let mut status = self.status();
        let results = tokio::join!(
            probe(Agent::Codex),
            probe(Agent::Gemini),
            probe(Agent::Claude)
        );
        for (provider, (installed, authenticated, auth_detail, binary_path)) in status
            .providers
            .iter_mut()
            .zip([results.0, results.1, results.2])
        {
            provider.installed = installed;
            provider.authenticated = authenticated;
            provider.auth_detail = auth_detail;
            provider.binary_path = binary_path;
        }
        status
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

fn path<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| "Installed assistant settings are unavailable.")?
        .join("ai-installed.json"))
}

pub(crate) fn subscribe<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    agent: Agent,
    revision: u64,
) -> Result<watch::Receiver<u64>, String> {
    app.state::<Grants>()
        .subscribe(&path(app)?, agent, revision)
}

#[tauri::command]
pub(crate) async fn installed_assistant_status<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Status, String> {
    let settings = app
        .state::<Grants>()
        .with_settings(&path(&app)?, |settings| Ok(settings.clone()))?;
    Ok(settings.status_with_auth().await)
}

#[tauri::command]
pub(crate) async fn configure_installed_assistant<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    provider: Agent,
    approved: bool,
    expected_revision: u64,
) -> Result<Status, String> {
    let settings =
        app.state::<Grants>()
            .configure(&path(&app)?, provider, approved, expected_revision)?;
    let saved = settings.status_with_auth().await;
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

    #[tokio::test]
    async fn status_reports_all_providers_and_noop_configure_preserves_revision() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("grants.json");
        let grants = Grants::default();
        let initial = grants.configure(&path, Agent::Gemini, false, 0).unwrap();
        assert_eq!(initial.revision, 0);
        let status = initial.status();
        assert_eq!(status.revision, 0);
        assert_eq!(
            status
                .providers
                .iter()
                .map(|p| p.id.id())
                .collect::<Vec<_>>(),
            vec!["codex", "gemini", "claude"]
        );
        let with_auth = initial.status_with_auth().await;
        assert_eq!(with_auth.providers.len(), 3);
        let approved = grants.configure(&path, Agent::Gemini, true, 0).unwrap();
        assert_eq!(approved.revision, 1);
        let unchanged = grants.configure(&path, Agent::Gemini, true, 1).unwrap();
        assert_eq!(unchanged.revision, 1);
        assert!(grants.configure(&path, Agent::Codex, true, 0).is_err());
    }
}
