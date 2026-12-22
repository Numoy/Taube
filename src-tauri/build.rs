fn credential_broker() {
    println!("cargo:rustc-check-cfg=cfg(taube_credential_broker)");
    println!("cargo:rerun-if-env-changed=TAUBE_CREDENTIAL_BROKER");
    let Some(path) = std::env::var_os("TAUBE_CREDENTIAL_BROKER") else {
        return;
    };
    let source = std::path::PathBuf::from(path);
    assert!(
        source.is_absolute(),
        "TAUBE_CREDENTIAL_BROKER must be absolute"
    );
    let bytes = std::fs::read(&source).expect("Cannot read the frozen credential broker");
    assert!(
        !bytes.is_empty() && bytes.len() <= 16 * 1024 * 1024,
        "Invalid credential broker size"
    );
    let output = std::process::Command::new("/usr/bin/codesign")
        .args(["-dvvv"])
        .arg(&source)
        .output()
        .expect("Cannot inspect the frozen credential broker signature");
    assert!(
        output.status.success(),
        "Frozen credential broker is not signed"
    );
    let information = String::from_utf8(output.stderr).expect("Invalid broker signing information");
    let cdhash = information
        .lines()
        .find_map(|line| line.strip_prefix("CDHash="))
        .expect("Missing broker code hash");
    assert!(
        cdhash.len() == 40 && cdhash.bytes().all(|byte| byte.is_ascii_hexdigit()),
        "Invalid broker code hash"
    );
    let destination =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("taube-credentials");
    std::fs::write(destination, bytes).expect("Cannot embed the frozen credential broker");
    println!("cargo:rerun-if-changed={}", source.display());
    println!("cargo:rustc-cfg=taube_credential_broker");
    println!("cargo:rustc-env=TAUBE_CREDENTIAL_BROKER_CDHASH={cdhash}");
}

fn apple_runtime() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    println!("cargo:rerun-if-env-changed=SDKROOT");
    let output = std::process::Command::new("/usr/bin/xcrun")
        .args(["--sdk", "macosx", "clang", "--print-runtime-dir"])
        .output()
        .expect("Cannot locate the Apple compiler runtime");
    assert!(
        output.status.success(),
        "Cannot locate the Apple compiler runtime"
    );
    let directory = String::from_utf8(output.stdout).expect("Invalid compiler runtime path");
    let directory = directory.trim();
    assert!(
        std::path::Path::new(directory)
            .join("libclang_rt.osx.a")
            .is_file(),
        "The Apple compiler runtime is missing"
    );
    println!("cargo:rustc-link-search=native={directory}");
    println!("cargo:rustc-link-lib=static=clang_rt.osx");
}

fn main() {
    apple_runtime();
    println!("cargo:rerun-if-env-changed=TAUBE_DISTRIBUTION_SIGNER");
    if let Ok(signer) = std::env::var("TAUBE_DISTRIBUTION_SIGNER") {
        assert!(
            signer.len() == 40 && signer.bytes().all(|byte| byte.is_ascii_hexdigit()),
            "Invalid public distribution signer"
        );
        println!("cargo:rustc-env=TAUBE_DISTRIBUTION_SIGNER={signer}");
    }
    credential_broker();
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "support_diagnostics",
            "export_support_diagnostics",
            "open_connection_help",
            "open_password_manager_help",
            "password_manager_status",
            "browse_onepassword",
            "ai_inline",
            "ai_chat",
            "installed_assistant_status",
            "configure_installed_assistant",
            "ai_cloud_status",
            "configure_ai_cloud",
            "assistant_status",
            "download_assistant_model",
            "remove_assistant_model",
            "cancel_assistant",
            "generate_query",
            "load_completion_learning",
            "record_completion_selection",
            "configure_completion_learning",
            "connect_database",
            "test_database_connection",
            "disconnect_database",
            "close_database_session",
            "database_session_statuses",
            "get_schema",
            "set_search_path",
            "get_object_definition",
            "schema_structure",
            "table_comparison_rows",
            "server_activity",
            "signal_server_backend",
            "database_health",
            "start_channel_listener",
            "stop_channel_listener",
            "send_channel_notification",
            "get_object_usages",
            "introspect_source",
            "introspect_table",
            "execute_query",
            "open_table",
            "grid_page",
            "manage_grid_results",
            "refresh_grid_result",
            "describe_grid_result",
            "restore_grid_result",
            "submit_grid",
            "transaction_status",
            "finish_transaction",
            "cancel_query",
            "transform_postgis_geometries",
            "fetch_map_tile",
            "choose_bulk_import_file",
            "bulk_import_table",
            "export_csv",
            "export_result",
            "cancel_result_export",
            "export_ddl",
            "backup_database",
            "choose_backup_file",
            "choose_backup_directory",
            "list_backup_contents",
            "restore_database",
            "cancel_database_tool",
            "choose_ssh_key",
            "load_profiles",
            "save_profiles",
            "load_workspace",
            "save_workspace",
            "load_credentials",
            "save_credentials",
            "delete_credentials",
            "open_project_window",
            "switch_project",
            "create_project",
            "rename_project",
            "remove_project",
            "request_quit",
            "quit_ready",
            "update_status",
            "check_updates",
            "download_update",
            "install_update",
            "discover_datagrip",
            "discover_local_postgres",
            "import_client_file",
            "import_client_text",
            "import_datagrip_credentials",
            "import_datagrip_file",
            "import_datagrip_xml",
            "project_sql_files",
            "add_project_sql_folder",
            "remove_project_sql_folder",
            "read_project_sql_file",
            "open_sql_file",
            "export_project_package",
            "import_project_package",
            "save_sql_file",
            "copy_text",
            "read_text",
        ]),
    ))
    .expect("Failed to generate application capabilities");
}
