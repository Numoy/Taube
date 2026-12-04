import { claimGettingStarted } from '../components/gettingStarted';
import { useQueryActions } from './useQueryActions';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ProjectWorkspace } from '../../shared/types';
import { completionFingerprint } from '../editor/completionLearning';
import { useUpdates } from '../components/useUpdates';
import { staleCatalog } from '../explorer/catalogCache';
import { api, databaseSessionStatuses } from '../api';
import { consoleSessionKey } from './consoleSessions';
import { newTab } from './workspaceTab';
import { useWorkspaceNavigation } from './useWorkspaceNavigation';
import { serverIdentity } from '../connections/connectionIdentity';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import { useWorkspace } from '../projects/useWorkspace';
import { coldPinnedResults } from '../grid/pinnedResults';
import type { WorkbenchState } from './useWorkbenchState';
import {
  defaultConnection,
  idleTransaction,
  type WorkbenchActionHandlers,
} from './workbenchActions';

export function useWorkbenchProject(
  workspace: WorkbenchState,
  handlers: Pick<
    WorkbenchActionHandlers,
    | 'reviewSourceSettings'
    | 'navigationFailure'
    | 'showActivity'
    | 'runExecution'
    | 'openPlanTab'
    | 'selectTab'
  >,
) {
  const {
    setTabs,
    editorStates,
    publishClosedTabs,
    setPendingClose,
    tabsRef,
    setActiveId,
    setHistory,
    nextTabNumber,
    setUnsavedTab,
    active,
    currentId,
    editor,
    fileBusy,
    setFileBusy,
    publishTabs,
    unsavedTab,
  } = workspace.editor;
  const {
    databaseSessions,
    setSessionExecution,
    pendingExecution,
    executionOperation,
    sessionTarget,
    gridDrafts,
    gridReleases,
    transactionRef,
    setTransaction,
    setConnection,
    setMetadata,
    setTunnel,
    setProfileId,
    connection,
    running,
    refreshing,
    transaction,
    connecting,
    anySessionBusy,
    anySessionHasWork,
  } = workspace.sessions;
  const {
    setSchemaCache,
    catalogRequests,
    catalogVersions,
    setCatalogLoading,
    setCatalogErrors,
    pendingSourceRequest,
    setSourceCredentials,
    sourceLoads,
    setLoadingSources,
    setSourceErrors,
    profilesRef,
    setProfiles,
    setManagerId,
    setConfig,
    setConnectError,
    setSshHostKey,
    resetCredentials,
    managerRequest,
    sourceMetadata,
    selectedSourceId,
    displayProfileId,
    ensureCredentials,
    sourceConfig,
    modal,
    sourceCredentials,
    profiles,
    sourceSaving,
    loadingCredentials,
    loadingSources,
    selectedMetadata,
  } = workspace.sources;
  const {
    setPlanBaseline,
    setShowMonitor,
    setRecoveryTabId,
    setGridRevision,
    gridSessions,
    resultSelections,
    setServiceOutput,
    setStatementIndex,
    recoveryTabId,
    gridBusy,
    pageBusy,
    gridOperation,
  } = workspace.results;
  const {
    setProjectTransfer,
    projectGeneration,
    projectSnapshot,
    projectTransfer,
    projectDialog,
    closingRef,
    closing,
    setClosing,
  } = workspace.projects;
  const {
    setAssistantContext,
    aiSessionCleanup,
    completionSettingsOpen,
    aiSettingsOpen,
    assistantContext,
    completionLearning,
    aiChatBusy,
  } = workspace.assistant;
  const { activity } = workspace.jobs;
  const { setSchemaTools, setServerMonitor, schemaTools, pgTool, ddlExport } = workspace.tools;
  const { layout, navigationInteraction, revealSidebar, rightPanel } = workspace.layout;
  const { setPreferencesOpen, preferences, preferencesOpen } = workspace.preferences;
  const {
    setGotoPosition,
    gotoPosition,
    setRenameDialog,
    setResultMenu,
    setFindAction,
    setStatusError,
    setContextMenu,
    setSourceMenu,
    about,
    help,
    gettingStartedOpen,
    diagnosticsOpen,
    renameDialog,
    findAction,
    gettingStartedChecked,
    gettingStartedEligibleAtStartup,
    setGettingStartedOpen,
  } = workspace.dialogs;
  const {
    reviewSourceSettings,
    navigationFailure,
    showActivity,
    runExecution,
    openPlanTab,
    selectTab,
  } = handlers;

  function restoreProject(project: ProjectWorkspace) {
    setAssistantContext(null);
    setPlanBaseline(null);
    cancelAnalyze();
    cancelParameters();
    setSchemaTools(null);
    setServerMonitor(null);
    setShowMonitor(false);
    setProjectTransfer(null);
    setPreferencesOpen(false);
    databaseSessions.current.clear();
    aiSessionCleanup.current.clear();
    catalogRequests.current.clear();
    catalogVersions.current.clear();
    setCatalogLoading({});
    setCatalogErrors({});
    setSessionExecution(null);
    setRecoveryTabId(null);
    projectGeneration.current++;
    resetNavigation();
    pendingSourceRequest.current = null;
    setSourceCredentials(null);
    sourceLoads.current.clear();
    setLoadingSources([]);
    setSourceErrors({});
    setSchemaCache(
      Object.fromEntries(
        Object.entries(project.schemaCache ?? {}).map(([id, cached]) => [
          id,
          cached.schema.catalog ? { ...cached, schema: staleCatalog(cached.schema) } : cached,
        ]),
      ),
    );
    pendingExecution.current = null;
    executionOperation.current = false;
    sessionTarget.current = null;
    closeChooser();
    setRenameDialog(null);
    setResultMenu(null);
    gridDrafts.current.clear();
    gridReleases.current.clear();
    transactionRef.current = idleTransaction;
    setTransaction(idleTransaction);
    setGridRevision((value) => value + 1);
    editorStates.current.clear();
    gridSessions.current.clear();
    resultSelections.current.clear();
    publishClosedTabs(() => []);
    setPendingClose([]);
    setFindAction(false);
    setGotoPosition(null);
    const restoredTabs = project.tabs.map((tab) => {
      const restored = { ...tab, ...coldPinnedResults(tab.pinnedResultRecipes), error: null };
      resultSelections.current.set(tab.id, {
        output: tab.selectedPinnedResultId === null,
        index: Math.max(0, restored.resultRecipeIds.indexOf(tab.selectedPinnedResultId ?? '')),
      });
      return restored;
    });
    tabsRef.current = restoredTabs;
    setTabs(restoredTabs);
    setActiveId(project.activeTabId);
    layout.restoreProjectLayout(project);
    profilesRef.current = project.profiles;
    setProfiles(project.profiles);
    setHistory(project.history);
    nextTabNumber.current =
      Math.max(1, ...project.tabs.map((tab) => Number(/^Query (\d+)$/.exec(tab.name)?.[1] ?? 0))) +
      1;
    setConnection(null);
    setMetadata(null);
    setTunnel(null);
    setProfileId(null);
    setManagerId(null);
    setConfig(defaultConnection);
    setConnectError('');
    setSshHostKey(null);
    setStatusError('');
    const selected = resultSelections.current.get(project.activeTabId);
    setServiceOutput(selected?.output ?? false);
    setStatementIndex(selected?.index ?? 0);
    setUnsavedTab(null);
    setContextMenu(null);
    setSourceMenu(false);
    setResultMenu(null);
    resetCredentials();
    managerRequest.current++;
  }
  const projects = useWorkspace(projectSnapshot, restoreProject);
  const updates = useUpdates(projects.ready);
  const currentProject = projects.workspace?.projects.find(
    (project) => project.id === projects.workspace?.activeProjectId,
  );
  const navigation = useWorkspaceNavigation({
    projectId: currentProject?.id,
    projectGeneration,
    closingRef,
    active,
    tabsRef,
    currentId,
    editor,
    navigationInteraction,
    profilesRef,
    sourceMetadata,
    selectedMetadata,
    explorerSourceId: selectedSourceId ?? (connection ? (displayProfileId ?? 'session') : null),
    symbolNavigationBlocked: completionSettingsOpen || about || help,
    fileBusy,
    setFileBusy,
    selectTab,
    publishTabs,
    forgetEditor: (id) => {
      editorStates.current.delete(id);
    },
    nextTabNumber: () => nextTabNumber.current++,
    revealExplorer: () => revealSidebar('database'),
    ensureCredentials,
    sourceConfig,
    reviewSourceSettings,
    navigationFailure,
    setStatusError,
  });
  const {
    resetNavigation,
    setEditorSelection,
    definitionLoading,
    symbolPopup,
    usagesPopup,
    refreshProjectFiles,
  } = navigation;
  const queryActions = useQueryActions({
    active,
    editor,
    tabsRef,
    profilesRef,
    projectGeneration,
    executionBehavior: preferences.executionBehavior,
    canRun: () =>
      projects.ready &&
      !projects.switching &&
      !executionOperation.current &&
      !running &&
      !refreshing,
    runExecution,
    openPlanTab,
    setStatusError,
  });
  const {
    analyzeRequest,
    executionChooser,
    parameterRequest,
    cancelAnalyze,
    cancelParameters,
    closeChooser,
  } = queryActions;
  const blockingDialog =
    gettingStartedOpen ||
    diagnosticsOpen ||
    aiSettingsOpen ||
    !!schemaTools ||
    !!analyzeRequest ||
    preferencesOpen ||
    !!projectTransfer ||
    !!recoveryTabId ||
    !!pgTool ||
    !!ddlExport ||
    updates.open ||
    !!assistantContext ||
    modal ||
    !!sourceCredentials ||
    !!symbolPopup ||
    !!usagesPopup ||
    !!renameDialog ||
    !!unsavedTab ||
    gotoPosition !== null ||
    about ||
    completionSettingsOpen ||
    !!executionChooser ||
    !!parameterRequest;
  const externalDialog = blockingDialog || findAction;
  const projectName = currentProject?.name ?? 'Default';
  const refreshFilesRef = useRef(refreshProjectFiles);
  refreshFilesRef.current = refreshProjectFiles;
  useEffect(() => {
    if (rightPanel === 'files' && projects.ready && currentProject?.id)
      void refreshFilesRef.current();
  }, [rightPanel, projects.ready, currentProject?.id]);
  const learningTarget = profiles.find((profile) => profile.id === selectedSourceId)?.config;
  const learningScope = completionFingerprint([
    currentProject?.id ?? 'default',
    selectedSourceId,
    learningTarget ? serverIdentity(learningTarget) : 'offline',
  ]);
  const personalization = useMemo(
    () => completionLearning.scope(learningScope),
    [completionLearning, learningScope],
  );
  const hasGridDrafts = gridDrafts.current.size > 0;
  const transactionPending = transaction.state !== 'idle';
  const ddlExportActionBusy =
    blockingDialog ||
    !!projectDialog ||
    gridBusy ||
    pageBusy ||
    !projects.ready ||
    projects.switching ||
    closing ||
    connecting ||
    sourceSaving ||
    loadingCredentials > 0 ||
    loadingSources.length > 0 ||
    !!running ||
    refreshing ||
    definitionLoading ||
    fileBusy;
  const ddlExportBusy = ddlExportActionBusy || findAction;
  const projectBusy =
    gettingStartedOpen ||
    diagnosticsOpen ||
    aiSettingsOpen ||
    !!schemaTools ||
    !!analyzeRequest ||
    activity.hasActive() ||
    preferencesOpen ||
    !!projectTransfer ||
    anySessionBusy() ||
    !!recoveryTabId ||
    !!pgTool ||
    !!ddlExport ||
    !!assistantContext ||
    anySessionHasWork() ||
    gridBusy ||
    pageBusy ||
    !projects.ready ||
    projects.switching ||
    closing ||
    connecting ||
    sourceSaving ||
    loadingCredentials > 0 ||
    loadingSources.length > 0 ||
    !!running ||
    refreshing ||
    definitionLoading ||
    modal ||
    !!sourceCredentials ||
    !!symbolPopup ||
    !!usagesPopup ||
    !!renameDialog ||
    !!executionChooser ||
    !!parameterRequest ||
    !!unsavedTab ||
    gotoPosition !== null ||
    fileBusy;
  useEffect(() => {
    if (
      gettingStartedChecked.current ||
      !projects.ready ||
      !projects.workspace ||
      projectBusy ||
      blockingDialog ||
      findAction ||
      projectDialog
    )
      return;
    gettingStartedChecked.current = true;
    if (claimGettingStarted(projects.workspace, gettingStartedEligibleAtStartup, localStorage))
      setGettingStartedOpen(true);
  }, [
    projects.ready,
    projects.workspace,
    projectBusy,
    blockingDialog,
    findAction,
    projectDialog,
    gettingStartedEligibleAtStartup,
    gettingStartedChecked,
    setGettingStartedOpen,
  ]);
  const hasBlockingDialogOrUiWork = (includeUpdates = true) =>
    gettingStartedOpen ||
    diagnosticsOpen ||
    aiSettingsOpen ||
    aiChatBusy ||
    !!schemaTools ||
    !!analyzeRequest ||
    preferencesOpen ||
    !!projectTransfer ||
    !!recoveryTabId ||
    !!pgTool ||
    !!ddlExport ||
    (includeUpdates && updates.open) ||
    !!assistantContext ||
    fileBusy ||
    definitionLoading ||
    modal ||
    !!symbolPopup ||
    !!usagesPopup ||
    !!sourceCredentials ||
    sourceSaving ||
    loadingCredentials > 0 ||
    loadingSources.length > 0 ||
    !!renameDialog ||
    !!projectDialog ||
    !!unsavedTab ||
    !!executionChooser ||
    !!parameterRequest ||
    connecting;

  const hasPendingBackendStatus = (status: Awaited<ReturnType<typeof databaseSessionStatuses>>) =>
    !status.ok ||
    !Array.isArray(status.value) ||
    status.value.some(
      (item) =>
        item.error ||
        (item.transaction?.state && item.transaction.state !== 'idle') ||
        item.transaction?.gridPending,
    );

  const closeWindow = useRef<() => Promise<void>>(async () => {});
  closeWindow.current = async () => {
    if (closingRef.current) return;
    if (activity.hasActive()) {
      setStatusError(
        'Wait for background activity to finish or cancel it in Services before closing.',
      );
      showActivity();
      return;
    }
    if (anySessionHasWork() || gridOperation.current) {
      setStatusError(
        'Commit, roll back, or revert pending changes in every console before closing this project.',
      );
      layout.setResultsVisible(true);
      return;
    }
    if (projects.switching || anySessionBusy() || pageBusy) {
      setStatusError('Wait for the current operation to finish before closing.');
      return;
    }
    if (hasBlockingDialogOrUiWork()) {
      setStatusError('Finish the current dialog before closing.');
      return;
    }
    closingRef.current = true;
    setClosing(true);
    try {
      const status = await databaseSessionStatuses();
      if (hasPendingBackendStatus(status)) {
        setStatusError(
          'A database session is busy or has an unfinished transaction. Finish it before closing this project.',
        );
        return;
      }
      await completionLearning.flush();
      if (!projects.ready || (await projects.flush())) await getCurrentWindow().destroy();
    } catch {
      setStatusError('The window could not be closed. Your project remains open.');
    } finally {
      closingRef.current = false;
      setClosing(false);
    }
  };
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested((event) => {
        event.preventDefault();
        void closeWindow.current();
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => setStatusError('The window close handler could not be connected.'));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [setStatusError]);

  const quitWindow = useRef<(requestId?: number, forUpdate?: boolean) => Promise<void>>(
    async () => {},
  );
  quitWindow.current = async (requestId, forUpdate = false) => {
    if (
      closingRef.current ||
      activity.hasActive() ||
      anySessionHasWork() ||
      gridOperation.current ||
      anySessionBusy() ||
      pageBusy ||
      projects.switching ||
      hasBlockingDialogOrUiWork(false) ||
      (forUpdate && (running || executionOperation.current || refreshing || pageBusy))
    ) {
      await api.quitReady(false, requestId);
      setStatusError(
        forUpdate
          ? 'Commit, roll back, or revert pending changes and finish open operations before installing an update.'
          : 'Commit, roll back, or revert pending changes and finish open dialogs before quitting.',
      );
      return;
    }
    closingRef.current = true;
    setClosing(true);
    try {
      const status = await databaseSessionStatuses();
      if (hasPendingBackendStatus(status)) {
        await api.quitReady(false, requestId);
        closingRef.current = false;
        setClosing(false);
        setStatusError(
          forUpdate
            ? 'A database session is busy or has an unfinished transaction. Finish it before installing an update.'
            : 'A database session is busy or has an unfinished transaction. Finish it before quitting.',
        );
        return;
      }
      await completionLearning.flush();
      const saved = !projects.ready || (await projects.flush());
      const response = await api.quitReady(saved, requestId);
      if (!saved || !response.ok) {
        closingRef.current = false;
        setClosing(false);
        if (!response.ok) setStatusError(response.error.message);
      }
    } catch {
      await api.quitReady(false, requestId);
      closingRef.current = false;
      setClosing(false);
      setStatusError('Your project could not be saved. BirdSQL remains open.');
    }
  };
  useEffect(() => {
    let disposed = false;
    const stops: (() => void)[] = [];
    for (const [event, handler] of [
      [
        'workspace-quit',
        (event: import('@tauri-apps/api/event').Event<{ requestId?: number }>) => {
          void quitWindow.current(event.payload?.requestId);
        },
      ],
      [
        'workspace-update',
        (event: import('@tauri-apps/api/event').Event<{ requestId?: number }>) => {
          void quitWindow.current(event.payload?.requestId, true);
        },
      ],
      [
        'workspace-quit-cancelled',
        () => {
          closingRef.current = false;
          setClosing(false);
          setStatusError(
            'Quit canceled. Finish open dialogs and save all projects before trying again.',
          );
        },
      ],
    ] as const) {
      void listen(event, handler)
        .then((stop) => {
          if (disposed) stop();
          else stops.push(stop);
        })
        .catch(() => setStatusError('Quit coordination could not be connected.'));
    }
    return () => {
      disposed = true;
      stops.forEach((stop) => stop());
    };
  }, [closingRef, setClosing, setStatusError]);

  const addTabActionsRef = useRef({ closeChooser, setEditorSelection });
  addTabActionsRef.current = { closeChooser, setEditorSelection };
  const addTab = useCallback(
    (
      sql?: string,
      sourceId: string | null = tabsRef.current.find((tab) => tab.id === currentId.current)
        ?.dataSourceId ?? null,
      schemaName: string | null = tabsRef.current.find((tab) => tab.id === currentId.current)
        ?.schemaName ?? null,
      independent = false,
    ) => {
      if (closingRef.current || projects.lockedRef.current) return undefined;
      const tab = {
        ...newTab(nextTabNumber.current++, sql),
        dataSourceId: sourceId,
        schemaName,
        databaseSessionId: independent
          ? crypto.randomUUID()
          : consoleSessionKey(tabsRef.current.find((tab) => tab.id === currentId.current)) || null,
      };
      addTabActionsRef.current.setEditorSelection(null);
      pendingExecution.current = null;
      addTabActionsRef.current.closeChooser();
      setSourceMenu(false);
      publishTabs((previous) => [...previous, tab]);
      setActiveId(tab.id);
      setStatementIndex(0);
      return tab;
    },
    [
      projects.lockedRef,
      closingRef,
      currentId,
      nextTabNumber,
      pendingExecution,
      publishTabs,
      setActiveId,
      setSourceMenu,
      setStatementIndex,
      tabsRef,
    ],
  );

  return {
    projects,
    updates,
    currentProject,
    navigation,
    queryActions,
    externalDialog,
    projectName,
    personalization,
    hasGridDrafts,
    transactionPending,
    ddlExportActionBusy,
    ddlExportBusy,
    projectBusy,
    addTab,
  };
}

export type WorkbenchProject = ReturnType<typeof useWorkbenchProject>;
