pub mod ai;
pub mod assistant;
pub mod completion_learning;
pub mod credentials;
pub mod database;
pub mod datagrip;
pub mod ddl_export;
pub mod definitions;
mod diagnostics;
pub mod grid;
#[cfg(test)]
extern crate self as fieldwork_lib;
mod local_inference;
mod mcp;
pub mod pg_tools;
pub mod portable_project;
#[cfg(test)]
#[path = "../tests/support/mod.rs"]
mod postgres_fixture;
pub mod project_sql;
pub mod projects;
pub mod result_export;
pub mod schema_design;
pub mod secret_sources;
pub mod shutdown;
mod sql_files;
pub mod ssh;
pub mod updates;
pub mod windows;

mod ipc;
mod menu;

pub use ipc::imports::{import_all_datagrip_projects, migrate_datagrip_passwords};
use ipc::{
    lifecycle::{begin_quit, shutdown_progress},
    workspace::{profiles_path, workspace_path},
};
pub use menu::application_menu;
use std::sync::atomic::Ordering;
use tauri::{Emitter, EventTarget, Manager, Runtime};
use windows::ProjectWindows;

#[derive(Default)]
struct StartupImportError(std::sync::Mutex<Option<String>>);

pub fn serve_mcp() -> Result<(), String> {
    let (home, identity) = home_and_identity()?;
    mcp::serve_stdio(&data_directory(&home, &identity));
    Ok(())
}

fn home_and_identity() -> Result<(std::path::PathBuf, String), String> {
    let home = std::env::var_os("HOME")
        .ok_or_else(|| "The application data directory is unavailable.".to_string())?;
    Ok((
        std::path::PathBuf::from(home),
        application_context::<tauri::Wry>()
            .config()
            .identifier
            .clone(),
    ))
}

fn data_directory(home: &std::path::Path, identity: &str) -> std::path::PathBuf {
    home.join("Library/Application Support").join(identity)
}

fn serve_project_tools(app: &tauri::AppHandle) {
    let Ok(directory) = app.path().app_data_dir() else {
        return;
    };
    let app = app.clone();
    mcp::listen(directory.clone(), move |tool, arguments| {
        if mcp::DATABASE_TOOLS.contains(&tool) {
            return read_shared_database(&app, &directory, tool, arguments);
        }
        let state = app.state::<ProjectWindows>();
        let _operation = state.operations.blocking_lock();
        let (result, changed) =
            state.with_open_projects(|open| mcp::execute(&directory, open, tool, arguments))?;
        if changed {
            let _ = app.emit("projects-changed", ());
        }
        Ok(result)
    });
}

fn read_shared_database(
    app: &tauri::AppHandle,
    directory: &std::path::Path,
    tool: &str,
    arguments: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let (project, source) = {
        let state = app.state::<ProjectWindows>();
        let _operation = state.operations.blocking_lock();
        let workspace = projects::load_workspace(
            &directory.join("projects.json"),
            &directory.join("connections.json"),
        )?;
        mcp::shared_database(&workspace, arguments)?
    };
    let mut config = source.config;
    let secrets = credentials::load(&app.config().identifier, &project, &source.id, &config)?;
    config.password = secrets.password;
    if let Some(ssh) = config.ssh.as_mut() {
        ssh.password = secrets.ssh_password;
        ssh.passphrase = secrets.ssh_passphrase;
    }
    tauri::async_runtime::block_on(mcp::read_database(config, tool, arguments))
}

fn application_context<R: Runtime>() -> tauri::Context<R> {
    tauri::generate_context!()
}

pub(crate) fn should_forward_menu_action(id: &str) -> bool {
    [
        "app.",
        "file.",
        "edit.",
        "view.",
        "navigate.",
        "code.",
        "run.",
        "query.",
        "ai.",
        "grid.",
        "tools.",
        "help.",
        "schema.",
    ]
    .iter()
    .any(|prefix| id.starts_with(prefix))
}

pub fn run() {
    tauri::Builder::default()
        .manage(StartupImportError::default())
        .setup(|app| {
            let result = (|| {
                projects::activate_staged_projects(
                    &workspace_path(app.handle())?,
                    &profiles_path(app.handle())?,
                )?;
                Ok::<(), String>(())
            })();
            if let Err(error) = result {
                *app.state::<StartupImportError>()
                    .0
                    .lock()
                    .map_err(|_| "The startup import status is unavailable.")? = Some(error);
            }
            serve_project_tools(app.handle());
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .menu(application_menu)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if should_forward_menu_action(id)
                && let Some(window) = app
                    .webview_windows()
                    .into_values()
                    .find(|window| window.is_focused().unwrap_or(false))
            {
                let _ = app.emit_to(
                    EventTarget::webview_window(window.label()),
                    "menu-action",
                    id,
                );
            }
        })
        .on_page_load(|webview, event| {
            if matches!(event.event(), tauri::webview::PageLoadEvent::Started)
                && webview.try_state::<ai::claude::ClaudeTerminals>().is_some()
            {
                let app = webview.app_handle().clone();
                let label = webview.label().to_owned();
                tauri::async_runtime::spawn_blocking(move || {
                    app.state::<ai::claude::ClaudeTerminals>()
                        .close_window(&label);
                });
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event
                && let Some(databases) = window
                    .app_handle()
                    .state::<ProjectWindows>()
                    .remove_window(window.label())
            {
                tauri::async_runtime::spawn(async move {
                    for database in databases {
                        let _ = database.cancel().await;
                        let _ = database.disconnect().await;
                    }
                });
            }
            if let tauri::WindowEvent::Destroyed = event {
                window
                    .app_handle()
                    .state::<pg_tools::ToolOperations>()
                    .cancel(window.label(), None);
                window
                    .app_handle()
                    .state::<assistant::Assistant>()
                    .close_window(window.label());
                let app = window.app_handle().clone();
                let label = window.label().to_owned();
                tauri::async_runtime::spawn_blocking(move || {
                    app.state::<ai::claude::ClaudeTerminals>()
                        .close_window(&label);
                });
                let state = window.app_handle().state::<ProjectWindows>();
                if let Ok(mut pending) = state.quit.lock() {
                    let progress = pending.destroyed(window.label());
                    drop(pending);
                    shutdown_progress(window.app_handle(), progress);
                }
            }
        })
        .manage(project_sql::ProjectSqlFolders::default())
        .manage(ipc::files::AuthorizedSqlPaths::default())
        .manage(ipc::imports::DiscoveredDataGripPaths::default())
        .manage(ProjectWindows::default())
        .manage(pg_tools::ToolOperations::default())
        .manage(updates::Updates::default())
        .manage(assistant::Assistant::default())
        .manage(ai::grants::Grants::default())
        .manage(ai::claude::ClaudeTerminals::default())
        .manage(ai::cloud::CloudState::default())
        .manage(completion_learning::CompletionLearning::default())
        .invoke_handler(tauri::generate_handler![
            diagnostics::support_diagnostics,
            diagnostics::export_support_diagnostics,
            ipc::assistant::open_connection_help,
            ipc::assistant::open_password_manager_help,
            ipc::assistant::password_manager_status,
            ipc::assistant::browse_onepassword,
            ipc::assistant::ai_inline,
            ipc::assistant::ai_chat,
            ai::grants::installed_assistant_status,
            ai::grants::configure_installed_assistant,
            ai::claude::claude_terminal_start,
            ai::claude::claude_terminal_write,
            ai::claude::claude_terminal_read,
            ai::claude::claude_terminal_resize,
            ai::claude::claude_terminal_close,
            ipc::assistant::ai_cloud_status,
            ipc::assistant::configure_ai_cloud,
            ipc::assistant::assistant_status,
            ipc::assistant::download_assistant_model,
            ipc::assistant::remove_assistant_model,
            ipc::assistant::cancel_assistant,
            ipc::assistant::generate_query,
            ipc::queries::connect_database,
            ipc::queries::test_database_connection,
            ipc::queries::disconnect_database,
            ipc::queries::close_database_session,
            ipc::queries::database_session_statuses,
            ipc::queries::get_schema,
            ipc::queries::set_search_path,
            ipc::queries::get_object_definition,
            ipc::queries::schema_structure,
            ipc::queries::server_activity,
            ipc::queries::signal_server_backend,
            ipc::queries::get_object_usages,
            ipc::queries::introspect_source,
            ipc::queries::introspect_table,
            ipc::queries::execute_query,
            ipc::queries::grid_page,
            ipc::queries::manage_grid_results,
            ipc::queries::refresh_grid_result,
            ipc::queries::describe_grid_result,
            ipc::queries::restore_grid_result,
            ipc::queries::open_table,
            ipc::queries::submit_grid,
            ipc::queries::transaction_status,
            ipc::queries::finish_transaction,
            ipc::queries::cancel_query,
            ipc::transfers::export_csv,
            ipc::transfers::export_result,
            ipc::transfers::cancel_result_export,
            ipc::transfers::export_ddl,
            ipc::transfers::backup_database,
            ipc::transfers::choose_backup_file,
            ipc::transfers::choose_backup_directory,
            ipc::transfers::list_backup_contents,
            ipc::transfers::restore_database,
            ipc::transfers::cancel_database_tool,
            ipc::transfers::choose_ssh_key,
            ipc::workspace::load_profiles,
            ipc::workspace::save_profiles,
            ipc::workspace::load_workspace,
            ipc::workspace::load_completion_learning,
            ipc::workspace::record_completion_selection,
            ipc::workspace::configure_completion_learning,
            ipc::workspace::save_workspace,
            ipc::workspace::load_credentials,
            ipc::workspace::save_credentials,
            ipc::workspace::delete_credentials,
            ipc::workspace::open_project_window,
            ipc::workspace::switch_project,
            ipc::workspace::create_project,
            ipc::workspace::rename_project,
            ipc::workspace::remove_project,
            ipc::lifecycle::request_quit,
            ipc::lifecycle::quit_ready,
            ipc::lifecycle::update_status,
            ipc::lifecycle::check_updates,
            ipc::lifecycle::download_update,
            ipc::lifecycle::install_update,
            ipc::imports::discover_datagrip,
            ipc::imports::import_datagrip_credentials,
            ipc::imports::import_datagrip_file,
            ipc::imports::import_datagrip_xml,
            ipc::files::project_sql_files,
            ipc::files::add_project_sql_folder,
            ipc::files::remove_project_sql_folder,
            ipc::files::read_project_sql_file,
            ipc::files::open_sql_file,
            ipc::files::export_project_package,
            ipc::files::import_project_package,
            ipc::files::save_sql_file,
            ipc::files::copy_text,
            ipc::files::read_text
        ])
        .build(application_context())
        .expect("Failed to build BirdSQL")
        .run(|app, event| {
            if matches!(&event, tauri::RunEvent::Exit) {
                app.state::<ai::claude::ClaudeTerminals>().close_all();
                app.state::<assistant::Assistant>().shutdown();
                local_inference::unload();
            }
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
                && (!app.webview_windows().is_empty()
                    || app
                        .state::<updates::Updates>()
                        .installing
                        .load(Ordering::SeqCst))
            {
                api.prevent_exit();
                if !app
                    .state::<updates::Updates>()
                    .installing
                    .load(Ordering::SeqCst)
                {
                    let _ = begin_quit(app);
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::should_forward_menu_action;

    #[test]
    fn menu_action_forwarding_matches_expected_ids_and_prefixes() {
        for id in [
            "app.preferences",
            "app.about",
            "file.new",
            "edit.copy",
            "view.toggleSidebar",
            "query.run",
            "tools.connect",
            "help.shortcuts",
        ] {
            assert!(should_forward_menu_action(id), "{id}");
        }
        for id in ["", "app", "file", "window.close", "other.action"] {
            assert!(!should_forward_menu_action(id), "{id}");
        }
    }
}
