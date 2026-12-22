import { api } from '../api';
import { connectionErrorText } from '../connections/connection';
import { ContextMenu, type MenuEntry } from '../components/Menus';
import { editorContextEntries, editorTabContextEntries } from '../editor/EditorContextEntries';
import { resultTabContextEntries, type ResultTabAction } from '../grid/ResultTabs';
import { FindActionDialog } from '../components/FindActionDialog';
import { useDialogFocus } from '../components/useDialogFocus';
import { QueryExecutionDialogs } from './useQueryActions';
import { ConsoleRename } from '../editor/ConsoleRename';
import SourceCredentials from '../connections/SourceCredentials';
import { WorkspaceNavigationDialogs } from './WorkspaceNavigationDialogs';
import { LazyDialog, lazyNamed } from '../components/LazyDialog';
import {
  AboutDialog,
  GoToLineDialog,
  ShortcutsPopover,
  UnsavedChangesDialog,
} from './WorkbenchInlineDialogs';
import { formatDatabaseError } from './workbenchActions';
import type { AppController } from './appController';

const SchemaDesigner = lazyNamed(() => import('../tools/SchemaDesigner'), 'SchemaDesigner');
const SchemaCompare = lazyNamed(() => import('../tools/SchemaCompare'), 'SchemaCompare');
const ErDiagram = lazyNamed(() => import('../tools/ErDiagram'), 'ErDiagram');
const BulkImportDialog = lazyNamed(() => import('../tools/BulkImportDialog'), 'BulkImportDialog');
const AiSettings = lazyNamed(() => import('../assistant/AiSettings'), 'AiSettings');
const QueryAssistant = lazyNamed(() => import('../assistant/QueryAssistant'), 'QueryAssistant');
const UpdateDialog = lazyNamed(() => import('../components/UpdateDialog'), 'UpdateDialog');
const GettingStarted = lazyNamed(
  () => import('../components/GettingStartedDialog'),
  'GettingStarted',
);
const SupportDiagnostics = lazyNamed(
  () => import('../components/SupportDiagnostics'),
  'SupportDiagnostics',
);
const PgToolsDialog = lazyNamed(() => import('../tools/PgToolsDialog'), 'PgToolsDialog');
const DdlExportDialog = lazyNamed(() => import('../tools/DdlExportDialog'), 'DdlExportDialog');
const ConnectionManager = lazyNamed(
  () => import('../connections/ConnectionManager'),
  'ConnectionManager',
);
const PreferencesDialog = lazyNamed(
  () => import('../components/PreferencesDialog'),
  'PreferencesDialog',
);
const ProjectTransferDialog = lazyNamed(
  () => import('../projects/ProjectTransferDialog'),
  'ProjectTransferDialog',
);
const CompletionSettings = lazyNamed(
  () => import('../editor/CompletionSettings'),
  'CompletionSettings',
);
const RecoveryDialog = lazyNamed(() => import('../grid/RecoveryDialog'), 'RecoveryDialog');

interface WorkbenchDialogsProps {
  app: AppController;
  menuGroups: { label: string; entries: MenuEntry[] }[];
  runFoundAction(id: string): void;
}

export function WorkbenchDialogs({ app, menuGroups, runFoundAction }: WorkbenchDialogsProps) {
  const {
    workspace,
    projectScope,
    sqlAssistant,
    dataSources,
    resultActions,
    queryExecution,
    editorTabs,
    databaseTools,
    busy,
    command,
  } = app;
  const {
    editor,
    unsavedTab,
    fileBusy,
    setUnsavedTab,
    setPendingClose,
    closedTabs,
    active,
    cursor,
    tabsRef,
    tabAwaitingClose,
    closeSaveError,
    pendingClose,
    tabs,
    publishTabs,
  } = workspace.editor;
  const { projectGeneration } = workspace.projects;
  const { profileId, connecting, tabRunning, pendingExecution, setConnection, lastConnectFailure } =
    workspace.sessions;
  const {
    selectedMetadata,
    managerInitialTab,
    modal,
    sourceCredentials,
    setModal,
    profilesRef,
    profiles,
    setProfiles,
    setSourceCredentials,
    pendingSourceRequest,
    storeCredentials,
    rememberedCredentials,
    sourceConfig,
    config,
    setConfig,
    managerId,
    connectError,
    setConnectError,
    sshHostKey,
    setSshHostKey,
    ensureCredentials,
    importDataGripCredentials,
    schemaCache,
  } = workspace.sources;
  const { recoveryTabId, gridBusy, setRecoveryTabId } = workspace.results;
  const { projectTransfer, setProjectTransfer } = workspace.projects;
  const {
    aiSettingsOpen,
    completionSettingsOpen,
    assistantContext,
    setCompletionSettingsOpen,
    setAiSettingsOpen,
    ai,
    completionLearning,
  } = workspace.assistant;
  const { activity } = workspace.jobs;
  const {
    pgTool,
    ddlExport,
    schemaTools,
    bulkImport,
    setSchemaTools,
    setPgTool,
    setDdlExport,
    setBulkImport,
  } = workspace.tools;
  const {
    preferencesOpen,
    setPreferencesOpen,
    preferences,
    preferencesError,
    updatePreferences,
    resetPreferences,
  } = workspace.preferences;
  const {
    setHelp,
    setAbout,
    setFindAction,
    setContextMenu,
    setResultMenu,
    renameDialog,
    gettingStartedOpen,
    diagnosticsOpen,
    findAction,
    about,
    resultMenu,
    setGettingStartedOpen,
    setDiagnosticsOpen,
    help,
    setRenameDialog,
    contextMenu,
    setGotoPosition,
    gotoPosition,
  } = workspace.dialogs;
  const { projects, updates, addTab, queryActions, navigation } = projectScope;
  const actionDialog = useDialogFocus<HTMLElement>(findAction, {
    onEscape: () => {
      setFindAction(false);
      editor.current?.focus();
    },
  });
  const { cancelCatalogRequest, pendingCatalogRequest, retryCatalog } = projectScope.navigation;
  const { replaceSuggestedQuery, closeAssistant, connectAssistantSource, applySuggestedQuery } =
    sqlAssistant;

  async function handleRename(name: string) {
    if (!renameDialog) return false;
    const generation = projectGeneration.current;
    if (renameDialog.kind === 'result') {
      const tab = tabsRef.current.find((item) => item.id === renameDialog.id);
      const index = renameDialog.index ?? 0;
      const result = tab?.result?.statements[index];
      if (!tab || !result || tab.hiddenResults?.includes(index))
        throw new Error('This result was closed before it could be renamed.');
      const resultId = resultActions.gridResultId(tab, index);
      const response = await resultActions.manageGridResults(resultId ? [resultId] : []);
      if (generation !== projectGeneration.current) return false;
      if (!response.ok) throw new Error(formatDatabaseError(response.error));
      if (tabsRef.current.find((item) => item.id === tab.id)?.result?.statements[index] !== result)
        throw new Error('This result changed before it could be renamed.');
      publishTabs((previous) =>
        previous.map((item) =>
          item.id === tab.id
            ? {
                ...item,
                resultTitles: { ...item.resultTitles, [index]: name },
                pinnedResultRecipes: item.pinnedResultRecipes?.map((recipe) =>
                  recipe.id === item.resultRecipeIds?.[index] ? { ...recipe, title: name } : recipe,
                ),
              }
            : item,
        ),
      );
      return true;
    }
    if (renameDialog.kind === 'tab') {
      publishTabs((previous) =>
        previous.map((tab) => (tab.id === renameDialog.id ? { ...tab, name } : tab)),
      );
      return true;
    }
    const next = profilesRef.current.map((profile) =>
      profile.id === renameDialog.id
        ? { ...profile, config: { ...profile.config, name } }
        : profile,
    );
    const response = await projects.saveProfiles(next);
    if (generation !== projectGeneration.current) return false;
    if (!response.ok) throw new Error(response.error.message);
    profilesRef.current = response.value;
    setProfiles(response.value);
    if (profileId === renameDialog.id) {
      setConnection((previous) => (previous ? { ...previous, name } : null));
      setConfig((previous) => ({ ...previous, name }));
    }
    return true;
  }

  async function handleCredentialConnect(password: string) {
    if (!sourceCredentials) return false;
    const source = profilesRef.current.find((profile) => profile.id === sourceCredentials.sourceId);
    if (!source) return false;
    if (!(await storeCredentials(source, { ...rememberedCredentials(source), password }))) {
      setSourceCredentials((previous) =>
        previous
          ? {
              ...previous,
              error:
                'The password could not be saved to macOS Keychain. Check the status message and retry.',
            }
          : null,
      );
      return false;
    }
    if (sourceCredentials.kind === 'assistant') {
      const reply = await connectAssistantSource();
      if (reply.ok) setSourceCredentials(null);
      return reply.ok;
    }
    if (
      (sourceCredentials.kind === 'definition' || sourceCredentials.kind === 'usages') &&
      pendingCatalogRequest.current
    ) {
      const request = pendingCatalogRequest.current;
      const success = await retryCatalog(request);
      if (success) setSourceCredentials(null);
      return success;
    }
    const success =
      sourceCredentials.kind === 'introspect'
        ? await dataSources.introspectSource(source.id, true)
        : sourceCredentials.kind === 'object' && sourceCredentials.table
          ? await dataSources.refreshObject(sourceCredentials.table, source.id)
          : sourceCredentials.kind === 'connect'
            ? await dataSources.connectSource(source.id)
            : await queryExecution.managerConnect(sourceConfig(source), source.id);
    if (!success && lastConnectFailure.current && sourceCredentials.kind === 'execute')
      setSourceCredentials((previous) =>
        previous
          ? {
              ...previous,
              error: connectionErrorText(lastConnectFailure.current!, sourceConfig(source)),
            }
          : null,
      );
    return success;
  }

  const recoveryTab = recoveryTabId ? tabs.find((tab) => tab.id === recoveryTabId) : undefined;
  const contextMenuTab =
    contextMenu?.kind === 'tab' ? tabs.find((tab) => tab.id === contextMenu.tabId) : undefined;
  const resultMenuTab = resultMenu ? tabs.find((tab) => tab.id === resultMenu.tabId) : undefined;
  const schemaDesignSource =
    schemaTools?.kind === 'design' || schemaTools?.kind === 'diagram'
      ? schemaTools.sources.find((source) => source.id === schemaTools.sourceId)
      : undefined;
  const pgToolSource = pgTool
    ? profiles.find((source) => source.id === pgTool.sourceId)
    : undefined;
  const ddlExportSource = ddlExport
    ? profiles.find((source) => source.id === ddlExport.sourceId)
    : undefined;
  const bulkImportSource = bulkImport
    ? profiles.find((source) => source.id === bulkImport.sourceId)
    : undefined;
  const closeAiSettings = () => {
    setAiSettingsOpen(false);
    void ai.refresh();
  };
  const closeConnectionManager = () => {
    pendingExecution.current = null;
    pendingSourceRequest.current = null;
    setModal(false);
  };

  return (
    <>
      {recoveryTabId && (
        <LazyDialog onClose={() => setRecoveryTabId(null)}>
          <RecoveryDialog
            edits={recoveryTab?.recoveredEdits ?? []}
            onClose={() => setRecoveryTabId(null)}
            onCopy={(text) => {
              void app.copyText(text);
            }}
            onDiscard={() => {
              publishTabs((items) =>
                items.map((tab) =>
                  tab.id === recoveryTabId ? { ...tab, recoveredEdits: [] } : tab,
                ),
              );
              setRecoveryTabId(null);
            }}
          />
        </LazyDialog>
      )}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          label={contextMenu.kind === 'editor' ? 'SQL editor actions' : 'Editor tab actions'}
          entries={
            contextMenu.kind === 'editor'
              ? [
                  ...editorContextEntries({
                    hasEditor: !!active,
                    busy: projectScope.queryBusy,
                    hasSelection: cursor.selected,
                    readOnly: !!active?.definition,
                  }).map((entry) =>
                    gridBusy && !['edit.copy', 'edit.selectAll'].includes(entry.id)
                      ? { ...entry, disabled: true }
                      : entry,
                  ),
                  ...(!cursor.selected
                    ? [
                        { id: 'source-separator', label: '', separator: true },
                        { id: 'tools.chooseSource', label: 'Choose Data Source…', disabled: busy },
                        { id: 'tools.dataSources', label: 'Data Sources…', disabled: busy },
                      ]
                    : []),
                ]
              : editorTabContextEntries({
                  tabIds: tabs.map((tab) => tab.id),
                  targetId: contextMenu.tabId ?? '',
                  runningId:
                    contextMenuTab && tabRunning(contextMenuTab) ? contextMenuTab.id : null,
                  targetPath: contextMenuTab?.path ?? null,
                  fileBusy,
                  hasClosedTabs: !!closedTabs.length,
                  pinnedTabIds: tabs.filter((tab) => tab.pinned).map((tab) => tab.id),
                })
          }
          onClose={() => setContextMenu(null)}
          onAction={(id) => {
            if (id === 'tab.save') void editorTabs.saveSqlFile(contextMenu.tabId);
            else if (id === 'tab.saveAs') void editorTabs.saveSqlFile(contextMenu.tabId, true);
            else if (id === 'tab.close' && contextMenu.tabId)
              editorTabs.closeTab(contextMenu.tabId);
            else if (id === 'tab.closeOther') editorTabs.closeTabGroup('other', contextMenu.tabId);
            else if (id === 'tab.closeAll') editorTabs.closeTabGroup('all');
            else if (id === 'tab.closeUnpinned') editorTabs.closeTabGroup('unpinned');
            else if (id === 'tab.pin') editorTabs.pinTab(contextMenu.tabId);
            else if (id === 'tab.closeUnmodified') editorTabs.closeTabGroup('unmodified');
            else if (id === 'tab.closeLeft') editorTabs.closeTabGroup('left', contextMenu.tabId);
            else if (id === 'tab.closeRight') editorTabs.closeTabGroup('right', contextMenu.tabId);
            else if (id === 'tab.reopen') editorTabs.reopenTab();
            else if (id === 'tab.copyPath') void app.copyText(contextMenuTab?.path ?? '');
            else if (id === 'tab.rename') {
              if (contextMenuTab)
                setRenameDialog({ kind: 'tab', id: contextMenuTab.id, name: contextMenuTab.name });
            } else if (id === 'tab.independent') {
              if (contextMenuTab && !contextMenuTab.definition)
                addTab(
                  contextMenuTab.sql,
                  contextMenuTab.dataSourceId ?? null,
                  contextMenuTab.schemaName ?? null,
                  true,
                );
            } else if (id === 'tab.duplicate') {
              if (contextMenuTab && !contextMenuTab.definition)
                addTab(
                  contextMenuTab.sql,
                  contextMenuTab.dataSourceId ?? null,
                  contextMenuTab.schemaName ?? null,
                );
            } else command(id, true);
          }}
        />
      )}
      {resultMenu && (
        <ContextMenu
          x={resultMenu.x}
          y={resultMenu.y}
          label="Result tab actions"
          entries={resultTabContextEntries(
            resultMenuTab?.result?.statements.filter(
              (_, index) => !resultMenuTab.hiddenResults?.includes(index),
            ).length ?? 0,
            busy,
            !!resultMenuTab?.pinnedResults?.includes(resultMenu.index),
            resultMenuTab?.result?.statements.filter(
              (_, index) =>
                !resultMenuTab.hiddenResults?.includes(index) &&
                !resultMenuTab.pinnedResults?.includes(index),
            ).length ?? 0,
          )}
          onClose={() => setResultMenu(null)}
          onAction={(id) =>
            editorTabs.resultTabAction(id as ResultTabAction, resultMenu.tabId, resultMenu.index)
          }
        />
      )}
      {gotoPosition !== null && (
        <GoToLineDialog
          value={gotoPosition}
          onChange={setGotoPosition}
          onSubmit={(line, column) => {
            setGotoPosition(null);
            editor.current?.gotoPosition(line, column);
            requestAnimationFrame(() => editor.current?.focus());
          }}
          onCancel={() => {
            setGotoPosition(null);
            requestAnimationFrame(() => editor.current?.focus());
          }}
        />
      )}
      {findAction && (
        <FindActionDialog
          groups={menuGroups}
          dialog={actionDialog}
          onRun={runFoundAction}
          onClose={() => setFindAction(false)}
        />
      )}
      {unsavedTab && (
        <UnsavedChangesDialog
          tabName={tabAwaitingClose?.name}
          hasPath={!!tabAwaitingClose?.path}
          fileBusy={fileBusy}
          closeSaveError={closeSaveError}
          onCancel={() => {
            setUnsavedTab(null);
            setPendingClose([]);
          }}
          onDiscard={() => editorTabs.closeTabs(pendingClose, unsavedTab)}
          onSaveAs={() => void editorTabs.saveClosingTab(true)}
          onSave={() => void editorTabs.saveClosingTab()}
        />
      )}
      <QueryExecutionDialogs actions={queryActions} />
      {schemaTools?.kind === 'design' && (
        <LazyDialog onClose={() => setSchemaTools(null)}>
          <SchemaDesigner
            sourceName={schemaDesignSource?.config.name ?? 'Data source'}
            schema={schemaTools.schema}
            table={schemaTools.table}
            createNew={schemaTools.createNew}
            readOnly={schemaDesignSource?.config.readOnly}
            onLoad={(schema) => databaseTools.loadToolSchema(schemaTools.sourceId, schema)}
            onOpenSql={(sql) =>
              databaseTools.openSchemaSql(sql, schemaTools.sourceId, schemaTools.schema)
            }
            onClose={() => setSchemaTools(null)}
          />
        </LazyDialog>
      )}
      {schemaTools?.kind === 'diagram' && (
        <LazyDialog onClose={() => setSchemaTools(null)}>
          <ErDiagram
            sourceName={schemaDesignSource?.config.name ?? 'Data source'}
            schema={
              schemaCache[schemaTools.sourceId]?.schema ??
              selectedMetadata ?? {
                schemas: [schemaTools.schema],
                searchPath: [schemaTools.schema],
                tables: [],
                routines: [],
              }
            }
            initialSchema={schemaTools.schema}
            initialTable={schemaTools.table}
            onOpenTable={(table) => {
              setSchemaTools(null);
              void queryExecution.previewTable(table, schemaTools.sourceId);
            }}
            onCopyText={(text) => void app.copyText(text)}
            onClose={() => setSchemaTools(null)}
          />
        </LazyDialog>
      )}
      {schemaTools?.kind === 'compare' && (
        <LazyDialog onClose={() => setSchemaTools(null)}>
          <SchemaCompare
            sources={schemaTools.sources.map((source) => ({
              id: source.id,
              name: source.config.name,
              readOnly: source.config.readOnly,
              schemas: schemaCache[source.id]?.schema.schemas,
            }))}
            initialSourceId={schemaTools.sourceId}
            onLoad={databaseTools.loadToolSchema}
            onLoadRows={databaseTools.loadToolRows}
            onOpenSql={databaseTools.openSchemaSql}
            onClose={() => setSchemaTools(null)}
          />
        </LazyDialog>
      )}
      {aiSettingsOpen && (
        <LazyDialog onClose={closeAiSettings}>
          <AiSettings ai={ai} onClose={closeAiSettings} />
        </LazyDialog>
      )}
      {assistantContext && (
        <LazyDialog onClose={closeAssistant}>
          <QueryAssistant
            initialMode={assistantContext.mode}
            selectionLabel={
              assistantContext.target &&
              (assistantContext.target.from !== 0 ||
                assistantContext.target.to !== assistantContext.target.document.length)
                ? 'Selected SQL'
                : 'Current SQL draft'
            }
            errorContext={assistantContext.errorContext}
            onReplace={assistantContext.target ? replaceSuggestedQuery : undefined}
            activity={activity}
            activityOrigin={resultActions.jobOrigin(assistantContext.sourceId)}
            onBackground={() => {
              closeAssistant();
              resultActions.showActivity();
            }}
            schema={
              assistantContext.schema && assistantContext.schemaName
                ? { ...assistantContext.schema, searchPath: [assistantContext.schemaName] }
                : assistantContext.schema
            }
            currentSql={assistantContext.sql}
            sourceName={assistantContext.sourceName}
            sourceSelected={!!assistantContext.sourceId}
            connectionId={assistantContext.connectionId}
            onConnect={connectAssistantSource}
            onClose={closeAssistant}
            onApply={applySuggestedQuery}
          />
        </LazyDialog>
      )}
      {updates.open && (
        <LazyDialog onClose={() => updates.setOpen(false)}>
          <UpdateDialog updates={updates} />
        </LazyDialog>
      )}
      {gettingStartedOpen && (
        <LazyDialog onClose={() => setGettingStartedOpen(false)}>
          <GettingStarted
            onClose={() => setGettingStartedOpen(false)}
            onConnect={() => dataSources.openGettingStartedSource('general')}
            onImport={() => dataSources.openGettingStartedSource('import')}
            onAiSettings={() => {
              setGettingStartedOpen(false);
              setAiSettingsOpen(true);
            }}
          />
        </LazyDialog>
      )}
      {diagnosticsOpen && (
        <LazyDialog onClose={() => setDiagnosticsOpen(false)}>
          <SupportDiagnostics onClose={() => setDiagnosticsOpen(false)} />
        </LazyDialog>
      )}
      {about && <AboutDialog onClose={() => setAbout(false)} />}
      {renameDialog && (
        <ConsoleRename
          key={`${renameDialog.kind}:${renameDialog.id}`}
          kind={renameDialog.kind}
          name={renameDialog.name}
          onClose={() => setRenameDialog(null)}
          onRename={handleRename}
        />
      )}
      {sourceCredentials && (
        <SourceCredentials
          key={`${sourceCredentials.sourceId}:${sourceCredentials.kind}`}
          name={
            profiles.find((profile) => profile.id === sourceCredentials.sourceId)?.config.name ??
            'data source'
          }
          error={sourceCredentials.error}
          onClose={() => {
            setSourceCredentials(null);
            pendingExecution.current = null;
            pendingSourceRequest.current = null;
            cancelCatalogRequest();
          }}
          onConnect={handleCredentialConnect}
        />
      )}
      {pgTool && (
        <LazyDialog onClose={() => setPgTool(null)}>
          <PgToolsDialog
            sshEnabled={!!pgToolSource?.config.ssh?.enabled}
            mode={pgTool.mode}
            sourceName={pgToolSource?.config.name ?? 'Data source'}
            target={
              pgToolSource
                ? `${pgToolSource.config.database} @ ${pgToolSource.config.host}:${pgToolSource.config.port}`
                : ''
            }
            initialScope={pgTool.scope}
            onBackup={databaseTools.backupDatabase}
            onRestore={databaseTools.restoreDatabase}
            onCancel={async (id) => {
              await activity.cancel(id);
              const job = activity.jobs.find((job) => job.id === id);
              if (job?.state === 'running' && job.detail) throw new Error(job.detail);
            }}
            onBackground={() => {
              setPgTool(null);
              resultActions.showActivity();
            }}
            onClose={() => setPgTool(null)}
          />
        </LazyDialog>
      )}
      {ddlExport && (
        <LazyDialog onClose={() => setDdlExport(null)}>
          <DdlExportDialog
            sourceName={ddlExportSource?.config.name ?? 'Data source'}
            database={ddlExportSource?.config.database ?? ''}
            initialScope={ddlExport.scope}
            onExport={databaseTools.exportDdl}
            onBackground={() => {
              setDdlExport(null);
              resultActions.showActivity();
            }}
            onClose={() => setDdlExport(null)}
          />
        </LazyDialog>
      )}
      {bulkImport && (
        <LazyDialog onClose={() => setBulkImport(null)}>
          <BulkImportDialog
            sourceName={bulkImportSource?.config.name ?? 'Data source'}
            readOnly={bulkImportSource?.config.readOnly}
            schemaInfo={schemaCache[bulkImport.sourceId]?.schema ?? selectedMetadata}
            initialSchema={bulkImport.schema}
            initialTable={bulkImport.table}
            onChooseFile={() => api.chooseBulkImportFile()}
            onRun={databaseTools.runBulkImport}
            onClose={() => setBulkImport(null)}
          />
        </LazyDialog>
      )}
      {modal && (
        <LazyDialog onClose={closeConnectionManager}>
          <ConnectionManager
            initialTab={managerInitialTab}
            initialConfig={config}
            initialProfileId={managerId}
            profiles={profiles}
            connecting={connecting}
            error={connectError}
            sshHostKey={sshHostKey}
            onClearError={() => {
              setConnectError('');
              setSshHostKey(null);
            }}
            onChoose={async (id) => {
              const source = profilesRef.current.find((profile) => profile.id === id);
              return source && (await ensureCredentials(source)) ? sourceConfig(source) : null;
            }}
            onClose={closeConnectionManager}
            onConnect={queryExecution.managerConnect}
            onSave={dataSources.saveProfile}
            onImport={dataSources.importProfiles}
            onImportCredentials={importDataGripCredentials}
            onRemove={dataSources.removeProfile}
          />
        </LazyDialog>
      )}
      <WorkspaceNavigationDialogs
        navigation={navigation}
        sources={profiles}
        metadata={selectedMetadata}
        focusEditor={() => editor.current?.focus()}
      />
      {preferencesOpen && (
        <LazyDialog onClose={() => setPreferencesOpen(false)}>
          <PreferencesDialog
            preferences={preferences}
            preferencesError={preferencesError}
            onChange={updatePreferences}
            onReset={resetPreferences}
            completion={completionLearning}
            onClose={() => setPreferencesOpen(false)}
          />
        </LazyDialog>
      )}
      {projectTransfer && (
        <LazyDialog onClose={() => setProjectTransfer(null)}>
          <ProjectTransferDialog
            mode={projectTransfer.mode}
            project={projectTransfer.project}
            projects={projects.workspace?.projects ?? []}
            preferences={preferences}
            onPreferences={updatePreferences}
            onImport={projects.importProject}
            onClose={() => setProjectTransfer(null)}
          />
        </LazyDialog>
      )}
      {completionSettingsOpen && (
        <LazyDialog onClose={() => setCompletionSettingsOpen(false)}>
          <CompletionSettings
            store={completionLearning}
            onClose={() => setCompletionSettingsOpen(false)}
          />
        </LazyDialog>
      )}
      {help && <ShortcutsPopover onClose={() => setHelp(false)} />}
    </>
  );
}
