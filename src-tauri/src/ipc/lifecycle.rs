use crate::{shutdown, updates, windows::ProjectWindows};
use tauri::{Emitter, Manager, Runtime, State, WebviewWindow};

fn begin_shutdown<R: Runtime>(
    app: &tauri::AppHandle<R>,
    purpose: shutdown::Purpose,
) -> Result<u64, String> {
    let state = app.state::<ProjectWindows>();
    let mut pending = state
        .quit
        .lock()
        .map_err(|_| "Quit coordination is unavailable.".to_string())?;
    let id = pending.start(app.webview_windows().keys().cloned().collect(), purpose)?;
    drop(pending);
    if let Err(error) = app.emit(
        if purpose == shutdown::Purpose::Update {
            "workspace-update"
        } else {
            "workspace-quit"
        },
        serde_json::json!({ "requestId": id }),
    ) {
        state
            .quit
            .lock()
            .map_err(|_| "Quit coordination is unavailable.")?
            .cancel_request(id);
        return Err(error.to_string());
    }
    Ok(id)
}

fn schedule_shutdown_timeout<R: Runtime>(
    app: tauri::AppHandle<R>,
    id: u64,
    purpose: shutdown::Purpose,
) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        let canceled = app
            .state::<ProjectWindows>()
            .quit
            .lock()
            .is_ok_and(|mut pending| pending.cancel_request(id));
        if canceled {
            shutdown_progress(&app, shutdown::Progress::Canceled(purpose));
        }
    });
}

pub(crate) fn begin_quit<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    let id = begin_shutdown(app, shutdown::Purpose::Quit)?;
    schedule_shutdown_timeout(app.clone(), id, shutdown::Purpose::Quit);
    Ok(())
}

pub(crate) fn shutdown_progress<R: Runtime>(
    app: &tauri::AppHandle<R>,
    progress: shutdown::Progress,
) {
    match progress {
        shutdown::Progress::Waiting => {}
        shutdown::Progress::Canceled(purpose) => {
            if purpose == shutdown::Purpose::Update {
                updates::cancel(app);
            }
            let _ = app.emit("workspace-quit-cancelled", ());
        }
        shutdown::Progress::Complete(shutdown::Purpose::Quit) => app.exit(0),
        shutdown::Progress::Complete(shutdown::Purpose::Update) => {
            updates::install_and_restart(app)
        }
    }
}

#[tauri::command]
pub(crate) fn update_status<R: Runtime>(app: tauri::AppHandle<R>) -> updates::UpdateStatus {
    updates::status(&app)
}

#[tauri::command]
pub(crate) async fn check_updates(
    app: tauri::AppHandle,
    automatic: Option<bool>,
) -> Result<updates::UpdateStatus, String> {
    updates::check(app, automatic.unwrap_or(false)).await
}

#[tauri::command]
pub(crate) async fn download_update(
    app: tauri::AppHandle,
) -> Result<updates::UpdateStatus, String> {
    updates::download(app).await
}

#[tauri::command]
pub(crate) fn install_update<R: Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    updates::prepare(&app)?;
    let id =
        begin_shutdown(&app, shutdown::Purpose::Update).inspect_err(|_| updates::cancel(&app))?;
    schedule_shutdown_timeout(app, id, shutdown::Purpose::Update);
    Ok(())
}

#[tauri::command]
pub(crate) fn request_quit<R: Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    begin_quit(&app)
}

#[tauri::command]
pub(crate) async fn quit_ready<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, ProjectWindows>,
    saved: bool,
    request_id: Option<u64>,
) -> Result<(), String> {
    let rejected = if saved {
        state.verify_idle(window.label()).await.err()
    } else {
        None
    };
    let mut pending = state
        .quit
        .lock()
        .map_err(|_| "Quit coordination is unavailable.".to_string())?;
    let progress = pending.acknowledge(
        window.label(),
        request_id.unwrap_or(0),
        saved && rejected.is_none(),
    );
    drop(pending);
    shutdown_progress(&app, progress);
    rejected.map_or(Ok(()), Err)
}
