import type { ReactNode } from 'react';
import { Minus } from 'lucide-react';
import { QueryHistory } from './QueryHistory';
import { DatabaseExplorer } from '../explorer/DatabaseExplorer';
import type { AppController } from './appController';

interface SidebarPaneProps {
  app: AppController;
  navigatorMenu: ReactNode;
}

export function SidebarPane({ app, navigatorMenu }: SidebarPaneProps) {
  const { workspace, projectScope, dataSources, queryExecution, databaseTools, busy, command } =
    app;
  const { editor, history, setHistory, snippets, setSnippets } = workspace.editor;
  const { profileId, refreshing, connection, anySessionHasWork, validSessionSource, metadata } =
    workspace.sessions;
  const {
    profilesRef,
    selectedSourceId,
    profiles,
    displayProfileId,
    sourceMetadata,
    sourceErrors,
    catalogErrors,
    catalogLoading,
    loadingSources,
    sourceSaving,
  } = workspace.sources;
  const { gridBusy } = workspace.results;
  const { layout, sidebar, sidebarWidth } = workspace.layout;
  const { setRenameDialog } = workspace.dialogs;
  const { currentProject, addTab, projectName } = projectScope;
  const { explorerReveal } = projectScope.navigation;

  return (
    <>
      <aside
        className="sidebar"
        id="workspace-explorer"
        inert={gridBusy}
        style={{ width: sidebarWidth }}
      >
        {sidebar === 'database' ? (
          <DatabaseExplorer
            viewMenu={navigatorMenu}
            onDesignTable={(id, schema, table) =>
              databaseTools.openSchemaTools('design', id, schema, table)
            }
            onSchemaDiagram={(id, schema, table) =>
              databaseTools.openSchemaTools('diagram', id, schema, table)
            }
            onCompareSchemas={(id) => databaseTools.openSchemaTools('compare', id)}
            onBulkImport={(id, schema, table) => databaseTools.openBulkImport(id, schema, table)}
            restoreBlocked={anySessionHasWork()}
            onBackup={(id, scope) => databaseTools.openPgTool('backup', id, scope)}
            onRestore={(id) => databaseTools.openPgTool('restore', id)}
            onExportDdl={databaseTools.openDdlExport}
            reveal={explorerReveal ?? undefined}
            key={currentProject?.id}
            projectId={currentProject?.id ?? 'default'}
            projectName={projectName}
            onHide={layout.hideExplorer}
            connection={connection}
            profileId={displayProfileId}
            profiles={profiles}
            metadata={validSessionSource ? metadata : null}
            sourceMetadata={sourceMetadata}
            sourceErrors={{
              ...Object.fromEntries(
                Object.values(catalogErrors).map((entry) => [entry.sourceId, entry.message]),
              ),
              ...sourceErrors,
            }}
            catalogLoading={Object.values(catalogLoading)}
            onLoadCatalog={(id, request) => void dataSources.loadCatalogDetails(id, request)}
            onDuplicateSource={(id) => {
              void dataSources.duplicateSource(id);
            }}
            onRefreshObject={(table, id) => {
              if (id) void dataSources.refreshObject(table, id);
            }}
            loadingSourceIds={loadingSources}
            onExpandSource={(id) => {
              void dataSources.introspectSource(id);
            }}
            onRefreshSource={(id) => {
              void dataSources.introspectSource(id, true);
            }}
            onConnectSource={(id) => {
              void dataSources.connectSource(id);
            }}
            onDisconnectSource={(id) => {
              if (id === profileId) void dataSources.disconnect();
            }}
            refreshing={refreshing}
            busy={busy || sourceSaving}
            onManage={dataSources.manage}
            onRenameProfile={(id) => {
              const source = profilesRef.current.find((profile) => profile.id === id);
              if (source && !busy)
                setRenameDialog({ kind: 'source', id, name: source.config.name });
            }}
            onAction={command}
            onCopy={(text) => void app.copyText(text)}
            onQuery={(text, sourceId) => {
              addTab(text, sourceId, sourceId && sourceId !== selectedSourceId ? null : undefined);
            }}
            onOpenTable={queryExecution.previewTable}
            onInsert={(text, sourceId) => {
              if (!sourceId || sourceId === selectedSourceId) editor.current?.insert(text);
              else addTab(text, sourceId, null);
            }}
          />
        ) : (
          <>
            <div className="sidebar-heading history-heading">
              {navigatorMenu}
              <button
                className="icon-button"
                aria-label="Hide history"
                onClick={layout.hideExplorer}
              >
                <Minus size={15} />
              </button>
            </div>
            <QueryHistory
              key={currentProject?.id}
              projectName={projectName}
              history={history}
              snippets={snippets}
              onSaveSnippets={setSnippets}
              onToggleStar={(index) =>
                setHistory((previous) =>
                  previous.map((entry, idx) =>
                    idx === index ? { ...entry, starred: !entry.starred } : entry,
                  ),
                )
              }
              onInsertSnippet={(sql) => editor.current?.insert(sql)}
              sourceName={profiles.find((profile) => profile.id === selectedSourceId)?.config.name}
              onOpen={(sql) => addTab(sql)}
            />
          </>
        )}
      </aside>
      <div
        className="panel-divider sidebar-divider"
        inert={gridBusy}
        {...layout.divider('sidebar')}
      />
    </>
  );
}
