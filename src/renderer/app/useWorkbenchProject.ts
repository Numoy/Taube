import { claimGettingStarted } from '../components/gettingStarted';
import { useQueryActions } from './useQueryActions';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ProjectWorkspace } from '../../shared/types';
import { completionFingerprint } from '../editor/completionLearning';
import { useUpdates } from '../components/useUpdates';
import { staleCatalog } from '../explorer/catalogCache';
import { consoleSessionKey } from './consoleSessions';
import { newTab } from './workspaceTab';
import { useWorkspaceNavigation } from './useWorkspaceNavigation';
import { useWorkbenchShutdown } from './useWorkbenchShutdown';
import { serverIdentity } from '../connections/connectionIdentity';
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
    replaceTabs,
    editorStates,
    publishClosedTabs,
    setPendingClose,
    tabsRef,
    setActiveId,
    setHistory,
    setSnippets,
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
    databaseSession,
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
    schemaCacheRef,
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
  const { setSchemaTools, setServerMonitor, setBulkImport, schemaTools, pgTool, ddlExport } =
    workspace.tools;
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
    setBulkImport(null);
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
    const restoredSchemaCache = Object.fromEntries(
      Object.entries(project.schemaCache ?? {}).map(([id, cached]) => [
        id,
        cached.schema.catalog ? { ...cached, schema: staleCatalog(cached.schema) } : cached,
      ]),
    );
    schemaCacheRef.current = restoredSchemaCache;
    setSchemaCache(restoredSchemaCache);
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
    replaceTabs(restoredTabs);
    setActiveId(project.activeTabId);
    layout.restoreProjectLayout(project);
    profilesRef.current = project.profiles;
    setProfiles(project.profiles);
    setHistory(project.history);
    setSnippets(project.snippets ?? []);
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
  const mergeLiveProject = useCallback(
    (incoming: ProjectWorkspace) => {
      const existingProfiles = new Set(profilesRef.current.map((profile) => profile.id));
      const addedProfiles = incoming.profiles.filter(
        (profile) => !existingProfiles.has(profile.id),
      );
      if (addedProfiles.length) {
        const mergedProfiles = [...profilesRef.current, ...addedProfiles];
        profilesRef.current = mergedProfiles;
        setProfiles(mergedProfiles);
      }
      const existingTabs = new Set(tabsRef.current.map((tab) => tab.id));
      const addedTabs = incoming.tabs
        .filter((tab) => !existingTabs.has(tab.id))
        .map((tab) => ({ ...tab, ...coldPinnedResults(tab.pinnedResultRecipes), error: null }));
      if (addedTabs.length) {
        publishTabs((previous) => [...previous, ...addedTabs]);
      }
    },
    [profilesRef, setProfiles, tabsRef, publishTabs],
  );
  const projects = useWorkspace(projectSnapshot, restoreProject, mergeLiveProject);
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
  const queryBusy =
    databaseSession.busy ||
    gridOperation.current ||
    (!active?.dataSourceId && loadingCredentials > 0) ||
    gridBusy ||
    pageBusy ||
    projects.switching ||
    closing ||
    !projects.ready;
  const queryActions = useQueryActions({
    active,
    editor,
    tabsRef,
    profilesRef,
    projectGeneration,
    executionBehavior: preferences.executionBehavior,
    canRun: () =>
      !queryBusy && !closingRef.current && !databaseSession.busy && !gridOperation.current,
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

  useWorkbenchShutdown({
    closingRef,
    setClosing,
    setStatusError,
    showActivity,
    setResultsVisible: layout.setResultsVisible,
    activity,
    anySessionHasWork,
    anySessionBusy,
    gridOperation,
    pageBusy,
    running,
    executionOperation,
    refreshing,
    completionLearning,
    projects,
    hasBlockingDialogOrUiWork,
  });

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
    queryBusy,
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
