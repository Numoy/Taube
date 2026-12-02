#[cfg(target_os = "macos")]
fn main() {
    use objc2::{MainThreadMarker, rc::Retained};
    use objc2_app_kit::{NSApplication, NSEventModifierFlags as Keys, NSMenu, NSMenuItem};
    use std::collections::BTreeMap;
    use tauri::{Runtime, menu::MenuItemKind};

    fn collect_actions<R: Runtime>(
        items: Vec<MenuItemKind<R>>,
        path: &str,
        actions: &mut BTreeMap<String, String>,
    ) {
        for item in items {
            if let Some(submenu) = item.as_submenu() {
                collect_actions(
                    submenu.items().unwrap(),
                    &format!("{path}{}/", submenu.text().unwrap()),
                    actions,
                );
            } else if let Some(action) = item.as_menuitem() {
                let key = format!("{path}{}", action.text().unwrap());
                assert!(action.is_enabled().unwrap(), "{key}");
                assert!(
                    actions.insert(key.clone(), action.id().0.clone()).is_none(),
                    "{key}"
                );
            }
        }
    }

    fn native_item(menu: &NSMenu, title: &str) -> Retained<NSMenuItem> {
        (0..menu.numberOfItems())
            .filter_map(|index| menu.itemAtIndex(index))
            .find(|item| item.title().to_string() == title)
            .unwrap_or_else(|| panic!("menu item {title:?} is missing"))
    }

    let main_thread =
        MainThreadMarker::new().expect("macOS menu tests run on the process main thread");
    let app = tauri::test::mock_app();
    let menu =
        fieldwork_lib::application_menu(app.handle()).expect("construct the application menu");
    let items = menu.items().unwrap();
    let titles: Vec<_> = items
        .iter()
        .map(|i| i.as_submenu().unwrap().text().unwrap())
        .collect();
    assert_eq!(
        titles,
        [
            "BirdSQL", "File", "Edit", "View", "Navigate", "Run", "Window", "Help"
        ]
    );

    let mut actions = BTreeMap::new();
    collect_actions(items, "", &mut actions);
    for (path, id) in [
        ("BirdSQL/Preferences…", "app.preferences"),
        (
            "File/New/Console with Independent Session",
            "file.newSession",
        ),
        ("File/Close Tab", "file.closeTab"),
        ("Edit/Folding/Collapse All", "code.foldAll"),
        ("View/AI Chat", "view.ai"),
        ("Navigate/Go to Declaration", "navigate.declaration"),
        ("Run/Execute Statement", "run.statement"),
        ("Run/Execute All Statements", "run.all"),
        ("Run/Submit Grid Changes", "grid.submit"),
        ("Run/Submit and Commit", "grid.commit"),
        ("Run/Roll Back", "grid.rollback"),
        ("Window/Editor Tabs/Close", "file.closeTab"),
        ("Window/Editor Tabs/Reopen Closed Tab", "file.reopenTab"),
        ("Help/Check for Updates…", "help.checkUpdates"),
    ] {
        assert_eq!(actions.get(path).map(String::as_str), Some(id), "{path}");
    }

    menu.set_as_app_menu().unwrap();
    let native = NSApplication::sharedApplication(main_thread)
        .mainMenu()
        .unwrap();
    for (path, key, modifiers) in [
        ("File/Save", "s", Keys::Command),
        ("File/Save As…", "s", Keys::Command | Keys::Shift),
        ("Edit/Code Completion", " ", Keys::Control),
        ("Navigate/Go to Declaration", "b", Keys::Command),
        ("Run/Execute Statement", "\r", Keys::Command),
        (
            "Run/Execute All Statements",
            "\r",
            Keys::Command | Keys::Shift,
        ),
        ("Run/Explain Plan", "\r", Keys::Command | Keys::Option),
        (
            "Window/Editor Tabs/Reopen Closed Tab",
            "t",
            Keys::Command | Keys::Shift,
        ),
    ] {
        let mut parent = native.clone();
        let mut segments = path.split('/').peekable();
        while let Some(segment) = segments.next() {
            let item = native_item(&parent, segment);
            if segments.peek().is_some() {
                parent = item.submenu().unwrap();
            } else {
                assert_eq!(item.keyEquivalent().to_string(), key, "{path}");
                assert_eq!(item.keyEquivalentModifierMask(), modifiers, "{path}");
            }
        }
    }
    println!("macOS menu hierarchy, command IDs and keyboard shortcuts passed.");
}

#[cfg(not(target_os = "macos"))]
fn main() {
    println!("The Cocoa menu test requires macOS.");
}
