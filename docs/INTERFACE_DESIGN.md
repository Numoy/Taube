# Interface layout

BirdSQL uses a restrained desktop palette, native system typography and a teal action accent. Dense query/results workflows keep their existing row sizes. Tool dialogs provide more room for labels, forms and reviewable data without changing SQL execution or transaction behavior.

## Query workspace

**Explorer** beside the project name opens or closes the last left-hand view. Its heading menu switches between Database Explorer and Query History and opens Data Sources. **AI chat** in the upper right opens the conversation directly. The arrow beside it opens Files or Structure in the same right-hand pane. When Services is closed, its button is available at the bottom edge. The editor and results use the full width between open panes.

Run shows whether the shortcut will use the selection, the statement at the caret, the entire script, or the statement chooser. Its tooltip includes the keyboard shortcut and the applicable statement or selection preview. Beside it, the connection selector shows the source name, database and configured environment. The adjoining selector shows the console’s selected schema. When the console uses its connection default, the selector shows the saved search path or “Default” if PostgreSQL supplies it. The AI sidebar shows the same target and spells out “Connection default”. On a narrow editor, secondary actions wrap onto a separate row.

Services starts collapsed for a fresh console. Running SQL reveals the result or error, and restored pinned results can reopen the dock immediately. An explicit show or hide choice is saved per project. Select **Show automatically for query results** in the Services options to return to the default. Server Activity shares this dock so the editor stays usable during monitoring.

The result grid groups counts of staged rows and the current PostgreSQL transaction state with Submit, Commit and Roll back. A submitted change can still be rolled back until the transaction is committed. In AI chat, verified identifiers in a completed answer can open a matching explorer entry or database definition.

## Dialog structure

Complex dialogs separate a header, scrollable content and a footer. Keep header/footer flex shrink disabled, give the content `min-height: 0` and `overflow: auto`, and constrain the shell to the viewport. Scroll the content rather than the entire form; the user must always be able to reach Cancel, Apply or the primary operation. A long filename, object name or error must wrap or scroll within its content region.

Desktop horizontal gutters are 24 pixels; compact variants use 16 pixels. Footers have no inherited outer margin. Use the existing surface, border, radius and shadow tokens. Form controls are normally 32–34 pixels high; WebKit native single-value selects require an explicit height, since minimum height alone can leave a short native control beside a tall input. Keep multiple-value selects tall enough to show their choices.

Preferences maintain the same bounded shell size across categories. Data-heavy import/filter tools use a wider shell than a simple confirmation. Backup, restore and DDL headers separate the connection name from its address. Server activity keeps its table, selected-query inspector and status summary distinct.

## CSS ownership

Component styles arrive through `App` before `src/renderer/styles/*.css` and the final design layers in `main.tsx`. The old `.confirm-dialog` defaults include a 440-pixel width, 24-pixel padding and whole-dialog scrolling. A component that owns its shell must explicitly override these with a selector such as `.confirm-dialog.support-diagnostics`; a single class can silently lose to the later legacy rule. Keep component geometry in its own stylesheet and avoid unrelated shared selectors overriding its header/footer padding.

Grid data tools share `.grid-dialog-header`, `.grid-dialog-body` and a direct footer in `editable-grid.css`. Existing forms, fieldsets, keyboard handlers and focus restoration own behavior. Presentation changes must not move submit controls outside their form or remove busy-state guards.

## Verification

`tests/ui/dialog-layout-polish.spec.ts` exercises actual WebKit layout in both themes at laptop and desktop dimensions with synthetic data. It checks viewport containment, control geometry, independently scrolling content and usable action bars; screenshots are written to ignored `verification/dialog-polish/after/` for visual review. Existing workflow suites cover persistence, focus, import/export, backup/restore, schema tools, server activity and query editing. Run the full WebKit suite separately from heavy native compilation.

The installer has its own [design and verification procedure](INSTALLER.md). Public packaging remains on the original signing Mac; changing presentation must not regenerate credentials, signing identities or the frozen helper.
