import type { ReactNode } from 'react';
import { Minus } from 'lucide-react';
import { QueryConsoleIcon as FileCode2 } from '../components/DatabaseIcons';
import { DatabaseExplorer } from '../explorer/DatabaseExplorer';
import type { AppController } from './appController';

interface SidebarPaneProps {
  app: AppController;
  navigatorMenu: ReactNode;
}

export function SidebarPane({ app, navigatorMenu }: SidebarPaneProps) {
  const { workspace, projectScope, dataSources, queryExecution, databaseTools, busy, command } =
    app;
  const { editor, history } = workspace.editor;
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
    schemaCache,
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
            onCompareSchemas={(id) => databaseTools.openSchemaTools('compare', id)}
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
              ...sourceErrors,
              ...Object.fromEntries(
                Object.entries(catalogErrors).map(([key, error]) => [
                  Object.keys(schemaCache).find((id) => key.startsWith(`${id}:`)) ?? key,
                  error,
                ]),
              ),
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
              addTab(text, sourceId);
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
            <div className="project-history-note">{projectName}</div>
            <div className="query-history">
              {history.length ? (
                history.map((entry, index) => (
                  <button key={index} className="history-item" onClick={() => addTab(entry.sql)}>
                    <span>
                      <FileCode2 size={14} />
                      {entry.time}
                      <small>{Math.round(entry.duration)} ms</small>
                    </span>
                    <code>{entry.sql.slice(0, 150)}</code>
                  </button>
                ))
              ) : (
                <div className="tree-empty">
                  No query history.
                  <small>Executed SQL appears here for this project.</small>
                </div>
              )}
            </div>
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
