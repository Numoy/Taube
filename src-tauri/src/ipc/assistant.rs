use crate::ai::cloud as ai_cloud;
use crate::database::AppError;
use crate::{ai, assistant, secret_sources};
use tauri::{Runtime, State, WebviewWindow};

#[tauri::command]
pub(crate) async fn open_connection_help(provider: String) -> Result<(), String> {
    let url = match provider.as_str() {
        "supabase" => "https://supabase.com/docs/guides/database/connecting-to-postgres",
        "neon" => "https://neon.com/docs/connect/connect-from-any-app",
        "railway" => "https://docs.railway.com/databases/postgresql",
        _ => return Err("Choose a supported database connection guide.".into()),
    };
    let result = tokio::process::Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .await
        .map_err(|_| "The connection guide could not be opened.")?;
    if result.success() {
        Ok(())
    } else {
        Err("The connection guide could not be opened.".into())
    }
}

#[tauri::command]
pub(crate) async fn open_password_manager_help(topic: String) -> Result<(), String> {
    let url = match topic.as_str() {
        "cli" => "https://developer.1password.com/docs/cli/get-started/",
        "ssh" => "https://developer.1password.com/docs/ssh/agent/",
        _ => return Err("Choose a supported password-manager setup guide.".into()),
    };
    let result = tokio::process::Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .await
        .map_err(|_| "The setup guide could not be opened.")?;
    if result.success() {
        Ok(())
    } else {
        Err("The setup guide could not be opened.".into())
    }
}

#[tauri::command]
pub(crate) async fn password_manager_status(include_agent: bool) -> secret_sources::ProviderStatus {
    secret_sources::status(include_agent).await
}

#[tauri::command]
pub(crate) async fn browse_onepassword(
    request: secret_sources::BrowseRequest,
) -> Result<secret_sources::BrowseResult, AppError> {
    secret_sources::browse(request).await
}

#[tauri::command]
pub(crate) async fn assistant_status<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<assistant::AssistantStatus, String> {
    tauri::async_runtime::spawn_blocking(move || assistant::status(&app))
        .await
        .map_err(|_| "Assistant status is unavailable.".to_string())?
}

#[tauri::command]
pub(crate) async fn download_assistant_model<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    request_id: String,
    model_id: String,
) -> Result<(), String> {
    assistant::download(app, window.label().into(), request_id, model_id).await
}

#[tauri::command]
pub(crate) async fn remove_assistant_model<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    request_id: String,
    model_id: String,
) -> Result<(), String> {
    assistant::remove(&app, window.label(), &request_id, &model_id).await
}

#[tauri::command]
pub(crate) fn cancel_assistant<R: Runtime>(
    state: State<'_, assistant::Assistant>,
    window: WebviewWindow<R>,
    request_id: String,
) {
    state.cancel(window.label(), &request_id);
}

#[tauri::command]
pub(crate) async fn generate_query<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    request_id: String,
    model_id: String,
    request: assistant::QueryRequest,
) -> Result<assistant::QuerySuggestion, AppError> {
    assistant::generate(app, window.label().into(), request_id, model_id, request).await
}

#[tauri::command]
pub(crate) async fn ai_inline<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    request_id: String,
    provider: ai::Provider,
    request: ai::InlineRequest,
) -> Result<ai::InlineResponse, AppError> {
    ai::inline(app, window.label().into(), request_id, provider, request).await
}

#[tauri::command]
pub(crate) async fn ai_chat<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: WebviewWindow<R>,
    request_id: String,
    provider: ai::Provider,
    request: ai::ChatRequest,
) -> Result<ai::ChatResponse, AppError> {
    ai::chat(app, window.label().into(), request_id, provider, request).await
}

#[tauri::command]
pub(crate) async fn ai_cloud_status<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<ai_cloud::CloudStatus, String> {
    tauri::async_runtime::spawn_blocking(move || ai_cloud::status(&app))
        .await
        .map_err(|_| "Cloud AI settings are unavailable.".to_string())?
}

#[tauri::command]
pub(crate) async fn configure_ai_cloud<R: Runtime>(
    app: tauri::AppHandle<R>,
    config: ai_cloud::CloudConfig,
    session_api_key: Option<String>,
    expected_revision: u64,
) -> Result<ai_cloud::CloudStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ai_cloud::configure(&app, config, session_api_key, expected_revision)
    })
    .await
    .map_err(|_| "Cloud AI settings could not be saved.".to_string())?
}
