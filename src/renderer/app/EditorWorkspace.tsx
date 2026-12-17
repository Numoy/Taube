import {
  ArrowLeft,
  ArrowRight,
  Braces,
  ChevronRight,
  LoaderCircle,
  Pin,
  Plus,
  Sparkles,
  WandSparkles,
  X,
} from 'lucide-react';
import {
  DatabaseIcon as ConnectedDatabase,
  FolderIcon as FolderOpen,
  QueryConsoleIcon as FileCode2,
  RunIcon as Play,
} from '../components/DatabaseIcons';
import { ActionMenu } from '../components/Menus';
import { Editor } from '../editor/Editor';
import { definitionDeclarations, definitionSymbol } from '../editor/definitionNavigation';
import SourceSelector from '../connections/SourceSelector';
import { QueryActivity } from './QueryActivity';
import type { AppController } from './appController';

interface EditorWorkspaceProps {
  app: AppController;
}

export function EditorWorkspace({ app }: EditorWorkspaceProps) {
  const {
    workspace,
    projectScope,
    sqlAssistant,
    dataSources,
    queryExecution,
    editorTabs,
    busy,
    command,
  } = app;
  const {
    editor,
    fileBusy,
    closedTabs,
    editorStates,
    active,
    cursor,
    queryTabList,
    runDescription,
    hasRunnableDocument,
    runnable,
    runLabel,
    targetLines,
    currentHint,
    setCursor,
    tabs,
    publishTabs,
  } = workspace.editor;
  const {
    profileId,
    running,
    databaseSession,
    connection,
    validSessionSource,
    tabRunning,
    pendingExecution,
  } = workspace.sessions;
  const { selectedMetadata, selectedSourceId, profiles, contextConnectionConfig } =
    workspace.sources;
  const { gridBusy } = workspace.results;
  const { closingRef, projectDialog } = workspace.projects;
  const { setAiSettingsOpen, aiInlineStatus } = workspace.assistant;
  const { setContextMenu, setSourceMenu, setStatusError, sourceMenu } = workspace.dialogs;
  const { projects, updates, projectBusy, addTab, externalDialog, personalization } = projectScope;
  const { navigationHistory, definitionLoading, navigationOrigin, loadCatalog, editorSelection } =
    projectScope.navigation;
  const { chooseExecution, run, explain } = projectScope.queryActions;
  const { openAssistant, inlineStatusHint, inlineStatusLabel, inlineCompletion } = sqlAssistant;

  return (
    <main className="main-workspace">
      <div className="query-tabs" inert={gridBusy}>
        <div className="editor-navigation">
          <button
            className="icon-button"
            aria-label="Navigate back"
            title="Back (⌘[)"
            disabled={!navigationHistory.back.length}
            onClick={() => projectScope.navigation.navigateHistory('back')}
          >
            <ArrowLeft size={15} />
          </button>
          <button
            className="icon-button"
            aria-label="Navigate forward"
            title="Forward (⌘])"
            disabled={!navigationHistory.forward.length}
            onClick={() => projectScope.navigation.navigateHistory('forward')}
          >
            <ArrowRight size={15} />
          </button>
        </div>
        <div className="query-tab-list" role="tablist" aria-label="SQL files" ref={queryTabList}>
          {tabs.map((tab) => (
            <div
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  editorTabs.closeTab(tab.id);
                }
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                setContextMenu({
                  x: event.clientX,
                  y: event.clientY,
                  kind: 'tab',
                  tabId: tab.id,
                });
              }}
              className={`query-tab ${active?.id === tab.id ? 'active' : ''}${tab.pinned ? ' pinned' : ''}`}
              key={tab.id}
            >
              <button
                className="tab-title"
                role="tab"
                aria-label={`${tab.name}.sql`}
                aria-selected={active?.id === tab.id}
                aria-controls="sql-editor-panel"
                tabIndex={active?.id === tab.id ? 0 : -1}
                title={
                  tab.definition
                    ? `${tab.name} — DDL source (read-only)`
                    : (tab.path ?? `${tab.name}.sql — Query console`)
                }
                onClick={() => editorTabs.selectTab(tab.id)}
                onDoubleClick={editorTabs.maximizeEditor}
                onKeyDown={(event) => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                  event.preventDefault();
                  const index = tabs.findIndex((item) => item.id === tab.id);
                  const next =
                    tabs[
                      event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? tabs.length - 1
                          : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) %
                            tabs.length
                    ];
                  editorTabs.selectTab(next.id, false, true);
                }}
              >
                {tabRunning(tab) ? (
                  <LoaderCircle size={14} className="spin" />
                ) : tab.pinned ? (
                  <Pin size={13} aria-label="Pinned tab" />
                ) : tab.dataSourceId ? (
                  <ConnectedDatabase size={16} />
                ) : (
                  <FileCode2 size={16} />
                )}
                {tab.name}
                <span className="tab-extension">{tab.definition ? ' DDL' : '.sql'}</span>
                {tab.sql !== tab.savedSql && <i className="unsaved-dot" title="Unsaved changes" />}
              </button>
              <button
                className="tab-close"
                aria-label={`Close ${tab.name}`}
                disabled={tabRunning(tab)}
                onClick={(event) =>
                  event.altKey
                    ? editorTabs.closeTabGroup('other', tab.id)
                    : editorTabs.closeTab(tab.id)
                }
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
        <ActionMenu
          label="Editor tab options"
          entries={[
            { id: 'file.newQuery', label: 'New Query Console' },
            { id: 'file.newSession', label: 'New Console with Independent Session' },
            { id: 'file.openSql', label: 'Open SQL File…' },
            {
              id: 'file.saveSql',
              label: 'Save',
              disabled: !active || !!active.definition || fileBusy,
            },
            {
              id: 'file.closeTab',
              label: 'Close Tab',
              disabled: !active || running === active?.id,
            },
            {
              id: 'file.closeOtherTabs',
              label: 'Close Other Tabs',
              disabled: tabs.length < 2,
            },
            { id: 'file.closeAllTabs', label: 'Close All Tabs', disabled: !tabs.length },
            {
              id: 'file.closeUnpinnedTabs',
              label: 'Close All but Pinned',
              disabled: !tabs.some((tab) => !tab.pinned),
            },
            {
              id: 'file.pinTab',
              label: 'Pin Active Tab',
              checked: !!active?.pinned,
              disabled: !active,
            },
            {
              id: 'file.reopenTab',
              label: 'Reopen Closed Tab',
              shortcut: '⌘⇧T',
              disabled: !closedTabs.length,
            },
          ]}
          onAction={(id) => command(id, true)}
        />
        <button
          className="icon-button new-query"
          aria-label="New query"
          title="New query (⌘N)"
          onClick={() => addTab()}
        >
          <Plus size={16} />
          <span>New query</span>
        </button>
      </div>
      {active ? (
        <>
          <div className="editor-toolbar" inert={gridBusy}>
            <div className="run-actions">
              <button
                className="primary-button run-button"
                aria-label={cursor.selected ? 'Run selection' : 'Run query'}
                title={runDescription}
                aria-description={runDescription}
                disabled={projectScope.queryBusy || !hasRunnableDocument || !runnable}
                onClick={() => void run()}
              >
                <Play size={13} fill="currentColor" />
                {runLabel}
                {targetLines && <small className="run-lines">{targetLines}</small>}
              </button>
              <button
                className="icon-button"
                aria-label="Choose statements to execute"
                disabled={projectScope.queryBusy || !hasRunnableDocument}
                onClick={chooseExecution}
              >
                <ChevronRight size={12} className="rotate" />
              </button>
            </div>
            <div className="editor-context">
              <SourceSelector
                effectiveReadOnly={contextConnectionConfig?.readOnly}
                profiles={profiles}
                sourceId={selectedSourceId}
                schemaName={active.schemaName ?? null}
                schemas={selectedMetadata?.schemas ?? []}
                connected={!!connection && validSessionSource && profileId === selectedSourceId}
                disabled={busy || !!active.definition || externalDialog || !!projectDialog}
                open={sourceMenu}
                onOpen={(open) => {
                  setSourceMenu(open);
                  if (!open) pendingExecution.current = null;
                }}
                onSelect={queryExecution.selectSource}
                onSchema={(name) => queryExecution.selectSource(selectedSourceId, name)}
                onManage={() => {
                  setSourceMenu(false);
                  void dataSources.manage();
                }}
              />
            </div>
            <div className="editor-utilities">
              <button
                className="subtle-button"
                aria-label="Run all statements"
                title="Run all statements (⌘⇧Return)"
                disabled={projectScope.queryBusy || !hasRunnableDocument}
                onClick={() => void run('all')}
              >
                Run all
              </button>
              <button
                className="subtle-button"
                aria-label="Explain current statement"
                title="Explain without executing (EXPLAIN, no ANALYZE)"
                disabled={projectScope.queryBusy || !hasRunnableDocument || currentHint === null}
                onClick={() => void explain()}
              >
                Explain
              </button>
              <button
                className="ai-inline-status"
                data-state={aiInlineStatus.state}
                aria-label="AI completion status"
                title={aiInlineStatus.message || inlineStatusHint}
                onClick={() => setAiSettingsOpen(true)}
              >
                {aiInlineStatus.state === 'thinking' ? (
                  <LoaderCircle size={12} className="spin" />
                ) : (
                  <Sparkles size={12} />
                )}
                <span>{inlineStatusLabel}</span>
              </button>
              <button
                className="subtle-button"
                aria-label="Build query with local AI"
                title="Build query with local AI"
                disabled={projectBusy || updates.open}
                onClick={() => void openAssistant()}
              >
                <WandSparkles size={14} />
                <span className="assistant-button-label">Build query</span>
              </button>
              <button
                className="icon-button"
                title="Autocomplete (Control-Space)"
                aria-label="Autocomplete"
                onClick={() => editor.current?.complete()}
              >
                <Braces size={16} />
              </button>
            </div>
          </div>
          {(running || databaseSession.preparing) && (
            <QueryActivity
              key={databaseSession.id}
              session={databaseSession}
              tabs={tabs}
              activeId={active.id}
              onShow={(id) => editorTabs.selectTab(id)}
              onCancel={(id) => void queryExecution.cancel(id)}
              onNew={
                workspace.results.gridOperation.current
                  ? undefined
                  : () => command('file.newSession')
              }
            />
          )}
          {active.definition && (
            <div className="definition-source-banner" inert={gridBusy} role="status">
              <strong>DDL source · Read-only</strong>
              <span>
                {active.definition.origin === 'server'
                  ? 'Server-provided definition'
                  : 'Generated from PostgreSQL catalogs'}
              </span>
              <button
                className="subtle-button"
                disabled={definitionLoading}
                onClick={() => {
                  const owner = navigationOrigin();
                  if (owner)
                    void loadCatalog({
                      kind: 'definition',
                      symbol: definitionSymbol(active.definition!.target, selectedMetadata),
                      owner,
                    });
                }}
              >
                Reload definition
              </button>
              {active.definition.warnings.length > 0 && (
                <details>
                  <summary>Definition details</summary>
                  {active.definition.warnings.map((warning, index) => (
                    <p key={index}>{warning}</p>
                  ))}
                </details>
              )}
            </div>
          )}
          {definitionLoading && (
            <div className="definition-loading" role="status">
              <LoaderCircle size={13} className="spin" />
              Loading database definition…
            </div>
          )}
          <section
            className="editor-panel"
            id="sql-editor-panel"
            role="tabpanel"
            aria-label={`${active.name}.sql`}
            onContextMenu={(event) => {
              event.preventDefault();
              setContextMenu({ x: event.clientX, y: event.clientY, kind: 'editor' });
            }}
            style={{ flex: '1' }}
          >
            <Editor
              key={active.id}
              ref={editor}
              initialValue={active.sql}
              initialView={active.editorView}
              onViewChange={(view) => {
                if (!closingRef.current && !projects.lockedRef.current)
                  publishTabs((items) =>
                    items.map((tab) =>
                      tab.id === active.id &&
                      JSON.stringify(tab.editorView) !== JSON.stringify(view)
                        ? { ...tab, editorView: view }
                        : tab,
                    ),
                  );
              }}
              sessionId={active.id}
              states={editorStates.current}
              schema={selectedMetadata}
              personalization={personalization}
              inlineCompletion={inlineCompletion}
              readOnly={!!active.definition}
              selectionRequest={editorSelection?.tabId === active.id ? editorSelection : undefined}
              declarations={
                active.definition
                  ? definitionDeclarations(active.definition, selectedMetadata)
                  : undefined
              }
              onChange={(value) => {
                if (!active.definition && !projects.lockedRef.current)
                  publishTabs((previous) =>
                    previous.map((tab) => (tab.id === active.id ? { ...tab, sql: value } : tab)),
                  );
              }}
              onError={(message) => setStatusError(message)}
              onRun={() => void run()}
              onRunAll={() => void run('all')}
              onCursor={(line, column, selected) => setCursor({ line, column, selected })}
            />
          </section>
          {!selectedMetadata && (
            <div className="editor-help">
              <kbd>⌃ Space</kbd>
              <span>
                SQL completion is ready. Connect a data source to include tables and columns.
              </span>
            </div>
          )}
        </>
      ) : (
        <section className="empty-editor-workspace" aria-label="No open query files">
          <h2>No query files open</h2>
          <p>Open a SQL file or create a query to continue.</p>
          <div>
            <button className="subtle-button" onClick={() => void editorTabs.openSqlFile()}>
              <FolderOpen size={16} />
              Open SQL File…
            </button>
            <button className="subtle-button" onClick={() => addTab()}>
              <Plus size={16} />
              New Query
            </button>
          </div>
          <p>
            <kbd>⌘N</kbd> New query <kbd>⌘O</kbd> Open SQL file
          </p>
        </section>
      )}
    </main>
  );
}
