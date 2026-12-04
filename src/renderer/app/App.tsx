import { useEffect } from 'react';
import { ChevronDown, LoaderCircle } from 'lucide-react';
import { api } from '../api';
import { ActionMenu } from '../components/Menus';
import { useWorkspaceShortcuts } from './useWorkspaceShortcuts';
import { workspaceMenus } from './workspaceMenus';
import { useWorkbenchState } from './useWorkbenchState';
import { useWorkbenchProject } from './useWorkbenchProject';
import { useWorkbenchAssistant } from './useWorkbenchAssistant';
import { useDataSourceActions } from './useDataSourceActions';
import { createResultActions } from './createResultActions';
import { useConsoleExecution } from './useConsoleExecution';
import { createEditorTabActions } from './createEditorTabActions';
import { createDatabaseTools } from './createDatabaseTools';
import type { AppController } from './appController';
import { dispatchAppCommand } from './dispatchAppCommand';
import { TitleBar } from './TitleBar';
import { SidebarPane } from './SidebarPane';
import { EditorWorkspace } from './EditorWorkspace';
import { RightToolPane } from './RightToolPane';
import { ServicesDock } from './ServicesDock';
import { StatusBar } from './StatusBar';
import { WorkbenchDialogs } from './WorkbenchDialogs';
import '../grid/recovery.css';
import '../grid/transactions.css';
import '../explorer/services.css';
import '../editor/definition-source.css';

export function App() {
  const workspace = useWorkbenchState();
  const {
    currentId,
    editor,
    unsavedTab,
    fileBusy,
    setUnsavedTab,
    setPendingClose,
    closedTabs,
    editorStates,
    active,
    tabsRef,
    tabs,
  } = workspace.editor;
  const { profileId, running, refreshing, connection, databaseSession, connecting, transaction } =
    workspace.sessions;
  const {
    modal,
    sourceCredentials,
    selectedSourceId,
    loadingCredentials,
    selectedConnectionConfig,
    profiles,
  } = workspace.sources;
  const { gridSessions, gridBusy, pageBusy } = workspace.results;
  const { projectGeneration, closingRef, closing, projectDialog } = workspace.projects;
  const { activity } = workspace.jobs;
  const { serverMonitor } = workspace.tools;
  const {
    navigationInteraction,
    workbench,
    lastContentFocus,
    layout,
    sidebar,
    resultsVisible,
    focusPaneControl,
    showSidebar,
    rightPanel,
    nativeMac,
  } = workspace.layout;
  const { theme, editorFontSize } = workspace.preferences;
  const {
    setHelp,
    setAbout,
    setFindAction,
    setContextMenu,
    setSourceMenu,
    setResultMenu,
    setStatusError,
    renameDialog,
    menuHandler,
    gotoPosition,
  } = workspace.dialogs;

  const projectScope = useWorkbenchProject(workspace, {
    reviewSourceSettings: (source, request) => dataSources.reviewSourceSettings(source, request),
    navigationFailure: (error, source, kind, table) =>
      dataSources.navigationFailure(error, source, kind, table),
    showActivity: () => resultActions.showActivity(),
    runExecution: (request) => queryExecution.runExecution(request),
    openPlanTab: (sql, sourceId, schemaName, analyze) =>
      queryExecution.openPlanTab(sql, sourceId, schemaName, analyze),
    selectTab: (id, preserveSelection, focusTab) =>
      editorTabs.selectTab(id, preserveSelection, focusTab),
  });
  const {
    projects,
    projectBusy,
    currentProject,
    externalDialog,
    ddlExportActionBusy,
    hasGridDrafts,
    transactionPending,
  } = projectScope;
  const { setSymbolPopup, setUsagesPopup, invalidateCatalog, navigationHistory } =
    projectScope.navigation;
  const sqlAssistant = useWorkbenchAssistant(workspace, projectScope, {
    refreshSchema: (id, complete) => dataSources.refreshSchema(id, complete),
    reviewSourceSettings: (source, request) => dataSources.reviewSourceSettings(source, request),
    connect: (nextConfig, id, preserveRows) => dataSources.connect(nextConfig, id, preserveRows),
    navigationFailure: (error, source, kind, table) =>
      dataSources.navigationFailure(error, source, kind, table),
  });
  const dataSources = useDataSourceActions(workspace, projectScope, {
    gridResultIds: (items, executingId, owner) =>
      resultActions.gridResultIds(items, executingId, owner),
    syncTransaction: () => resultActions.syncTransaction(),
  });
  const resultActions = createResultActions(workspace, projectScope, dataSources, {
    runExecution: (request) => queryExecution.runExecution(request),
  });
  const queryExecution = useConsoleExecution(
    workspace,
    projectScope,
    sqlAssistant,
    dataSources,
    resultActions,
  );
  const editorTabs = createEditorTabActions(workspace, projectScope, resultActions);
  const databaseTools = createDatabaseTools(
    workspace,
    projectScope,
    dataSources,
    resultActions,
    editorTabs,
  );

  function dismissShortcutPopups(popup: boolean) {
    if (document.querySelector('.sql-symbol-popup, .find-usages-popup, .definition-loading')) {
      setSymbolPopup(null);
      setUsagesPopup(null);
      invalidateCatalog();
      const interaction = navigationInteraction.current;
      const tabId = currentId.current;
      requestAnimationFrame(() => {
        if (interaction === navigationInteraction.current && tabId === currentId.current)
          editor.current?.focus();
      });
    }
    setHelp(false);
    setAbout(false);
    setFindAction(false);
    workspace.dialogs.setGotoPosition(null);
    setContextMenu(null);
    setSourceMenu(false);
    setResultMenu(null);
    workspace.results.setRecoveryTabId(null);
    if (gotoPosition !== null) requestAnimationFrame(() => editor.current?.focus());
    if (unsavedTab && !fileBusy) {
      setUnsavedTab(null);
      setPendingClose([]);
    }
    if (!popup && !modal && !projectDialog) editor.current?.focus();
  }

  useWorkspaceShortcuts(workbench, {
    command,
    onEscape: dismissShortcutPopups,
    onError: setStatusError,
    blocked: () =>
      !!(
        modal ||
        sourceCredentials ||
        renameDialog ||
        projectDialog ||
        unsavedTab ||
        closingRef.current ||
        projects.lockedRef.current ||
        !projects.ready
      ),
  });
  useEffect(() => {
    const retained = new Set(
      tabs.flatMap(
        (tab) =>
          tab.result?.statements.flatMap((statement, index) =>
            tab.hiddenResults?.includes(index)
              ? []
              : [
                  `${tab.id}:${tab.resultIds?.[index] ?? statement.page?.token ?? statement.edit?.token ?? index}`,
                ],
          ) ?? [],
      ),
    );
    for (const id of gridSessions.current.keys())
      if (!retained.has(id)) gridSessions.current.delete(id);
  }, [tabs, gridSessions]);
  useEffect(() => {
    const retained = new Set([...tabs, ...closedTabs].map((tab) => tab.id));
    for (const id of editorStates.current.keys())
      if (!retained.has(id)) editorStates.current.delete(id);
  }, [tabs, closedTabs, editorStates]);

  async function copyText(text: string) {
    const response = await api.copyText(text);
    if (!response.ok) setStatusError(response.error.message);
    return response.ok;
  }
  async function readText() {
    const response = await api.readText();
    if (!response.ok) {
      setStatusError(response.error.message);
      throw new Error(response.error.message);
    }
    return response.value;
  }
  function nextQuery(direction: number) {
    if (tabs.length)
      editorTabs.selectTab(
        tabs[
          (tabs.findIndex((tab) => tab.id === active?.id) + direction + tabs.length) % tabs.length
        ].id,
      );
  }

  const busy =
    databaseSession.exporting ||
    loadingCredentials > 0 ||
    connecting ||
    gridBusy ||
    pageBusy ||
    !!running ||
    refreshing ||
    projects.switching ||
    closing ||
    !projects.ready;
  const paneNavigationDisabled =
    !projects.ready ||
    projects.switching ||
    closing ||
    gridBusy ||
    externalDialog ||
    !!projectDialog;

  const app: AppController = {
    workspace,
    projectScope,
    sqlAssistant,
    dataSources,
    resultActions,
    queryExecution,
    editorTabs,
    databaseTools,
    busy,
    paneNavigationDisabled,
    copyText,
    readText,
    nextQuery,
    command,
  };
  function command(id: string, fromMenu = false) {
    dispatchAppCommand(id, fromMenu, app);
  }

  const navigatorMenu = (
    <div className="navigator-heading-menu">
      <ActionMenu
        label="Choose explorer view"
        disabled={paneNavigationDisabled}
        icon={
          <>
            <span>{sidebar === 'database' ? 'Database Explorer' : 'Query History'}</span>
            <ChevronDown size={12} />
          </>
        }
        entries={[
          {
            id: 'view.database',
            label: 'Database Explorer',
            checked: sidebar === 'database',
            shortcut: '⌘1',
          },
          {
            id: 'view.history',
            label: 'Query History',
            checked: sidebar === 'history',
            shortcut: '⌘2',
          },
          { id: 'sources-separator', label: '', separator: true },
          { id: 'tools.dataSources', label: 'Data Sources…', disabled: busy },
        ]}
        onAction={(id) => {
          if (id === 'tools.dataSources')
            workbench.current
              ?.querySelector<HTMLButtonElement>('.navigator-heading-menu .action-menu > button')
              ?.focus({ preventScroll: true });
          command(id, true);
          if (id !== 'tools.dataSources')
            focusPaneControl('.navigator-heading-menu .action-menu > button');
        }}
      />
    </div>
  );
  const menuGroups = workspaceMenus({
    active,
    tabs,
    projectList: projects.workspace?.projects ?? [],
    currentProjectId: currentProject?.id,
    projectBusy,
    busy,
    ddlExportBusy: ddlExportActionBusy,
    activityBusy: activity.hasActive(),
    selectedSourceId,
    profileId,
    hasGridDrafts,
    transactionPending,
    readOnly: !!selectedConnectionConfig?.readOnly,
    sourceCount: profiles.length,
    connection: !!connection,
    running,
    gridBusy,
    pageBusy,
    transaction,
    fileBusy,
    sidebarVisible: showSidebar,
    sidebar,
    rightPanel,
    resultsVisible,
    maximized: layout.maximized,
    theme,
    canGoBack: !!navigationHistory.back.length,
    canGoForward: !!navigationHistory.forward.length,
    hasClosedTabs: !!closedTabs.length,
  });
  const dispatchMenu = (id: string) => {
    if (id.startsWith('project:') && !projectBusy) void projects.select(id.slice(8));
    else if (id.startsWith('tab:')) editorTabs.selectTab(id.slice(4));
    else command(id, true);
  };
  menuHandler.current = dispatchMenu;
  const runFoundAction = (id: string) => {
    const remembered = lastContentFocus.current;
    const owner = active;
    const generation = projectGeneration.current;
    setFindAction(false);
    requestAnimationFrame(() => {
      const latest = tabsRef.current.find((tab) => tab.id === currentId.current);
      if (
        generation !== projectGeneration.current ||
        latest?.id !== owner?.id ||
        latest?.sql !== owner?.sql ||
        latest?.dataSourceId !== owner?.dataSourceId ||
        latest?.schemaName !== owner?.schemaName
      )
        return;
      const target = remembered?.element.isConnected
        ? remembered.element
        : remembered?.fallback?.isConnected
          ? remembered.fallback
          : null;
      if (target?.closest('.cm-editor')) editor.current?.focus();
      else target?.focus();
      menuHandler.current(id);
    });
  };

  return (
    <div
      ref={workbench}
      className={`workbench ${nativeMac ? 'native-macos' : ''}`}
      style={
        {
          '--sql-font-size': `${editorFontSize}px`,
          '--ai-panel-width': `${layout.sizes.ai}px`,
        } as React.CSSProperties
      }
    >
      <TitleBar app={app} menuGroups={menuGroups} dispatchMenu={dispatchMenu} />
      <div
        className="workspace-body"
        inert={
          !projects.ready || projects.switching || closing || externalDialog || !!projectDialog
        }
      >
        {(!projects.ready || projects.switching || closing) && (
          <div className="project-transition">
            <LoaderCircle size={18} className={projects.error ? '' : 'spin'} />
            {projects.error ||
              (closing
                ? 'Saving project…'
                : projects.switching
                  ? 'Switching project…'
                  : 'Opening project…')}
          </div>
        )}
        <div className="workspace-panels">
          <div
            className="workspace-top"
            style={{ flex: resultsVisible ? `0 0 ${layout.sizes.editor}%` : '1' }}
          >
            {showSidebar && <SidebarPane app={app} navigatorMenu={navigatorMenu} />}
            <EditorWorkspace app={app} />
            <RightToolPane app={app} />
          </div>
          {(resultsVisible || serverMonitor) && <ServicesDock app={app} />}
        </div>
      </div>
      <StatusBar app={app} />
      <WorkbenchDialogs app={app} menuGroups={menuGroups} runFoundAction={runFoundAction} />
    </div>
  );
}
