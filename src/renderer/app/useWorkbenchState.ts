import { gettingStartedEligible } from '../components/gettingStarted';
import { useAiWorkspace } from '../assistant/useAiWorkspace';
import type { InlineCompletionStatus } from '../editor/inlineCompletion';
import type { ExecutionRequest } from './useQueryActions';
import { useBackgroundJobs } from './useBackgroundJobs';
import { usePreferences } from '../components/usePreferences';
import type { QueryPlanDocument } from '../editor/queryPlan';
import { useEffect, useRef, useState } from 'react';
import type {
  ImportedSource,
  ProjectHistoryEntry,
  ProjectSnippet,
  ProjectWorkspace,
} from '../../shared/types';
import { CompletionLearningStore } from '../editor/completionLearning';
import type { DdlScope } from '../../shared/types';
import type { EditorHandle, EditorSession } from '../editor/Editor';
import { api } from '../api';
import { consoleSessionKey, sessionHasWork, useConsoleSessions } from './consoleSessions';
import { newTab, type WorkspaceTab as Tab } from './workspaceTab';
import { useWorkbenchLayout } from './useWorkbenchLayout';
import { isTauri } from '@tauri-apps/api/core';
import { describeRunAction, type RunTargetHint } from '../editor/sqlStatements';
import { listenSafely } from './listenSafely';
import type { GridSession } from '../grid/EditableGrid';
import type { ResultExportProgress } from '../../shared/types';
import type { AssistantContext } from './workbenchActions';
import { createColdSessionTab, type ResultTabSelection } from './workbenchSnapshot';
import { useWorkbenchDerivedState } from './useWorkbenchDerivedState';
import { useWorkbenchSourcesState } from './useWorkbenchSourcesState';

export function useWorkbenchState() {
  const [gettingStartedEligibleAtStartup] = useState(() => gettingStartedEligible(localStorage));
  const gettingStartedChecked = useRef(false);
  const [gettingStartedOpen, setGettingStartedOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const ai = useAiWorkspace();
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [aiChatBusy, setAiChatBusy] = useState(false);
  const [aiInlineStatus, setAiInlineStatus] = useState<{
    state: InlineCompletionStatus;
    message?: string;
  }>({ state: 'idle' });
  const aiInlineRequests = useRef(new Set<string>());
  const aiSessionCleanup = useRef(new Map<string, number>());
  const activity = useBackgroundJobs();
  const [activityViewRequest, setActivityViewRequest] = useState(0);
  const [completionLearning] = useState(() => new CompletionLearningStore(api));
  const [, setCompletionLearningRevision] = useState(0);
  const [completionSettingsOpen, setCompletionSettingsOpen] = useState(false);
  const [assistantContext, setAssistantContext] = useState<AssistantContext | null>(null);
  const assistantContextRef = useRef(assistantContext);
  assistantContextRef.current = assistantContext;
  const assistantReturnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const unsubscribe = completionLearning.subscribe(() =>
      setCompletionLearningRevision((value) => value + 1),
    );
    void completionLearning.load();
    const unlisten = listenSafely<import('../../shared/types').CompletionLearningState>(
      'completion-learning-changed',
      (event) => completionLearning.accept(event.payload),
    );
    return () => {
      unsubscribe();
      unlisten();
    };
  }, [completionLearning]);
  const nativeMac = isTauri() && /Mac/.test(navigator.platform);
  const [tabs, setTabs] = useState<Tab[]>(() => [newTab(1)]);
  const [activeId, setActiveId] = useState(() => '');
  const active = tabs.find((tab) => tab.id === activeId) ?? tabs[0] ?? null;
  const databaseSessionId = consoleSessionKey(active);
  const {
    revision: databaseRevision,
    sessions: databaseSessions,
    session: databaseSession,
    setConnection,
    setTunnel,
    setMetadata,
    setProfileId,
    setTransaction,
    setRunning,
    setConnecting,
    setRefreshing,
  } = useConsoleSessions(databaseSessionId);
  const {
    connection,
    tunnel,
    metadata,
    profileId,
    transaction,
    profileIdRef,
    transactionRef,
    target: sessionTarget,
    drafts: gridDrafts,
    releases: gridReleases,
    running,
    connecting,
    refreshing,
    executionOperation,
    lastSchemaFailure,
    lastConnectFailure,
  } = databaseSession;
  const databaseApi = databaseSession.api;
  const [sessionExecution, setSessionExecution] = useState<ExecutionRequest | null>(null);
  const anySessionHasWork = () => [...databaseSessions.current.values()].some(sessionHasWork);
  const anySessionBusy = () =>
    [...databaseSessions.current.values()].some((session) => session.busy);
  const tabRunning = (tab: Tab) =>
    databaseSessions.current.get(consoleSessionKey(tab))?.running === tab.id;
  const projectGeneration = useRef(0);
  const [statusError, setStatusError] = useState('');
  const [cancelNotice, setCancelNotice] = useState<{ owner: object; message: string } | null>(null);
  const sourcesState = useWorkbenchSourcesState({ projectGeneration, setStatusError });
  const { schemaCache, profiles } = sourcesState;
  const { preferences, preferencesError, updatePreferences, resetPreferences } = usePreferences();
  const theme = preferences.theme;
  const setTheme = (value: 'dark' | 'light') => updatePreferences({ theme: value });
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [projectTransfer, setProjectTransfer] = useState<{
    mode: 'import' | 'export';
    project: ProjectWorkspace;
  } | null>(null);
  const [planBaseline, setPlanBaseline] = useState<QueryPlanDocument | null>(null);
  const [schemaTools, setSchemaTools] = useState<{
    kind: 'design' | 'compare' | 'diagram';
    generation: number;
    sources: ImportedSource[];
    sourceId: string;
    schema: string;
    table?: string;
    createNew?: boolean;
  } | null>(null);
  const [serverMonitor, setServerMonitor] = useState<{
    opensDock: boolean;
    sourceId: string;
    name: string;
    readOnly: boolean;
    generation: number;
    identity: string;
  } | null>(null);
  const [bulkImport, setBulkImport] = useState<{
    sourceId: string;
    schema?: string;
    table?: string;
    generation: number;
    identity: string;
  } | null>(null);
  const [showMonitor, setShowMonitor] = useState(false);
  const [serviceOutput, setServiceOutput] = useState(false);
  const [history, setHistory] = useState<ProjectHistoryEntry[]>([]);
  const [snippets, setSnippets] = useState<ProjectSnippet[]>([]);
  const [cursor, setCursor] = useState({ line: 1, column: 1, selected: false });
  const [runHint, setRunHint] = useState<{
    cursor: typeof cursor;
    tabId: string;
    target: RunTargetHint | null;
  } | null>(null);
  useEffect(() => {
    if (!active?.id || active.definition) return;
    const timer = window.setTimeout(() => {
      setRunHint({ cursor, tabId: active.id, target: editor.current?.runTargetHint() ?? null });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [active?.id, active?.definition, cursor]);
  const currentHint =
    runHint?.cursor === cursor && runHint.tabId === active?.id ? runHint.target : undefined;
  const {
    label: runLabel,
    lines: targetLines,
    description: runDescription,
    runnable,
  } = describeRunAction(currentHint, cursor.selected, preferences.executionBehavior);
  const hasRunnableDocument = !!active?.sql.trim() && !active.definition;
  const [statementIndex, setStatementIndex] = useState(0);
  const resultSelections = useRef(new Map<string, ResultTabSelection>());
  const gridSessions = useRef(new Map<string, GridSession>());
  const [gridRevision, setGridRevision] = useState(0);
  const [recoveryTabId, setRecoveryTabId] = useState<string | null>(null);
  const [gridBusy, setGridBusy] = useState(false);
  const [pageBusy, setPageBusy] = useState(false);
  const [exportProgress, setExportProgress] = useState<ResultExportProgress | null>(null);
  const resultExportOwners = useRef(new Map<string, typeof databaseSession>());
  const foregroundResultExports = useRef(new Set<string>());
  useEffect(() => {
    return listenSafely<ResultExportProgress>('result-export-progress', (event) => {
      if (resultExportOwners.current.has(event.payload.exportId)) {
        setExportProgress(event.payload);
        activity.update(event.payload.exportId, {
          rows: event.payload.rows,
          bytes: event.payload.bytes,
        });
      }
    });
  }, [activity]);
  const gridOperation = useRef(false);
  const gridOperationOwner = useRef<{ sessionId: string } | null>(null);
  const lastContentFocus = useRef<{ element: HTMLElement; fallback: HTMLElement | null } | null>(
    null,
  );
  const navigationInteraction = useRef(0);
  useEffect(() => {
    const advance = () => {
      navigationInteraction.current++;
    };
    const remember = (event: FocusEvent) => {
      const element = event.target;
      if (
        !(element instanceof HTMLElement) ||
        element === document.body ||
        element.closest(
          '[role="menu"], [role="menubar"], [role="dialog"], .action-menu, .find-action-button',
        )
      )
        return;
      lastContentFocus.current = { element, fallback: element.closest('td') };
    };
    document.addEventListener('focusin', remember);
    document.addEventListener('pointerdown', advance, true);
    document.addEventListener('keydown', advance, true);
    return () => {
      document.removeEventListener('focusin', remember);
      document.removeEventListener('pointerdown', advance, true);
      document.removeEventListener('keydown', advance, true);
    };
  }, []);
  const [help, setHelp] = useState(false);
  const [findAction, setFindAction] = useState(false);
  const [gotoPosition, setGotoPosition] = useState<string | null>(null);
  const [pgTool, setPgTool] = useState<{
    mode: 'backup' | 'restore';
    sourceId: string;
    scope: DdlScope;
    generation: number;
    target: string;
  } | null>(null);
  const [ddlExport, setDdlExport] = useState<{
    sourceId: string;
    scope: DdlScope;
    generation: number;
    target: string;
  } | null>(null);
  const [about, setAbout] = useState(false);
  const editorFontSize = preferences.editorFontSize;
  const setEditorFontSize = (value: number | ((current: number) => number)) =>
    updatePreferences({
      editorFontSize: typeof value === 'function' ? value(editorFontSize) : value,
    });
  const [pendingClose, setPendingClose] = useState<string[]>([]);
  const [closedTabs, setClosedTabs] = useState<Tab[]>([]);
  const layout = useWorkbenchLayout({
    queryOpensDock: !!(active && (active.result || active.error || tabRunning(active))),
    monitorOpensDock: !!serverMonitor?.opensDock,
  });
  const {
    workbench,
    sidebar,
    showSidebar,
    rightPanel,
    servicesTreeVisible,
    resultsVisible,
    focusPaneControl,
    revealSidebar,
  } = layout;
  const sidebarWidth = layout.sizes.sidebar;
  const [unsavedTab, setUnsavedTab] = useState<string | null>(null);
  const [closeSaveError, setCloseSaveError] = useState('');
  const tabAwaitingClose = unsavedTab ? tabs.find((tab) => tab.id === unsavedTab) : null;
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    kind: 'editor' | 'tab';
    tabId?: string;
  } | null>(null);
  const [resultMenu, setResultMenu] = useState<{
    x: number;
    y: number;
    tabId: string;
    index: number;
  } | null>(null);
  const [sourceMenu, setSourceMenu] = useState(false);
  const pendingExecution = useRef<ExecutionRequest | null>(null);
  const [sessionCleanupRevision, setSessionCleanupRevision] = useState(0);
  const retiringSessions = useRef(false);
  function finishExecutionOperation() {
    executionOperation.current = false;
    setSessionCleanupRevision((value) => value + 1);
  }
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const closedTabsRef = useRef(closedTabs);
  closedTabsRef.current = closedTabs;
  function publishClosedTabs(update: (items: Tab[]) => Tab[]) {
    const next = update(closedTabsRef.current);
    closedTabsRef.current = next;
    setClosedTabs(next);
  }
  function publishTabs(update: (items: Tab[]) => Tab[]) {
    const next = update(tabsRef.current);
    replaceTabs(next);
  }
  function replaceTabs(next: Tab[]) {
    tabsRef.current = next;
    const liveIds = new Set(next.map((tab) => tab.id));
    const closedIds = new Set(closedTabsRef.current.map((tab) => tab.id));
    for (const id of resultSelections.current.keys())
      if (!liveIds.has(id) && !closedIds.has(id)) resultSelections.current.delete(id);
    setTabs(next);
  }
  function coldSessionTab(tab: Tab, preserveRows = false): Tab {
    const { tab: nextTab, nextSelection } = createColdSessionTab(
      tab,
      preserveRows,
      resultSelections.current.get(tab.id),
    );
    if (nextSelection) {
      resultSelections.current.set(tab.id, nextSelection);
      if (tab.id === currentId.current) {
        setStatementIndex(nextSelection.index);
        setServiceOutput(nextSelection.output);
      }
    }
    return nextTab;
  }
  function clearSessionResults(items: Tab[], preserveRows = false) {
    for (const key of gridSessions.current.keys())
      if (
        items.some(
          (tab) => consoleSessionKey(tab) === databaseSessionId && key.startsWith(`${tab.id}:`),
        )
      )
        gridSessions.current.delete(key);
    return items.map((tab) =>
      consoleSessionKey(tab) === databaseSessionId ? coldSessionTab(tab, preserveRows) : tab,
    );
  }
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [projectWindowMode, setProjectWindowMode] = useState(false);
  const [renameDialog, setRenameDialog] = useState<{
    kind: 'tab' | 'source' | 'result';
    id: string;
    name: string;
    index?: number;
  } | null>(null);
  const [projectDialog, setProjectDialog] = useState<
    'new' | 'rename' | 'remove' | 'open' | 'manage' | null
  >(null);
  const [fileBusy, setFileBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const editor = useRef<EditorHandle>(null);
  const queryTabList = useRef<HTMLDivElement>(null);
  const keyboardQueryTab = useRef<string | null>(null);
  const editorStates = useRef(new Map<string, EditorSession>());
  const nextTabNumber = useRef(2);
  const menuHandler = useRef<(id: string) => void>(() => {});
  const currentSessionConfig = databaseSession.targetConfig();
  const currentId = useRef(active?.id ?? '');
  currentId.current = active?.id ?? '';
  useEffect(() => {
    const target = keyboardQueryTab.current;
    keyboardQueryTab.current = null;
    const list = queryTabList.current;
    const selected = list?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
    const tab = selected?.parentElement;
    if (!list || !selected || !tab) return;
    if (target && target === active?.id) selected.focus({ preventScroll: true });
    const reveal = () => {
      const bounds = list.getBoundingClientRect();
      const item = tab.getBoundingClientRect();
      if (item.left < bounds.left || item.width > bounds.width)
        list.scrollLeft += item.left - bounds.left;
      else if (item.right > bounds.right) list.scrollLeft += item.right - bounds.right;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [active?.id]);
  const {
    selectedSourceId,
    selectedConnectionConfig,
    schemaTargetLabel,
    contextConnectionConfig,
    sourceMetadata,
    validSessionSource,
    displayProfileId,
    selectedMetadata,
    outline,
    visibleResults,
    selectedResult,
    statement,
    selectedColdRecipe,
    outputSelected,
    projectSnapshot,
  } = useWorkbenchDerivedState({
    active,
    tabs,
    profiles,
    schemaCache,
    profileId,
    connection,
    metadata,
    currentSessionConfig,
    rightPanel,
    statementIndex,
    serviceOutput,
    resultSelections,
    databaseSessions,
    gridRevision,
    databaseRevision,
    history,
    snippets,
    sidebarWidth,
  });

  return {
    editor: {
      tabs,
      replaceTabs,
      setActiveId,
      active,
      history,
      setHistory,
      snippets,
      setSnippets,
      cursor,
      setCursor,
      currentHint,
      runLabel,
      targetLines,
      runDescription,
      runnable,
      hasRunnableDocument,
      pendingClose,
      setPendingClose,
      closedTabs,
      setClosedTabs,
      publishClosedTabs,
      unsavedTab,
      setUnsavedTab,
      closeSaveError,
      setCloseSaveError,
      tabAwaitingClose,
      tabsRef,
      publishTabs,
      fileBusy,
      setFileBusy,
      editor,
      queryTabList,
      keyboardQueryTab,
      editorStates,
      nextTabNumber,
      currentId,
      outline,
    },
    sessions: {
      databaseSessionId,
      databaseSessions,
      databaseSession,
      setConnection,
      setTunnel,
      setMetadata,
      setProfileId,
      setTransaction,
      setRunning,
      setConnecting,
      setRefreshing,
      connection,
      tunnel,
      metadata,
      profileId,
      transaction,
      profileIdRef,
      transactionRef,
      sessionTarget,
      gridDrafts,
      gridReleases,
      running,
      connecting,
      refreshing,
      executionOperation,
      lastSchemaFailure,
      lastConnectFailure,
      databaseApi,
      sessionExecution,
      setSessionExecution,
      anySessionHasWork,
      anySessionBusy,
      tabRunning,
      pendingExecution,
      sessionCleanupRevision,
      setSessionCleanupRevision,
      retiringSessions,
      finishExecutionOperation,
      currentSessionConfig,
      validSessionSource,
    },
    sources: {
      ...sourcesState,
      selectedMetadata,
      selectedSourceId,
      selectedConnectionConfig,
      schemaTargetLabel,
      contextConnectionConfig,
      sourceMetadata,
      displayProfileId,
    },
    results: {
      planBaseline,
      setPlanBaseline,
      showMonitor,
      setShowMonitor,
      serviceOutput,
      setServiceOutput,
      statementIndex,
      setStatementIndex,
      resultSelections,
      gridSessions,
      setGridRevision,
      recoveryTabId,
      setRecoveryTabId,
      gridBusy,
      setGridBusy,
      pageBusy,
      setPageBusy,
      exportProgress,
      setExportProgress,
      resultExportOwners,
      foregroundResultExports,
      gridOperation,
      gridOperationOwner,
      coldSessionTab,
      clearSessionResults,
      visibleResults,
      selectedResult,
      statement,
      selectedColdRecipe,
      outputSelected,
    },
    projects: {
      projectsOpen,
      setProjectsOpen,
      projectWindowMode,
      setProjectWindowMode,
      projectDialog,
      setProjectDialog,
      projectGeneration,
      projectTransfer,
      setProjectTransfer,
      projectSnapshot,
      closing,
      setClosing,
      closingRef,
    },
    assistant: {
      ai,
      aiSettingsOpen,
      setAiSettingsOpen,
      aiChatBusy,
      setAiChatBusy,
      aiInlineStatus,
      setAiInlineStatus,
      aiInlineRequests,
      aiSessionCleanup,
      completionLearning,
      completionSettingsOpen,
      setCompletionSettingsOpen,
      assistantContext,
      setAssistantContext,
      assistantContextRef,
      assistantReturnFocus,
    },
    jobs: {
      activity,
      activityViewRequest,
      setActivityViewRequest,
    },
    tools: {
      schemaTools,
      setSchemaTools,
      serverMonitor,
      setServerMonitor,
      pgTool,
      setPgTool,
      ddlExport,
      setDdlExport,
      bulkImport,
      setBulkImport,
    },
    layout: {
      nativeMac,
      lastContentFocus,
      navigationInteraction,
      layout,
      workbench,
      sidebar,
      showSidebar,
      rightPanel,
      servicesTreeVisible,
      resultsVisible,
      focusPaneControl,
      revealSidebar,
      sidebarWidth,
    },
    preferences: {
      preferences,
      preferencesError,
      updatePreferences,
      resetPreferences,
      theme,
      setTheme,
      preferencesOpen,
      setPreferencesOpen,
      editorFontSize,
      setEditorFontSize,
    },
    dialogs: {
      gettingStartedEligibleAtStartup,
      gettingStartedChecked,
      gettingStartedOpen,
      setGettingStartedOpen,
      diagnosticsOpen,
      setDiagnosticsOpen,
      statusError:
        cancelNotice &&
        (cancelNotice.owner === databaseSession.runningActivity ||
          cancelNotice.owner === gridOperationOwner.current)
          ? cancelNotice.message
          : statusError,
      setCancelNotice,
      setStatusError,
      help,
      setHelp,
      findAction,
      setFindAction,
      about,
      setAbout,
      contextMenu,
      setContextMenu,
      resultMenu,
      setResultMenu,
      sourceMenu,
      setSourceMenu,
      renameDialog,
      setRenameDialog,
      menuHandler,
      gotoPosition,
      setGotoPosition,
    },
  };
}

export type WorkbenchState = ReturnType<typeof useWorkbenchState>;
