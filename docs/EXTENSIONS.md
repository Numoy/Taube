# PostgreSQL Extension Plugins

Taube models PostgreSQL extension support through a modular plugin architecture across the renderer (`src/renderer/extensions/`) and Rust backend (`src-tauri/src/extensions/`). Core UI surfaces (grid cells, dialogs, inspector, exports, SQL completion, Explorer menus, and Preferences) query extension registries rather than branching on specific extensions.

## Architecture Overview

1. **Extension introspection**: PostgreSQL catalogs installed extensions via `pg_catalog.pg_extension` into `SchemaInfo.extensions` (`DatabaseExtensionInfo`). Query results also resolve column type names (`ResultColumn.dataType`) for both table-backed and arbitrary read-only queries.
2. **Renderer plugin interface**: Each plugin implements `PostgresExtensionPlugin` in `src/renderer/extensions/types.ts` and registers in `extensionRegistry` (`src/renderer/extensions/registry.ts`).
3. **Host context**: Core components pass an opaque `ExtensionHostContext` (`preferences`, `updatePreferences`, and extension-scoped backend capabilities such as `transformGeometries`) to plugin views, cell editors, inspector previews, and settings panels.
4. **Rust backend descriptors & codecs**: `src-tauri/src/extensions/mod.rs` defines `ExtensionDescriptor` entries (`BUILTIN_EXTENSIONS`, `find_extension`) alongside extension-specific decoding, streaming export writers, and read-only SQL helpers (for example `src-tauri/src/extensions/postgis.rs`).

## `PostgresExtensionPlugin` Contract

Plugins live under `src/renderer/extensions/<plugin-id>/` and can opt into any subset of capabilities:

- **Identity & metadata**: `id`, `pgExtensionNames`, `label`, `description`, `capabilities` (shown as badges in **Preferences → Extensions**).
- **Column matching**: `matchesColumn(context)` and optional `matchesGridColumn(column, schema)`.
- **Grid cell rendering & clipboard**: `formatCellSummary(raw, context)` and `copyFormats` (adds format-specific copy entries in grid cell menus).
- **Custom cell dialog editor**: `cellEditor` (`formatInitialValue`, `normalizeInput`, `validateValue`, `Component`) rendered inside `GridCellDialog` when `gridEditorKind` returns `'extension'`.
- **Record inspector preview**: `InspectorPreview` component rendered inline for matching fields in `RecordInspector`.
- **Result workspace views**: `resultViews` tabs in the query result toolbar (`supports`, `Component`).
- **Result export formats**: `exportFormats` entries discovered dynamically by `GridExportDialog` (`columnSelectorLabel`, `matchingColumns`, `requestPatch`).
- **Explorer column SQL helpers**: `columnSqlActions` appended as a plugin submenu when right-clicking a matching column in `DatabaseExplorer`.
- **Preferences UI**: `SettingsSection` rendered inside the extension's card in **Preferences → Extensions**.
- **SQL completion & typing**: `completion` (`priorityFunctions`, `demotePrefixes`, `typeAliases`, `unqualifiedTypes` used by `sqlRoutineTypes.ts` and `completion.ts`).

## Adding a New PostgreSQL Extension

1. **Backend descriptor & IPC** (optional, needed only for binary decoding, streaming export, or database-side helpers):
   - Add a module under `src-tauri/src/extensions/<plugin>.rs` and register an `ExtensionDescriptor` in `BUILTIN_EXTENSIONS` inside `src-tauri/src/extensions/mod.rs`.
   - Expose any backend commands via `src-tauri/src/ipc/` and `src/shared/types.ts`.
2. **Renderer plugin module**:
   - Create `src/renderer/extensions/<plugin>/index.ts` exporting a `PostgresExtensionPlugin`.
   - Add any custom view, cell editor, inspector preview, or settings component in the same folder.
3. **Register the plugin**:
   - Add the plugin instance to `createExtensionRegistry([...])` in `src/renderer/extensions/registry.ts`.
   - Because core UI components read exclusively from `extensionRegistry`, no edits to grid dialogs, exports, inspector, preferences, or explorer menus are required.
4. **Tests**:
   - Add Vitest unit tests under `tests/unit/` (including `createExtensionRegistry([customPlugin])` coverage).
   - Add Playwright UI tests under `tests/ui/` covering column matching, custom views/editors/exports, and Explorer/Preferences integration.
