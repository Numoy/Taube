import { gettingStartedEligible } from '../components/gettingStarted';
import { useAiWorkspace } from '../assistant/useAiWorkspace';
import type { InlineCompletionStatus } from '../editor/inlineCompletion';
import type { ExecutionRequest } from './useQueryActions';
import { useBackgroundJobs } from './useBackgroundJobs';
import { usePreferences } from '../components/usePreferences';
import type { QueryPlanDocument } from '../editor/queryPlan';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ConnectionConfig,
  TableInfo,
  ImportedSource,
  ProjectWorkspace,
  ProjectSchemaCache,
} from '../../shared/types';
import { CompletionLearningStore } from '../editor/completionLearning';
import { useDialogFocus } from '../components/useDialogFocus';
import type { DdlScope } from '../../shared/types';
import { CatalogRequestQueue } from '../explorer/catalogCache';
import type { EditorHandle, EditorSession } from '../editor/Editor';
import { api } from '../api';
import { consoleSessionKey, sessionHasWork, useConsoleSessions } from './consoleSessions';
import { newTab, type WorkspaceTab as Tab } from './workspaceTab';
import { useWorkbenchLayout } from './useWorkbenchLayout';
import { matchesSessionIdentity, serverIdentity } from '../connections/connectionIdentity';
import { isTauri } from '@tauri-apps/api/core';
import { EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import { useSourceCredentials } from '../connections/useSourceCredentials';
import { describeRunAction, sqlOutline, type RunTargetHint } from '../editor/sqlStatements';
import { listen } from '@tauri-apps/api/event';
import type { GridSession } from '../grid/EditableGrid';
import { coldPinnedResults, orderedPinnedRecipes } from '../grid/pinnedResults';
import { recoverGridEdits } from '../grid/gridRecovery';
import type { ResultExportProgress, CatalogLoadRequest } from '../../shared/types';
import { defaultConnection, type AssistantContext, type SourceRequest } from './workbenchActions';

export function useWorkbenchState() {
  const [gettingStartedEligibleAtStartup] = useState(() => gettingStartedEligible(localStorage));
  const gettingStartedChecked = useRef(false);
  const [gettingStartedOpen, setGettingStartedOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [managerInitialTab, setManagerInitialTab] = useState<'general' | 'import'>('general');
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
    const unlisten = listen<import('../../shared/types').CompletionLearningState>(
      'completion-learning-changed',
      (event) => completionLearning.accept(event.payload),
    );
    return () => {
      unsubscribe();
      void unlisten.then((stop) => stop());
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
  const [schemaCache, setSchemaCache] = useState<Record<string, ProjectSchemaCache>>({});
  const schemaCacheRef = useRef(schemaCache);
  schemaCacheRef.current = schemaCache;
  const catalogRequests = useRef(new CatalogRequestQueue());
  const catalogVersions = useRef(new Map<string, number>());
  const [catalogLoading, setCatalogLoading] = useState<
    Record<string, { sourceId: string; request: CatalogLoadRequest }>
  >({});
  const [catalogErrors, setCatalogErrors] = useState<
    Record<string, { sourceId: string; message: string }>
  >({});
  const sourceMutation = useRef(false);
  const [sourceSaving, setSourceSaving] = useState(false);
  const [sourceErrors, setSourceErrors] = useState<Record<string, string>>({});
  const sourceLoads = useRef(new Set<string>());
  const [loadingSources, setLoadingSources] = useState<string[]>([]);
  const projectGeneration = useRef(0);
  const pendingSourceRequest = useRef<SourceRequest | null>(null);
  const [sourceCredentials, setSourceCredentials] = useState<{
    sourceId: string;
    kind: SourceRequest['kind'] | 'execute';
    error: string;
    table?: TableInfo;
  } | null>(null);
  const [modal, setModal] = useState(false);
  const [config, setConfig] = useState<ConnectionConfig>(defaultConnection);
  const [profiles, setProfiles] = useState<ImportedSource[]>([]);
  const [managerId, setManagerId] = useState<string | null>(null);
  const profilesRef = useRef<ImportedSource[]>([]);
  const managerRequest = useRef(0);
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
    kind: 'design' | 'compare';
    generation: number;
    sources: ImportedSource[];
    sourceId: string;
    schema: string;
    table?: string;
  } | null>(null);
  const [serverMonitor, setServerMonitor] = useState<{
    opensDock: boolean;
    sourceId: string;
    name: string;
    readOnly: boolean;
    generation: number;
    identity: string;
  } | null>(null);
  const [showMonitor, setShowMonitor] = useState(false);
  const [serviceOutput, setServiceOutput] = useState(false);
  const [connectError, setConnectError] = useState('');
  const [sshHostKey, setSshHostKey] = useState<{
    host: string;
    port: number;
    fingerprint: string;
  } | null>(null);
  const [statusError, setStatusError] = useState('');
  const {
    loadingCredentials,
    resetCredentials,
    invalidateCredentials,
    ensureCredentials,
    storeCredentials,
    rememberedCredentials,
    savedProfileConfig,
    sourceConfig,
    importProfileCredentials,
    importDataGripCredentials,
  } = useSourceCredentials(profilesRef, projectGeneration, (message) => {
    setConnectError(message);
    setStatusError(message);
  });
  const [history, setHistory] = useState<{ sql: string; time: string; duration: number }[]>([]);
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
  const resultSelections = useRef(new Map<string, { output: boolean; index: number }>());
  const gridSessions = useRef(new Map<string, GridSession>());
  const [gridRevision, setGridRevision] = useState(0);
  const [recoveryTabId, setRecoveryTabId] = useState<string | null>(null);
  const [gridBusy, setGridBusy] = useState(false);
  const [pageBusy, setPageBusy] = useState(false);
  const [exportProgress, setExportProgress] = useState<ResultExportProgress | null>(null);
  const resultExportOwners = useRef(new Map<string, typeof databaseSession>());
  const foregroundResultExports = useRef(new Set<string>());
  useEffect(() => {
    const stop = listen<ResultExportProgress>('result-export-progress', (event) => {
      if (resultExportOwners.current.has(event.payload.exportId)) {
        setExportProgress(event.payload);
        activity.update(event.payload.exportId, {
          rows: event.payload.rows,
          bytes: event.payload.bytes,
        });
      }
    });
    return () => {
      void stop.then((unlisten) => unlisten());
    };
  }, [activity]);
  const gridOperation = useRef(false);
  const gridOperationOwner = useRef<string | null>(null);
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
    tabsRef.current = next;
    const liveIds = new Set(next.map((tab) => tab.id));
    const closedIds = new Set(closedTabsRef.current.map((tab) => tab.id));
    for (const id of resultSelections.current.keys())
      if (!liveIds.has(id) && !closedIds.has(id)) resultSelections.current.delete(id);
    setTabs(next);
  }
  function coldSessionTab(tab: Tab, preserveRows = false): Tab {
    const cold = coldPinnedResults(orderedPinnedRecipes(tab));
    if (preserveRows && tab.result)
      return {
        ...tab,
        result: {
          ...tab.result,
          statements: tab.result.statements.map((statement) => ({
            ...statement,
            edit: null,
            page: null,
            exportToken: null,
            exportUnavailableReason: 'This result belongs to a previous connection.',
            readOnlyReason:
              'This result belongs to a previous connection. Run this query again to edit, sort, or page.',
          })),
        },
        resultIds: tab.result.statements.map(() => `local:${crypto.randomUUID()}`),
        retainedResults: tab.result.statements.map((_, index) => index),
        coldResultRecipes: cold.coldResultRecipes,
        error: null,
        resultSql: null,
        restoreErrors: {},
      };
    const selection = resultSelections.current.get(tab.id) ?? { output: false, index: 0 };
    const recipeId = tab.resultRecipeIds?.[selection.index];
    const next = {
      output: selection.output || !cold.result,
      index: Math.max(0, cold.resultRecipeIds.indexOf(recipeId ?? '')),
    };
    resultSelections.current.set(tab.id, next);
    if (tab.id === currentId.current) {
      setStatementIndex(next.index);
      setServiceOutput(next.output);
    }
    return { ...tab, ...cold, error: null, resultSql: null, restoreErrors: {} };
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
  const gotoDialog = useDialogFocus<HTMLFormElement>(gotoPosition !== null);
  const actionDialog = useDialogFocus<HTMLElement>(findAction);
  const unsavedDialog = useDialogFocus<HTMLElement>(!!unsavedTab);
  const aboutDialog = useDialogFocus<HTMLElement>(about);
  const [fileBusy, setFileBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const editor = useRef<EditorHandle>(null);
  const queryTabList = useRef<HTMLDivElement>(null);
  const keyboardQueryTab = useRef<string | null>(null);
  const editorStates = useRef(new Map<string, EditorSession>());
  const nextTabNumber = useRef(2);
  const menuHandler = useRef<(id: string) => void>(() => {});
  const selectedSourceId = active?.dataSourceId ?? null;
  const selectedConnectionConfig = profiles.find(
    (source) => source.id === selectedSourceId,
  )?.config;
  const schemaTargetLabel =
    active?.schemaName ?? (selectedConnectionConfig?.searchPath?.trim() || 'Connection default');
  const contextConnectionConfig = selectedConnectionConfig
    ? {
        ...selectedConnectionConfig,
        readOnly:
          connection && profileId === selectedSourceId
            ? (connection.readOnly ?? false)
            : selectedConnectionConfig.readOnly,
      }
    : undefined;
  const sourceMetadata = useMemo(
    () =>
      Object.fromEntries(
        profiles.flatMap((profile) => {
          const cached = schemaCache[profile.id];
          return matchesSessionIdentity(cached?.target, profile.config)
            ? [[profile.id, cached.schema]]
            : [];
        }),
      ),
    [profiles, schemaCache],
  );
  const savedSessionSource = profiles.find((profile) => profile.id === profileId);
  const currentSessionConfig = databaseSession.targetConfig();
  const validSessionSource =
    !!savedSessionSource &&
    !!currentSessionConfig &&
    serverIdentity(savedSessionSource.config) === serverIdentity(currentSessionConfig);
  const displayProfileId = validSessionSource ? profileId : null;
  const cachedMetadata = selectedSourceId ? (sourceMetadata[selectedSourceId] ?? null) : null;
  const selectedBaseMetadata =
    cachedMetadata ??
    (connection && validSessionSource && profileId === selectedSourceId ? metadata : null);
  const selectedMetadata = useMemo(
    () =>
      selectedBaseMetadata
        ? {
            ...selectedBaseMetadata,
            searchPath: active?.schemaName
              ? [active.schemaName]
              : connection && validSessionSource && profileId === selectedSourceId
                ? (metadata?.searchPath ?? selectedBaseMetadata.searchPath)
                : selectedBaseMetadata.searchPath,
          }
        : null,
    [
      selectedBaseMetadata,
      active?.schemaName,
      connection,
      validSessionSource,
      profileId,
      selectedSourceId,
      metadata?.searchPath,
    ],
  );
  const currentId = useRef(active?.id ?? '');
  currentId.current = active?.id ?? '';
  useEffect(() => {
    const target = keyboardQueryTab.current;
    keyboardQueryTab.current = null;
    if (target && target === active?.id)
      queryTabList.current
        ?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
        ?.focus();
  }, [active?.id]);
  const activeOutlineSql = rightPanel === 'structure' && active ? active.sql : null;
  const outline = useMemo(
    () =>
      activeOutlineSql !== null
        ? sqlOutline(
            EditorState.create({
              doc: activeOutlineSql,
              extensions: [sql({ dialect: PostgreSQL })],
            }),
          )
        : [],
    [activeOutlineSql],
  );
  const visibleResults =
    active?.result?.statements
      .map((result, index) => ({ result, index }))
      .filter((item) => !active.hiddenResults?.includes(item.index)) ?? [];
  const selectedResult =
    visibleResults.find((item) => item.index === statementIndex) ?? visibleResults[0];
  const statement = selectedResult?.result;
  const selectedRecipe = active?.pinnedResultRecipes?.find(
    (recipe) => recipe.id === active.resultRecipeIds?.[selectedResult?.index ?? -1],
  );
  const selectedColdRecipe =
    selectedRecipe && active?.coldResultRecipes?.includes(selectedRecipe.id)
      ? selectedRecipe
      : null;
  const outputSelected = serviceOutput || !selectedResult;
  useEffect(() => {
    if (active)
      resultSelections.current.set(active.id, { output: serviceOutput, index: statementIndex });
  }, [active, serviceOutput, statementIndex]);
  const projectSnapshot = useMemo(() => {
    void gridRevision;
    void databaseRevision;
    return {
      profiles,
      tabs: tabs
        .filter((tab) => !tab.definition)
        .map((tab) => {
          const {
            id,
            name,
            sql,
            savedSql,
            path,
            dataSourceId,
            schemaName,
            pinned,
            databaseSessionId,
            editorView,
          } = tab;
          const owner = databaseSessions.current.get(consoleSessionKey(tab));
          const recoveredEdits = [
            ...(tab.recoveredEdits ?? []),
            ...(tab.result?.statements.flatMap((result, index) => {
              const draft = result.edit && owner?.drafts.current.get(result.edit.token);
              const recovered = draft
                ? recoverGridEdits(
                    result,
                    draft,
                    tab.resultSqls?.[index] ?? tab.resultSql ?? tab.sql,
                  )
                : null;
              return recovered ? [recovered] : [];
            }) ?? []),
          ];
          const pinnedResultRecipes = orderedPinnedRecipes(tab);
          const selection =
            tab.id === active?.id
              ? { output: serviceOutput, index: statementIndex }
              : resultSelections.current.get(tab.id);
          return {
            id,
            name,
            sql,
            savedSql,
            path,
            dataSourceId,
            schemaName,
            pinned,
            databaseSessionId,
            editorView,
            recoveredEdits,
            transactionInterrupted:
              tab.transactionInterrupted ||
              (owner?.transactionRef.current.state !== undefined &&
                owner.transactionRef.current.state !== 'idle'),
            pinnedResultRecipes,
            selectedPinnedResultId: selection?.output
              ? null
              : pinnedResultRecipes.find(
                  (recipe) => recipe.id === tab.resultRecipeIds?.[selection?.index ?? 0],
                )?.id,
          };
        }),
      activeTabId:
        (active?.definition ? tabs.find((tab) => !tab.definition)?.id : active?.id) ?? '',
      history,
      sidebarWidth,
      schemaCache,
    };
  }, [
    profiles,
    tabs,
    active?.id,
    history,
    sidebarWidth,
    schemaCache,
    serviceOutput,
    statementIndex,
    gridRevision,
    databaseRevision,
    active?.definition,
    databaseSessions,
  ]);

  return {
    editor: {
      tabs,
      setTabs,
      setActiveId,
      active,
      history,
      setHistory,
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
      managerInitialTab,
      setManagerInitialTab,
      selectedMetadata,
      schemaCache,
      setSchemaCache,
      schemaCacheRef,
      catalogRequests,
      catalogVersions,
      catalogLoading,
      setCatalogLoading,
      catalogErrors,
      setCatalogErrors,
      sourceMutation,
      sourceSaving,
      setSourceSaving,
      sourceErrors,
      setSourceErrors,
      sourceLoads,
      loadingSources,
      setLoadingSources,
      pendingSourceRequest,
      sourceCredentials,
      setSourceCredentials,
      modal,
      setModal,
      config,
      setConfig,
      profiles,
      setProfiles,
      managerId,
      setManagerId,
      profilesRef,
      managerRequest,
      connectError,
      setConnectError,
      sshHostKey,
      setSshHostKey,
      loadingCredentials,
      resetCredentials,
      invalidateCredentials,
      ensureCredentials,
      storeCredentials,
      rememberedCredentials,
      savedProfileConfig,
      sourceConfig,
      importProfileCredentials,
      importDataGripCredentials,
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
      statusError,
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
      gotoDialog,
      actionDialog,
      unsavedDialog,
      aboutDialog,
      menuHandler,
      gotoPosition,
      setGotoPosition,
    },
  };
}

export type WorkbenchState = ReturnType<typeof useWorkbenchState>;
