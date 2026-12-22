use tauri::Runtime;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};

fn append_actions<R: Runtime>(
    app: &tauri::AppHandle<R>,
    submenu: &Submenu<R>,
    actions: &[(&str, &str, Option<&str>)],
) -> tauri::Result<()> {
    for (id, label, accelerator) in actions {
        submenu.append(&MenuItem::with_id(app, *id, *label, true, *accelerator)?)?;
    }
    Ok(())
}

pub fn application_menu<R: Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::new(app)?;
    #[cfg(target_os = "macos")]
    {
        let application = Submenu::new(app, "Taube", true)?;
        application.append_items(&[
            &PredefinedMenuItem::about(app, Some("About Taube"), None)?,
            &MenuItem::with_id(
                app,
                "app.preferences",
                "Preferences…",
                true,
                Some("CmdOrCtrl+,"),
            )?,
            &MenuItem::with_id(
                app,
                "help.checkUpdates",
                "Check for Updates…",
                true,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ])?;
        menu.append(&application)?;
    }
    let file = Submenu::new(app, "File", true)?;
    append_actions(
        app,
        &file,
        &[
            ("file.newProject", "New Project…", None),
            ("file.openProject", "Open Project…", None),
            (
                "file.openProjectWindow",
                "Open Project in New Window…",
                None,
            ),
            ("file.renameProject", "Rename Project…", None),
            ("file.removeProject", "Remove Project…", None),
        ],
    )?;
    file.append(&PredefinedMenuItem::separator(app)?)?;
    let new = Submenu::new(app, "New", true)?;
    append_actions(
        app,
        &new,
        &[
            ("file.newQuery", "Query Console", None),
            ("file.newSession", "Console with Independent Session", None),
            ("file.newSql", "SQL File", None),
            ("schema.newTable", "Table", None),
            ("schema.newView", "View", None),
            ("schema.newSchema", "Schema", None),
            ("file.newConnection", "Data Source…", None),
        ],
    )?;
    file.append(&new)?;
    file.append(&PredefinedMenuItem::separator(app)?)?;
    append_actions(
        app,
        &file,
        &[
            ("file.exportDdl", "Export DDL…", None),
            ("tools.createTable", "Create Table…", None),
            ("tools.tableDesigner", "Table Designer…", None),
            ("tools.schemaDiagram", "Schema Diagram…", None),
            ("tools.compareSchemas", "Compare Schemas…", None),
            ("tools.serverActivity", "Server Activity…", None),
            ("tools.bulkImport", "Bulk Import (COPY)…", None),
            ("file.backupDatabase", "Back Up Database…", None),
            ("file.restoreDatabase", "Restore Database…", None),
            ("file.openSql", "Open SQL File…", Some("CmdOrCtrl+O")),
            ("file.saveSql", "Save", Some("CmdOrCtrl+S")),
            ("file.saveSqlAs", "Save As…", Some("CmdOrCtrl+Shift+S")),
            ("file.closeTab", "Close Tab", Some("CmdOrCtrl+W")),
        ],
    )?;
    file.append(&PredefinedMenuItem::separator(app)?)?;
    append_actions(
        app,
        &file,
        &[(
            "tools.dataSources",
            "Data Sources…",
            Some("CmdOrCtrl+Shift+Comma"),
        )],
    )?;
    #[cfg(not(target_os = "macos"))]
    file.append(&PredefinedMenuItem::quit(app, None)?)?;
    menu.append(&file)?;
    let edit = Submenu::new(app, "Edit", true)?;
    append_actions(
        app,
        &edit,
        &[
            ("edit.undo", "Undo", Some("CmdOrCtrl+Z")),
            ("edit.redo", "Redo", Some("CmdOrCtrl+Shift+Z")),
        ],
    )?;
    edit.append_items(&[
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::cut(app, None)?,
        &PredefinedMenuItem::copy(app, None)?,
        &PredefinedMenuItem::paste(app, None)?,
        &PredefinedMenuItem::select_all(app, None)?,
        &PredefinedMenuItem::separator(app)?,
    ])?;
    append_actions(
        app,
        &edit,
        &[
            ("edit.find", "Find…", Some("CmdOrCtrl+F")),
            ("edit.replace", "Replace…", Some("CmdOrCtrl+Alt+F")),
        ],
    )?;
    edit.append(&PredefinedMenuItem::separator(app)?)?;
    append_actions(
        app,
        &edit,
        &[
            ("code.complete", "Code Completion", Some("Ctrl+Space")),
            (
                "code.completeSmart",
                "Type-Matching Completion",
                Some("Ctrl+Shift+Space"),
            ),
            ("code.completionSettings", "SQL Completion Settings…", None),
            ("code.documentation", "Quick Documentation", Some("F1")),
            ("code.format", "Reformat Code", Some("CmdOrCtrl+Alt+L")),
            (
                "code.toggleComment",
                "Comment with Line Comment",
                Some("CmdOrCtrl+Slash"),
            ),
        ],
    )?;
    let folding = Submenu::new(app, "Folding", true)?;
    append_actions(
        app,
        &folding,
        &[
            ("code.unfold", "Expand", None),
            ("code.fold", "Collapse", None),
            ("code.unfoldAll", "Expand All", None),
            ("code.foldAll", "Collapse All", None),
        ],
    )?;
    edit.append(&folding)?;
    menu.append(&edit)?;
    let view = Submenu::new(app, "View", true)?;
    append_actions(
        app,
        &view,
        &[
            ("view.database", "Database", Some("CmdOrCtrl+1")),
            ("view.history", "Query History", Some("CmdOrCtrl+2")),
            ("view.files", "Files", None),
            ("view.structure", "Structure", None),
            ("view.ai", "AI Chat", None),
            ("view.toggleExplorer", "Show / Hide Database Explorer", None),
            ("view.toggleResults", "Show / Hide Services", None),
        ],
    )?;
    view.append(&PredefinedMenuItem::separator(app)?)?;
    append_actions(
        app,
        &view,
        &[
            ("view.toggleTheme", "Switch Color Theme", None),
            (
                "view.editorZoomIn",
                "Increase Editor Font Size",
                Some("CmdOrCtrl+Equal"),
            ),
            (
                "view.editorZoomOut",
                "Decrease Editor Font Size",
                Some("CmdOrCtrl+Minus"),
            ),
            (
                "view.editorZoomReset",
                "Reset Editor Font Size",
                Some("CmdOrCtrl+0"),
            ),
        ],
    )?;
    menu.append(&view)?;
    let navigate = Submenu::new(app, "Navigate", true)?;
    append_actions(
        app,
        &navigate,
        &[
            (
                "navigate.declaration",
                "Go to Declaration",
                Some("CmdOrCtrl+B"),
            ),
            (
                "navigate.selectInDatabase",
                "Select in Database Explorer",
                Some("Alt+Shift+B"),
            ),
            ("navigate.findUsages", "Find Usages", Some("Alt+F7")),
            ("navigate.back", "Back", Some("CmdOrCtrl+[")),
            ("navigate.forward", "Forward", Some("CmdOrCtrl+]")),
            ("navigate.gotoLine", "Line:Column…", Some("CmdOrCtrl+L")),
            ("navigate.focusEditor", "Jump to Query Console", None),
            ("navigate.focusExplorer", "Jump to Database Explorer", None),
            ("navigate.nextTab", "Next Query Tab", Some("Ctrl+Tab")),
            (
                "navigate.previousTab",
                "Previous Query Tab",
                Some("Ctrl+Shift+Tab"),
            ),
        ],
    )?;
    menu.append(&navigate)?;
    let run = Submenu::new(app, "Run", true)?;
    append_actions(
        app,
        &run,
        &[
            (
                "run.statement",
                "Execute Statement",
                Some("CmdOrCtrl+Enter"),
            ),
            (
                "run.all",
                "Execute All Statements",
                Some("CmdOrCtrl+Shift+Enter"),
            ),
            ("run.explain", "Explain Plan", Some("CmdOrCtrl+Alt+Enter")),
            ("run.analyze", "Analyze Query…", None),
            ("run.cancel", "Stop Execution", Some("CmdOrCtrl+Period")),
            ("ai.settings", "AI Settings…", None),
            ("query.assistant", "Build Query with Local AI…", None),
            ("query.explain", "Explain SQL with Local AI…", None),
            ("query.modify", "Modify SQL with Local AI…", None),
            ("query.fix", "Fix SQL Error with Local AI…", None),
            ("grid.submit", "Submit Grid Changes", None),
            ("grid.commit", "Submit and Commit", None),
            ("grid.rollback", "Roll Back", None),
        ],
    )?;
    run.append(&PredefinedMenuItem::separator(app)?)?;
    append_actions(
        app,
        &run,
        &[
            (
                "tools.refreshSchema",
                "Refresh Data Source",
                Some("CmdOrCtrl+Shift+R"),
            ),
            ("tools.disconnect", "Deactivate Data Source", None),
        ],
    )?;
    menu.append(&run)?;
    let window = Submenu::new(app, "Window", true)?;
    window.append_items(&[
        &PredefinedMenuItem::minimize(app, None)?,
        &PredefinedMenuItem::maximize(app, None)?,
    ])?;
    window.append(&PredefinedMenuItem::separator(app)?)?;
    let editor_tabs = Submenu::new(app, "Editor Tabs", true)?;
    append_actions(
        app,
        &editor_tabs,
        &[
            ("file.closeTab", "Close", None),
            ("file.closeOtherTabs", "Close Other Tabs", None),
            ("file.closeAllTabs", "Close All Tabs", None),
            ("file.closeUnpinnedTabs", "Close All but Pinned", None),
            ("file.closeUnmodifiedTabs", "Close Unmodified Tabs", None),
            ("file.closeTabsLeft", "Close Tabs to the Left", None),
            ("file.closeTabsRight", "Close Tabs to the Right", None),
            ("file.pinTab", "Pin Active Tab", None),
            (
                "file.reopenTab",
                "Reopen Closed Tab",
                Some("CmdOrCtrl+Shift+T"),
            ),
        ],
    )?;
    window.append(&editor_tabs)?;
    append_actions(
        app,
        &window,
        &[(
            "view.maximizeEditor",
            "Hide All Tool Windows",
            Some("Ctrl+Shift+F12"),
        )],
    )?;
    menu.append(&window)?;
    let help = Submenu::new(app, "Help", true)?;
    append_actions(
        app,
        &help,
        &[
            (
                "navigate.findAction",
                "Find Action…",
                Some("CmdOrCtrl+Shift+A"),
            ),
            ("help.shortcuts", "Keyboard Shortcuts", None),
            ("help.checkUpdates", "Check for Updates…", None),
            ("help.documentation", "Getting Started", None),
            ("help.diagnostics", "Support Diagnostics…", None),
            ("help.about", "About Taube", None),
        ],
    )?;
    menu.append(&help)?;
    Ok(menu)
}
