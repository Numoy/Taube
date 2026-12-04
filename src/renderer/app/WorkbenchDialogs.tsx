import { X } from 'lucide-react';
import birdsqlMark from '../assets/birdsql-mark.svg';
import { version as appVersion } from '../../../package.json';
import { buildInfo } from '../buildInfo';
import { connectionErrorText } from '../connections/connection';
import { ContextMenu, type MenuEntry } from '../components/Menus';
import { editorContextEntries, editorTabContextEntries } from '../editor/EditorContextEntries';
import { resultTabContextEntries, type ResultTabAction } from '../grid/ResultTabs';
import { FindActionDialog } from '../components/FindActionDialog';
import { QueryExecutionDialogs } from './useQueryActions';
import { SchemaDesigner } from '../tools/SchemaDesigner';
import { SchemaCompare } from '../tools/SchemaCompare';
import { AiSettings } from '../assistant/AiSettings';
import { QueryAssistant } from '../assistant/QueryAssistant';
import { UpdateDialog } from '../components/UpdateDialog';
import { GettingStarted } from '../components/GettingStartedDialog';
import { SupportDiagnostics } from '../components/SupportDiagnostics';
import { ConsoleRename } from '../editor/ConsoleRename';
import SourceCredentials from '../connections/SourceCredentials';
import { PgToolsDialog } from '../tools/PgToolsDialog';
import { DdlExportDialog } from '../tools/DdlExportDialog';
import { ConnectionManager } from '../connections/ConnectionManager';
import { WorkspaceNavigationDialogs } from './WorkspaceNavigationDialogs';
import { PreferencesDialog } from '../components/PreferencesDialog';
import { ProjectTransferDialog } from '../projects/ProjectTransferDialog';
import { CompletionSettings } from '../editor/CompletionSettings';
import { RecoveryDialog } from '../grid/RecoveryDialog';
import { formatDatabaseError } from './workbenchActions';
import type { AppController } from './appController';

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
  const { pgTool, ddlExport, schemaTools, setSchemaTools, setPgTool, setDdlExport } =
    workspace.tools;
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
    gotoDialog,
    actionDialog,
    unsavedDialog,
    aboutDialog,
    setGotoPosition,
    gotoPosition,
  } = workspace.dialogs;
  const { projects, updates, addTab, queryActions, navigation } = projectScope;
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

  return (
    <>
      {recoveryTabId && (
        <RecoveryDialog
          edits={tabs.find((tab) => tab.id === recoveryTabId)?.recoveredEdits ?? []}
          onClose={() => setRecoveryTabId(null)}
          onCopy={(text) => {
            void app.copyText(text);
          }}
          onDiscard={() => {
            publishTabs((items) =>
              items.map((tab) => (tab.id === recoveryTabId ? { ...tab, recoveredEdits: [] } : tab)),
            );
            setRecoveryTabId(null);
          }}
        />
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
                    busy,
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
                    tabs.find((tab) => tab.id === contextMenu.tabId && tabRunning(tab))?.id ?? null,
                  targetPath: tabs.find((tab) => tab.id === contextMenu.tabId)?.path ?? null,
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
            else if (id === 'tab.copyPath')
              void app.copyText(tabs.find((tab) => tab.id === contextMenu.tabId)?.path ?? '');
            else if (id === 'tab.rename') {
              const tab = tabs.find((item) => item.id === contextMenu.tabId);
              if (tab) setRenameDialog({ kind: 'tab', id: tab.id, name: tab.name });
            } else if (id === 'tab.independent') {
              const tab = tabs.find((item) => item.id === contextMenu.tabId);
              if (tab && !tab.definition)
                addTab(tab.sql, tab.dataSourceId ?? null, tab.schemaName ?? null, true);
            } else if (id === 'tab.duplicate') {
              const tab = tabs.find((item) => item.id === contextMenu.tabId);
              if (tab && !tab.definition)
                addTab(tab.sql, tab.dataSourceId ?? null, tab.schemaName ?? null);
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
            tabs
              .find((tab) => tab.id === resultMenu.tabId)
              ?.result?.statements.filter(
                (_, index) =>
                  !tabs.find((tab) => tab.id === resultMenu.tabId)?.hiddenResults?.includes(index),
              ).length ?? 0,
            busy,
            !!tabs
              .find((tab) => tab.id === resultMenu.tabId)
              ?.pinnedResults?.includes(resultMenu.index),
            tabs
              .find((tab) => tab.id === resultMenu.tabId)
              ?.result?.statements.filter(
                (_, index) =>
                  !tabs
                    .find((tab) => tab.id === resultMenu.tabId)
                    ?.hiddenResults?.includes(index) &&
                  !tabs.find((tab) => tab.id === resultMenu.tabId)?.pinnedResults?.includes(index),
              ).length ?? 0,
          )}
          onClose={() => setResultMenu(null)}
          onAction={(id) =>
            editorTabs.resultTabAction(id as ResultTabAction, resultMenu.tabId, resultMenu.index)
          }
        />
      )}
      {gotoPosition !== null && (
        <div className="modal-backdrop">
          <form
            ref={gotoDialog}
            tabIndex={-1}
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Go to Line:Column"
            onSubmit={(event) => {
              event.preventDefault();
              const match = /^(\d+)(?::(\d+))?$/.exec(gotoPosition.trim());
              if (!match) return;
              const line = Number(match[1]),
                column = Number(match[2] ?? '1');
              if (
                !Number.isSafeInteger(line) ||
                !Number.isSafeInteger(column) ||
                line < 1 ||
                column < 1
              )
                return;
              setGotoPosition(null);
              editor.current?.gotoPosition(line, column);
              requestAnimationFrame(() => editor.current?.focus());
            }}
          >
            <h2>Go to Line:Column</h2>
            <label className="form-field">
              Line:Column
              <input
                aria-label="Line:Column"
                value={gotoPosition}
                pattern="[0-9]+(:[0-9]+)?"
                required
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setGotoPosition(event.target.value)}
              />
            </label>
            <div className="dialog-actions">
              <button
                type="button"
                className="subtle-button"
                onClick={() => {
                  setGotoPosition(null);
                  requestAnimationFrame(() => editor.current?.focus());
                }}
              >
                Cancel
              </button>
              <button type="submit" className="primary-button">
                Go
              </button>
            </div>
          </form>
        </div>
      )}
      {findAction && (
        <FindActionDialog
          groups={menuGroups}
          dialog={actionDialog}
          onRun={runFoundAction}
          onClose={() => setFindAction(false)}
          onEscape={() => {
            setFindAction(false);
            editor.current?.focus();
          }}
        />
      )}
      {unsavedTab && (
        <div className="modal-backdrop">
          <section
            ref={unsavedDialog}
            tabIndex={-1}
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Unsaved SQL changes"
          >
            <h2>Save changes to {tabAwaitingClose?.name}.sql?</h2>
            <p>Your SQL has unsaved changes.</p>
            {closeSaveError && (
              <div className="connection-error" role="alert">
                {closeSaveError}
              </div>
            )}
            <div className="dialog-actions">
              <button
                className="subtle-button"
                disabled={fileBusy}
                onClick={() => {
                  setUnsavedTab(null);
                  setPendingClose([]);
                }}
              >
                Cancel
              </button>
              <button
                className="subtle-button"
                disabled={fileBusy}
                onClick={() => editorTabs.closeTabs(pendingClose, unsavedTab)}
              >
                Discard
              </button>
              {closeSaveError && tabAwaitingClose?.path && (
                <button
                  className="subtle-button"
                  disabled={fileBusy}
                  onClick={() => void editorTabs.saveClosingTab(true)}
                >
                  Save As…
                </button>
              )}
              <button
                className="primary-button"
                disabled={fileBusy}
                onClick={() => void editorTabs.saveClosingTab()}
              >
                Save
              </button>
            </div>
          </section>
        </div>
      )}
      <QueryExecutionDialogs actions={queryActions} />
      {schemaTools?.kind === 'design' && (
        <SchemaDesigner
          sourceName={
            schemaTools.sources.find((source) => source.id === schemaTools.sourceId)?.config.name ??
            'Data source'
          }
          schema={schemaTools.schema}
          table={schemaTools.table}
          readOnly={
            schemaTools.sources.find((source) => source.id === schemaTools.sourceId)?.config
              .readOnly
          }
          onLoad={(schema) => databaseTools.loadToolSchema(schemaTools.sourceId, schema)}
          onOpenSql={(sql) =>
            databaseTools.openSchemaSql(sql, schemaTools.sourceId, schemaTools.schema)
          }
          onClose={() => setSchemaTools(null)}
        />
      )}
      {schemaTools?.kind === 'compare' && (
        <SchemaCompare
          sources={schemaTools.sources.map((source) => ({
            id: source.id,
            name: source.config.name,
            readOnly: source.config.readOnly,
            schemas: schemaCache[source.id]?.schema.schemas,
          }))}
          initialSourceId={schemaTools.sourceId}
          onLoad={databaseTools.loadToolSchema}
          onOpenSql={databaseTools.openSchemaSql}
          onClose={() => setSchemaTools(null)}
        />
      )}
      {aiSettingsOpen && (
        <AiSettings
          ai={ai}
          onClose={() => {
            setAiSettingsOpen(false);
            void ai.refresh();
          }}
        />
      )}
      {assistantContext && (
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
      )}
      {updates.open && <UpdateDialog updates={updates} />}
      {gettingStartedOpen && (
        <GettingStarted
          onClose={() => setGettingStartedOpen(false)}
          onConnect={() => dataSources.openGettingStartedSource('general')}
          onImport={() => dataSources.openGettingStartedSource('import')}
          onAiSettings={() => {
            setGettingStartedOpen(false);
            setAiSettingsOpen(true);
          }}
        />
      )}
      {diagnosticsOpen && <SupportDiagnostics onClose={() => setDiagnosticsOpen(false)} />}
      {about && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setAbout(false);
          }}
        >
          <section
            ref={aboutDialog}
            tabIndex={-1}
            className="confirm-dialog getting-started"
            role="dialog"
            aria-modal="true"
            aria-label="About BirdSQL"
          >
            <button
              className="icon-button about-close"
              aria-label="Close about"
              onClick={() => setAbout(false)}
            >
              <X size={16} />
            </button>
            <div className="about-brand">
              <img src={birdsqlMark} alt="" />
              <h2>BirdSQL</h2>
            </div>
            <p>
              A PostgreSQL desktop workspace with Rust, SSH tunnels, and schema-aware SQL
              completion.
            </p>
            <p>
              Use the project selector to keep separate connection lists, SQL drafts, and history.
              Open Data Sources to connect or import DataGrip settings. Use SSH for a bastion
              server. Double-click tables to open data.
            </p>
            <p>
              ⌘ Return executes the statement at the cursor; ⌘ ⇧ Return executes all SQL. ⌃ Space
              completes identifiers. Use File → Open / Save for SQL files.
            </p>
            <small>
              Version {appVersion} · Build {buildInfo.revision.slice(0, 7)}
              {buildInfo.dirty ? ' (modified)' : ''} · Independent console sessions · Table editing
              with manual transactions
            </small>
          </section>
        </div>
      )}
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
        <PgToolsDialog
          sshEnabled={
            !!profiles.find((source) => source.id === pgTool.sourceId)?.config.ssh?.enabled
          }
          mode={pgTool.mode}
          sourceName={
            profiles.find((source) => source.id === pgTool.sourceId)?.config.name ?? 'Data source'
          }
          target={(() => {
            const targetConfig = profiles.find((source) => source.id === pgTool.sourceId)?.config;
            return targetConfig
              ? `${targetConfig.database} @ ${targetConfig.host}:${targetConfig.port}`
              : '';
          })()}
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
      )}
      {ddlExport && (
        <DdlExportDialog
          sourceName={
            profiles.find((source) => source.id === ddlExport.sourceId)?.config.name ??
            'Data source'
          }
          database={
            profiles.find((source) => source.id === ddlExport.sourceId)?.config.database ?? ''
          }
          initialScope={ddlExport.scope}
          onExport={databaseTools.exportDdl}
          onBackground={() => {
            setDdlExport(null);
            resultActions.showActivity();
          }}
          onClose={() => setDdlExport(null)}
        />
      )}
      {modal && (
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
          onClose={() => {
            pendingExecution.current = null;
            pendingSourceRequest.current = null;
            setModal(false);
          }}
          onConnect={queryExecution.managerConnect}
          onSave={dataSources.saveProfile}
          onImport={dataSources.importProfiles}
          onImportCredentials={importDataGripCredentials}
          onRemove={dataSources.removeProfile}
        />
      )}
      <WorkspaceNavigationDialogs
        navigation={navigation}
        sources={profiles}
        metadata={selectedMetadata}
        focusEditor={() => editor.current?.focus()}
      />
      {preferencesOpen && (
        <PreferencesDialog
          preferences={preferences}
          preferencesError={preferencesError}
          onChange={updatePreferences}
          onReset={resetPreferences}
          completion={completionLearning}
          onClose={() => setPreferencesOpen(false)}
        />
      )}
      {projectTransfer && (
        <ProjectTransferDialog
          mode={projectTransfer.mode}
          project={projectTransfer.project}
          projects={projects.workspace?.projects ?? []}
          preferences={preferences}
          onPreferences={updatePreferences}
          onImport={projects.importProject}
          onClose={() => setProjectTransfer(null)}
        />
      )}
      {completionSettingsOpen && (
        <CompletionSettings
          store={completionLearning}
          onClose={() => setCompletionSettingsOpen(false)}
        />
      )}
      {help && (
        <div className="shortcut-popover">
          <div>
            <strong>At your fingertips</strong>
            <button
              className="icon-button"
              aria-label="Close shortcuts"
              onClick={() => setHelp(false)}
            >
              <X size={14} />
            </button>
          </div>
          <p>
            Run statement or selection<kbd>⌘ Return</kbd>
          </p>
          <p>
            Run all statements<kbd>⌘ ⇧ Return</kbd>
          </p>
          <p>
            Show autocomplete<kbd>⌃ Space</kbd>
          </p>
          <p>
            New query tab<kbd>⌘ N</kbd>
          </p>
          <p>
            Find in editor<kbd>⌘ F</kbd>
          </p>
          <p>
            Indent selection<kbd>Tab</kbd>
          </p>
        </div>
      )}
    </>
  );
}
