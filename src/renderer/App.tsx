import { GettingStarted } from './GettingStartedDialog';
import { gettingStartedEligible, claimGettingStarted } from './gettingStarted';
import { SupportDiagnostics } from './SupportDiagnostics';
import { AiSettings } from './AiSettings';
import { ClaudeTerminal } from './ClaudeTerminal';
import { AssistantPanel, type AssistantPanelContext } from './AssistantPanel';
import type { AssistantReference } from './assistantReferences';
import { useAiWorkspace } from './useAiWorkspace';
import { aiInlineRequest, aiSchemaContext } from './aiContext';
import type { InlineCompletionConfig, InlineCompletionStatus } from './inlineCompletion';
import { SchemaDesigner } from './SchemaDesigner';
import { SchemaCompare } from './SchemaCompare';
import { loadSchemaStructure } from './schemaDesignApi';
import type { SchemaSnapshot } from '../shared/schemaDesign';
import type { AssistantMode } from '../shared/types';
import { captureAssistantTarget, replaceAssistantTarget, type AssistantTarget } from './assistantTarget';
import { redactAssistantError } from './assistantReview';
import { AnalyzeConfirmation } from './AnalyzeConfirmation';
import { planSql } from './planExecution';
import { workspaceMenus } from './workspaceMenus';
import { useBackgroundJobs } from './useBackgroundJobs';
import type { BackgroundJobKind, JobOrigin } from './backgroundJobs';
import { relatedQuerySql, type RelatedRecordRequest } from './relatedRecords';
import { usePreferences } from './usePreferences';
import { PreferencesDialog } from './PreferencesDialog';
import { ProjectTransferDialog } from './ProjectTransferDialog';
import { QueryPlanView } from './QueryPlanView';
import { parseQueryPlan, type QueryPlanDocument } from './queryPlan';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Braces, Check, ChevronDown, ChevronRight, CircleHelp, Download, LoaderCircle, Moon, PanelBottom, PanelLeft, Plus, Search, ShieldCheck, Sun, X, Minus, Menu, Pin, Sparkles, WandSparkles } from 'lucide-react';
import type { AppError, ConnectionConfig, QueryResult, SchemaInfo, TableInfo, ImportedSource, ProjectWorkspace, TransactionStatus, StatementResult, ProjectSchemaCache, CredentialSecrets, GridPageRequest, Reply, PinnedResultRecipe } from '../shared/types';
import birdsqlMark from './assets/birdsql-mark.svg';
import { CompletionLearningStore, completionFingerprint } from './completionLearning';
import { CompletionSettings } from './CompletionSettings';
import { useUpdates } from './useUpdates';
import { useDialogFocus } from './useDialogFocus';
import { UpdateDialog } from './UpdateDialog';
import { PgToolsDialog } from './PgToolsDialog';
import { QueryParameters } from './QueryParameters';
import { sqlParameters } from './sqlParameters';
import { ServerActivity } from './ServerActivity';
import { DdlExportDialog } from './DdlExportDialog';
import type { DdlScope, DdlExportOptions, DdlExportResult, BackupOptions, RestoreOptions, RestoreResult } from '../shared/types';
import { QueryAssistant } from './QueryAssistant';
import { buildInfo } from './buildInfo';
import { CatalogRequestQueue, catalogForSql, mergeCatalogDetails, missingCatalogDetails, staleCatalog } from './catalogCache';
import { version as appVersion } from '../../package.json';
import { Editor, type EditorHandle, type EditorSession } from './Editor';
import { api, sessionApi, closeDatabaseSession, databaseSessionStatuses } from './api';
import { consoleSessionKey, sessionHasWork, useConsoleSessions } from './consoleSessions';
import { SessionController } from './sessionController';
import { connectionErrorText } from './connection';
import { matchesSessionIdentity, serverIdentity, sessionIdentity } from './connectionIdentity';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { quoteIdentifier } from './completion';
import { ConnectionManager } from './ConnectionManager';
import { DatabaseExplorer, type ExplorerReveal } from './DatabaseExplorer';
import { SqlSymbolPopup } from './SqlSymbolPopup';
import type { SqlSymbol } from './sqlNavigation';
import type { ObjectDefinition, ObjectUsages, ObjectUsage, ProjectSqlFiles } from '../shared/types';
import { definitionDeclarations, definitionKey, definitionSymbol, definitionTarget } from './definitionNavigation';
import { FindUsages } from './FindUsages';
import { findSqlUsages, findSqlUsagesAsync, mergeSqlUsageDocuments, relocateSqlUsage, sqlFileTabName, type SqlUsage, type SqlUsageDocument, type SqlUsageResult } from './sqlUsages';
import { ActionMenu, ContextMenu, MenuBar, type MenuGroup } from './Menus';
import { EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import SourceCredentials from './SourceCredentials';
import SourceSelector from './SourceSelector';
import ExecutionChooser from './ExecutionChooser';
import { describeRunAction, sqlOutline, type SqlExecution, type SqlExecutionOptions, type RunTargetHint } from './sqlStatements';
import { listen } from '@tauri-apps/api/event';
import { editorContextEntries, editorTabContextEntries } from './EditorContextEntries';
import { ConsoleRename } from './ConsoleRename';
import { toCsv } from './results';
import EditableGrid, { type GridSession } from './EditableGrid';
import { gridChanges, pendingGridRows, type GridDraft } from './gridDrafts';
import { GridTransactionStatus } from './GridTransactionStatus';
import { useWorkspace } from './useWorkspace';
import { ProjectSwitcher } from './ProjectSwitcher';
import { QueryConsoleIcon as FileCode2, FolderIcon as FolderOpen, HistoryIcon as Clock3, RunIcon as Play, StopIcon as Square, ServicesIcon, OutputIcon, DatabaseIcon as ConnectedDatabase } from './DatabaseIcons';
import { ServicesTree } from './ServicesTree';
import { ResultTabs, resultTabContextEntries, resultTabTitle, resultSelectionAfterClose, replaceResultTabs, type ResultTabAction } from './ResultTabs';
import { coldPinnedResults, orderedPinnedRecipes, pinnedOriginalSql, pinnedRecipesAfterPage } from './pinnedResults';
import { recoverGridEdits } from './gridRecovery';
import { RecoveryDialog } from './RecoveryDialog';
import type { RecoveredGridEdits } from '../shared/recovery';
import type { EditorViewState, ResultExportRequest, ResultExportProgress, ResultExportResult, CatalogLoadRequest } from '../shared/types';
import './recovery.css';
import './transactions.css';
import './services.css';
import './definition-source.css';

type Tab = { recoveredEdits?: RecoveredGridEdits[]; transactionInterrupted?: boolean; editorView?: EditorViewState; databaseSessionId?: string | null; definition?: ObjectDefinition & { sourceTarget: string }; id: string; name: string; sql: string; savedSql: string; path: string | null; result: QueryResult | null; error: AppError | null; resultSql?: string | null; dataSourceId?: string | null; schemaName?: string | null; resultTitles?: Record<number, string>; resultCaptions?: Record<number, string>; resultSequence?: number; hiddenResults?: number[]; retainedResults?: number[]; resultIds?: string[]; pinnedResults?: number[]; pinnedResultRecipes?: PinnedResultRecipe[]; resultRecipeIds?: (string | null)[]; resultSqls?: Record<number, string>; coldResultRecipes?: string[]; restoreErrors?: Record<string, string>; pinned?: boolean };
const newTab = (number: number, sql = 'SELECT current_database(), current_user;\n'): Tab => ({ id: crypto.randomUUID(), name: `Query ${number}`, sql, savedSql: sql, path: null, result: null, error: null });
function consoleSearchPath(config: ConnectionConfig, schemaName?: string | null) {
  return schemaName ? quoteIdentifier(schemaName) : config.searchPath ?? null;
}

const defaultConnection: ConnectionConfig = { name: '', host: 'localhost', port: 5432, database: 'postgres', user: 'postgres', password: '', tls: 'prefer' };
type ExecutionRequest = { execution: SqlExecution; tabId: string; sourceId: string | null; schemaName: string | null; origin?: 'table'; recipeId?: string; table?: { schema: string; name: string; related?: RelatedRecordRequest } };
type NavigationOrigin = { tabId: string; sql: string; sourceId: string | null; schemaName: string | null; sourceTarget: string; generation: number; from: number; to: number };
type AiWorkspaceTarget = { target: AssistantTarget; projectId: string; sourceId: string | null; sourceIdentity: string | null; schemaName: string | null };
type AssistantContext = { mode: AssistantMode; target: AssistantTarget | null; errorContext: string | null; generation: number; projectId: string; sourceId: string | null; sourceIdentity: string | null; schemaName: string | null; schema: SchemaInfo | null; sql: string; sourceName: string; connectionId: string | null };
type UsagePopup = { symbol: SqlSymbol; owner: NavigationOrigin; projectId: string; documents: SqlUsageDocument[]; result: SqlUsageResult; catalog?: ObjectUsages; loading: boolean; error?: string; diskLoading: boolean; diskProgress?: number; diskError?: string; diskWarnings: string[]; roots: string[]; aliases: Record<string, string>; diskTruncated: boolean; navigating?: boolean; searchId: number };
type CatalogRequest = { kind: 'definition' | 'usages'; symbol: SqlSymbol; owner: NavigationOrigin };
type SourceRequest = { sourceId: string; kind: 'introspect' | 'connect' | 'assistant' | 'object' | 'definition' | 'usages'; table?: TableInfo };
const idleTransaction: TransactionStatus = { state: 'idle', gridPending: false };

export function App() {
  const workbench = useRef<HTMLDivElement>(null);
  const [gettingStartedEligibleAtStartup] = useState(() => gettingStartedEligible(localStorage));
  const gettingStartedChecked = useRef(false);
  const [gettingStartedOpen, setGettingStartedOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [managerInitialTab, setManagerInitialTab] = useState<'general' | 'import'>('general');
  const ai = useAiWorkspace();
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [aiChatBusy, setAiChatBusy] = useState(false);
  const [aiInlineStatus, setAiInlineStatus] = useState<{ state: InlineCompletionStatus; message?: string }>({ state: 'idle' });
  const aiInlineRequests = useRef(new Set<string>());
  const aiSessionCleanup = useRef(new Map<string, number>());
  const [aiPanelWidth, setAiPanelWidth] = useState(() => Math.max(280, Math.min(520, Number(localStorage.getItem('birdsql-ai-width')) || 340)));
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  useEffect(() => { const resize = () => setViewportWidth(window.innerWidth); window.addEventListener('resize', resize); return () => window.removeEventListener('resize', resize); }, []);
  useEffect(() => { localStorage.setItem('birdsql-ai-width', String(aiPanelWidth)); }, [aiPanelWidth]);
  const activity = useBackgroundJobs();
  const [activityViewRequest, setActivityViewRequest] = useState(0);
  const [completionLearning] = useState(() => new CompletionLearningStore(api));
  const [, setCompletionLearningRevision] = useState(0);
  const [completionSettingsOpen, setCompletionSettingsOpen] = useState(false);
  const [assistantContext, setAssistantContext] = useState<AssistantContext | null>(null);
  const assistantContextRef = useRef(assistantContext); assistantContextRef.current = assistantContext;
  const assistantReturnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const unsubscribe = completionLearning.subscribe(() => setCompletionLearningRevision(value => value + 1));
    void completionLearning.load();
    const unlisten = listen<import('../shared/types').CompletionLearningState>('completion-learning-changed', event => completionLearning.accept(event.payload));
    return () => { unsubscribe(); void unlisten.then(stop => stop()); };
  }, [completionLearning]);
  const nativeMac = isTauri() && /Mac/.test(navigator.platform);
  const [tabs, setTabs] = useState<Tab[]>(() => [newTab(1)]);
  const [activeId, setActiveId] = useState(() => '');
  const active = tabs.find(tab => tab.id === activeId) ?? tabs[0] ?? null;
  const databaseSessionId = consoleSessionKey(active);
  const { revision: databaseRevision, sessions: databaseSessions, session: databaseSession, setConnection, setTunnel, setMetadata, setProfileId, setTransaction, setRunning, setConnecting, setRefreshing } = useConsoleSessions(databaseSessionId);
  const { connection, tunnel, metadata, profileId, transaction, profileIdRef, transactionRef, target: sessionTarget, drafts: gridDrafts, releases: gridReleases, running, connecting, refreshing, executionOperation, lastSchemaFailure, lastConnectFailure } = databaseSession;
  const databaseApi = databaseSession.api;
  const [sessionExecution, setSessionExecution] = useState<ExecutionRequest | null>(null);
  const anySessionHasWork = () => [...databaseSessions.current.values()].some(sessionHasWork);
  const anySessionBusy = () => [...databaseSessions.current.values()].some(session => session.busy);
  const tabRunning = (tab: Tab) => databaseSessions.current.get(consoleSessionKey(tab))?.running === tab.id;
  const [schemaCache, setSchemaCache] = useState<Record<string, ProjectSchemaCache>>({});
  const schemaCacheRef = useRef(schemaCache); schemaCacheRef.current = schemaCache;
  const catalogRequests = useRef(new CatalogRequestQueue());
  const catalogVersions = useRef(new Map<string, number>());
  const [catalogLoading, setCatalogLoading] = useState<Record<string, { sourceId: string; request: CatalogLoadRequest }>>({});
  const [catalogErrors, setCatalogErrors] = useState<Record<string, string>>({});
  const sourceMutation = useRef(false);
  const [sourceSaving, setSourceSaving] = useState(false);
  const [sourceErrors, setSourceErrors] = useState<Record<string, string>>({});
  const sourceLoads = useRef(new Set<string>());
  const [loadingSources, setLoadingSources] = useState<string[]>([]);
  const projectGeneration = useRef(0);
  const pendingSourceRequest = useRef<SourceRequest | null>(null);
  const [sourceCredentials, setSourceCredentials] = useState<{ sourceId: string; kind: SourceRequest['kind'] | 'execute'; error: string; table?: TableInfo } | null>(null);
  const [modal, setModal] = useState(false);
  const [config, setConfig] = useState<ConnectionConfig>(defaultConnection);
  const [profiles, setProfiles] = useState<ImportedSource[]>([]);
  const [managerId, setManagerId] = useState<string | null>(null);
  const profilesRef = useRef<ImportedSource[]>([]);
  const passwords = useRef(new Map<string, string>());
  const sshSecrets = useRef(new Map<string, { password: string; passphrase: string }>());
  const [loadingCredentials, setLoadingCredentials] = useState(0);
  const credentialTargets = useRef(new Map<string, string>());
  const managerRequest = useRef(0);
  const credentialLoads = useRef(new Map<string, Promise<boolean>>());
  const { preferences, preferencesError, updatePreferences, resetPreferences } = usePreferences();
  const theme = preferences.theme;
  const setTheme = (value: 'dark' | 'light') => updatePreferences({ theme: value });
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [projectTransfer, setProjectTransfer] = useState<{ mode: 'import' | 'export'; project: ProjectWorkspace } | null>(null);
  const [planBaseline, setPlanBaseline] = useState<QueryPlanDocument | null>(null);
  const [analyzeRequest, setAnalyzeRequest] = useState<{ execution: SqlExecution; tabId: string; sourceId: string; schemaName: string | null; generation: number; identity: string; sourceName: string } | null>(null);
  const [schemaTools, setSchemaTools] = useState<{ kind: 'design' | 'compare'; generation: number; sources: ImportedSource[]; sourceId: string; schema: string; table?: string } | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(290);
  const [editorHeight, setEditorHeight] = useState(60);
  const [serverMonitor, setServerMonitor] = useState<{ opensDock: boolean; sourceId: string; name: string; readOnly: boolean; generation: number; identity: string } | null>(null);
  const [showMonitor, setShowMonitor] = useState(false);
  const [servicesWidth, setServicesWidth] = useState(248);
  const [servicesTreeVisible, setServicesTreeVisible] = useState(true);
  const [serviceOutput, setServiceOutput] = useState(false);
  const [connectError, setConnectError] = useState('');
  const [sshHostKey, setSshHostKey] = useState<{ host: string; port: number; fingerprint: string } | null>(null);
  const [statusError, setStatusError] = useState('');
  const [sidebar, setSidebar] = useState<'database' | 'history'>('database');
  const [history, setHistory] = useState<{ sql: string; time: string; duration: number }[]>([]);
  const [cursor, setCursor] = useState({ line: 1, column: 1, selected: false });
  const [runHint, setRunHint] = useState<{ cursor: typeof cursor; tabId: string; target: RunTargetHint | null } | null>(null);
  useEffect(() => {
    if (!active?.id || active.definition) return;
    const timer = window.setTimeout(() => {
      setRunHint({ cursor, tabId: active.id, target: editor.current?.runTargetHint() ?? null });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [active?.id, active?.definition, cursor]);
  const currentHint = runHint?.cursor === cursor && runHint.tabId === active?.id ? runHint.target : undefined;
  const { label: runLabel, lines: targetLines, description: runDescription, runnable } = describeRunAction(currentHint, cursor.selected, preferences.executionBehavior);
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
    const stop = listen<ResultExportProgress>('result-export-progress', event => { if (resultExportOwners.current.has(event.payload.exportId)) { setExportProgress(event.payload); activity.update(event.payload.exportId, { rows: event.payload.rows, bytes: event.payload.bytes }); } });
    return () => { void stop.then(unlisten => unlisten()); };
  }, [activity]);
  const gridOperation = useRef(false);
  const gridOperationOwner = useRef<string | null>(null);
  const lastContentFocus = useRef<{ element: HTMLElement; fallback: HTMLElement | null } | null>(null);
  const navigationInteraction = useRef(0);
  useEffect(() => {
    const advance = () => { navigationInteraction.current++; };
    const remember = (event: FocusEvent) => {
      const element = event.target;
      if (!(element instanceof HTMLElement) || element === document.body || element.closest('[role="menu"], [role="menubar"], [role="dialog"], .action-menu, .find-action-button')) return;
      lastContentFocus.current = { element, fallback: element.closest('td') };
    };
    document.addEventListener('focusin', remember);
    document.addEventListener('pointerdown', advance, true);
    document.addEventListener('keydown', advance, true);
    return () => { document.removeEventListener('focusin', remember); document.removeEventListener('pointerdown', advance, true); document.removeEventListener('keydown', advance, true); };
  }, []);
  const [help, setHelp] = useState(false);
  const [findAction, setFindAction] = useState(false);
  const [actionQuery, setActionQuery] = useState('');
  const [actionIndex, setActionIndex] = useState(0);
  const [gotoPosition, setGotoPosition] = useState<string | null>(null);
  const [symbolPopup, setSymbolPopup] = useState<{ symbols: SqlSymbol[]; mode: 'documentation' | 'declaration' | 'usages'; selectIn: boolean } | null>(null);
  const [usagesPopup, setUsagesPopup] = useState<UsagePopup | null>(null);
  const usageSequence = useRef(0);
  const usageAbort = useRef<AbortController | null>(null);
  const usageNavigationBusy = useRef(false);
  const usageNavigationSequence = useRef(0);
  const [projectFiles, setProjectFiles] = useState<ProjectSqlFiles | null>(null);
  const [projectFilesLoading, setProjectFilesLoading] = useState(false);
  const [projectFilesError, setProjectFilesError] = useState('');
  const projectFilesSequence = useRef(0);
  const [pgTool, setPgTool] = useState<{ mode: 'backup' | 'restore'; sourceId: string; scope: DdlScope; generation: number; target: string } | null>(null);
  const [ddlExport, setDdlExport] = useState<{ sourceId: string; scope: DdlScope; generation: number; target: string } | null>(null);
  const [definitionLoading, setDefinitionLoading] = useState(false);
  const catalogSequence = useRef(0);
  const pendingCatalogRequest = useRef<CatalogRequest | null>(null);
  const [navigationHistory, setNavigationHistory] = useState<{ back: NavigationOrigin[]; forward: NavigationOrigin[] }>({ back: [], forward: [] });
  const [editorSelection, setEditorSelection] = useState<{ tabId: string; from: number; to: number; id: number } | null>(null);
  const editorSelectionSequence = useRef(0);
  const [explorerReveal, setExplorerReveal] = useState<ExplorerReveal | null>(null);
  const revealSequence = useRef(0);
  const [about, setAbout] = useState(false);
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [rightPanel, setRightPanel] = useState<'files' | 'structure' | 'ai' | null>(() => localStorage.getItem('birdsql-ai-panel') === 'hidden' ? null : 'ai');
  useEffect(() => { localStorage.setItem('birdsql-ai-panel', rightPanel === 'ai' ? 'visible' : 'hidden'); }, [rightPanel]);
  const sidebarFits = (width: number) => rightPanel !== 'ai' || width >= aiPanelWidth + 650;
  const showSidebar = sidebarVisible && sidebarFits(viewportWidth);
  const [resultsOverride, setResultsVisible] = useState<boolean | null>(null);
  const editorFontSize = preferences.editorFontSize;
  const setEditorFontSize = (value: number | ((current: number) => number)) => updatePreferences({ editorFontSize: typeof value === 'function' ? value(editorFontSize) : value });
  const [pendingClose, setPendingClose] = useState<string[]>([]);
  const [closedTabs, setClosedTabs] = useState<Tab[]>([]);
  const [maximizedLayout, setMaximizedLayout] = useState<{ sidebar: boolean; right: typeof rightPanel; results: boolean | null } | null>(null);
  const resultsVisible = (!!serverMonitor?.opensDock && !maximizedLayout) || (resultsOverride ?? !!(active && (active.result || active.error || tabRunning(active))));
  const [unsavedTab, setUnsavedTab] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; kind: 'editor' | 'tab'; tabId?: string } | null>(null);
  const [resultMenu, setResultMenu] = useState<{ x: number; y: number; tabId: string; index: number } | null>(null);
  const [sourceMenu, setSourceMenu] = useState(false);
  const [parameterRequest, setParameterRequest] = useState<{ execution: SqlExecution; names: string[]; tabId: string; proceed(execution: SqlExecution): void } | null>(null);
  const [executionChooser, setExecutionChooser] = useState<{ options: SqlExecutionOptions; tabId: string; sourceId: string | null; schemaName: string | null; explain?: boolean; analyze?: boolean } | null>(null);
  const pendingExecution = useRef<ExecutionRequest | null>(null);
  const [sessionCleanupRevision, setSessionCleanupRevision] = useState(0);
  const retiringSessions = useRef(false);
  function finishExecutionOperation() { executionOperation.current = false; setSessionCleanupRevision(value => value + 1); }
  const tabsRef = useRef(tabs); tabsRef.current = tabs;
  function publishTabs(update: (items: Tab[]) => Tab[]) {
    const next = update(tabsRef.current);
    tabsRef.current = next;
    setTabs(next);
  }
  function coldSessionTab(tab: Tab, preserveRows = false): Tab {
    const cold = coldPinnedResults(orderedPinnedRecipes(tab));
    if (preserveRows && tab.result) return {
      ...tab,
      result: { ...tab.result, statements: tab.result.statements.map(statement => ({ ...statement, edit: null, page: null, exportToken: null, exportUnavailableReason: 'This result belongs to a previous connection.', readOnlyReason: 'This result belongs to a previous connection. Run this query again to edit, sort, or page.' })) },
      resultIds: tab.result.statements.map(() => `local:${crypto.randomUUID()}`),
      retainedResults: tab.result.statements.map((_, index) => index),
      coldResultRecipes: cold.coldResultRecipes,
      error: null, resultSql: null, restoreErrors: {},
    };
    const selection = resultSelections.current.get(tab.id) ?? { output: false, index: 0 };
    const recipeId = tab.resultRecipeIds?.[selection.index];
    const next = { output: selection.output || !cold.result, index: Math.max(0, cold.resultRecipeIds.indexOf(recipeId ?? '')) };
    resultSelections.current.set(tab.id, next);
    if (tab.id === currentId.current) { setStatementIndex(next.index); setServiceOutput(next.output); }
    return { ...tab, ...cold, error: null, resultSql: null, restoreErrors: {} };
  }
  function clearSessionResults(items: Tab[], preserveRows = false) { for (const key of gridSessions.current.keys()) if (items.some(tab => consoleSessionKey(tab) === databaseSessionId && key.startsWith(`${tab.id}:`))) gridSessions.current.delete(key); return items.map(tab => consoleSessionKey(tab) === databaseSessionId ? coldSessionTab(tab, preserveRows) : tab); }
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [projectWindowMode, setProjectWindowMode] = useState(false);
  const [renameDialog, setRenameDialog] = useState<{ kind: 'tab' | 'source' | 'result'; id: string; name: string; index?: number } | null>(null);
  const [projectDialog, setProjectDialog] = useState<'new' | 'rename' | 'remove' | 'open' | 'manage' | null>(null);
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
  const lastShortcut = useRef<{ id: string; time: number; source: 'keyboard' | 'native' }>({ id: '', time: 0, source: 'keyboard' });
  const nextTabNumber = useRef(2);
  const commandHandler = useRef<(id: string) => void>(() => {});
  const menuHandler = useRef<(id: string) => void>(() => {});
  const selectedSourceId = active?.dataSourceId ?? null;
  const selectedConnectionConfig = profiles.find(source => source.id === selectedSourceId)?.config;
  const schemaTargetLabel = active?.schemaName ?? (selectedConnectionConfig?.searchPath?.trim() || 'Connection default');
  const contextConnectionConfig = selectedConnectionConfig ? { ...selectedConnectionConfig, readOnly: connection && profileId === selectedSourceId ? connection.readOnly ?? false : selectedConnectionConfig.readOnly } : undefined;
  const sourceMetadata = useMemo(() => Object.fromEntries(profiles.flatMap(profile => { const cached = schemaCache[profile.id]; return matchesSessionIdentity(cached?.target, profile.config) ? [[profile.id, cached.schema]] : []; })), [profiles, schemaCache]);
  const savedSessionSource = profiles.find(profile => profile.id === profileId);
  const currentSessionConfig = sessionTarget.current ? JSON.parse(sessionTarget.current) as ConnectionConfig : null;
  const validSessionSource = !!savedSessionSource && !!currentSessionConfig && serverIdentity(savedSessionSource.config) === serverIdentity(currentSessionConfig);
  const displayProfileId = validSessionSource ? profileId : null;
  const cachedMetadata = selectedSourceId ? sourceMetadata[selectedSourceId] ?? null : null;
  const selectedBaseMetadata = cachedMetadata ?? (connection && validSessionSource && profileId === selectedSourceId ? metadata : null);
  const selectedMetadata = useMemo(() => selectedBaseMetadata ? { ...selectedBaseMetadata, searchPath: active?.schemaName ? [active.schemaName] : connection && validSessionSource && profileId === selectedSourceId ? metadata?.searchPath ?? selectedBaseMetadata.searchPath : selectedBaseMetadata.searchPath } : null, [selectedBaseMetadata, active?.schemaName, connection, validSessionSource, profileId, selectedSourceId, metadata?.searchPath]);
  const currentId = useRef(active?.id ?? '');
  currentId.current = active?.id ?? '';
  useEffect(() => {
    const target = keyboardQueryTab.current;
    keyboardQueryTab.current = null;
    if (target && target === active?.id) queryTabList.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, [active?.id]);
  const outline = useMemo(() => rightPanel === 'structure' && active ? sqlOutline(EditorState.create({ doc: active.sql, extensions: [sql({ dialect: PostgreSQL })] })) : [], [rightPanel, active?.sql]);
  const visibleResults = active?.result?.statements.map((result, index) => ({ result, index })).filter(item => !active.hiddenResults?.includes(item.index)) ?? [];
  const selectedResult = visibleResults.find(item => item.index === statementIndex) ?? visibleResults[0];
  const statement = selectedResult?.result;
  const selectedRecipe = active?.pinnedResultRecipes?.find(recipe => recipe.id === active.resultRecipeIds?.[selectedResult?.index ?? -1]);
  const selectedColdRecipe = selectedRecipe && active?.coldResultRecipes?.includes(selectedRecipe.id) ? selectedRecipe : null;
  const outputSelected = serviceOutput || !selectedResult;
  useEffect(() => { if (active) resultSelections.current.set(active.id, { output: serviceOutput, index: statementIndex }); }, [active, serviceOutput, statementIndex]);
  const projectSnapshot = useMemo(() => ({
    profiles,
    tabs: tabs.filter(tab => !tab.definition).map(tab => {
      const { id, name, sql, savedSql, path, dataSourceId, schemaName, pinned, databaseSessionId, editorView } = tab;
      const owner = databaseSessions.current.get(consoleSessionKey(tab));
      const recoveredEdits = [...(tab.recoveredEdits ?? []), ...(tab.result?.statements.flatMap((result, index) => {
        const draft = result.edit && owner?.drafts.current.get(result.edit.token);
        const recovered = draft ? recoverGridEdits(result, draft, tab.resultSqls?.[index] ?? tab.resultSql ?? tab.sql) : null;
        return recovered ? [recovered] : [];
      }) ?? [])];
      const pinnedResultRecipes = orderedPinnedRecipes(tab);
      const selection = tab.id === active?.id ? { output: serviceOutput, index: statementIndex } : resultSelections.current.get(tab.id);
      return { id, name, sql, savedSql, path, dataSourceId, schemaName, pinned, databaseSessionId, editorView, recoveredEdits, transactionInterrupted: tab.transactionInterrupted || owner?.transactionRef.current.state !== undefined && owner.transactionRef.current.state !== 'idle', pinnedResultRecipes, selectedPinnedResultId: selection?.output ? null : pinnedResultRecipes.find(recipe => recipe.id === tab.resultRecipeIds?.[selection?.index ?? 0])?.id };
    }),
    activeTabId: (active?.definition ? tabs.find(tab => !tab.definition)?.id : active?.id) ?? '', history, sidebarWidth, schemaCache,
  }), [profiles, tabs, active?.id, history, sidebarWidth, schemaCache, serviceOutput, statementIndex, gridRevision, databaseRevision]);
  function restoreProject(project: ProjectWorkspace) {
    setAssistantContext(null); setPlanBaseline(null); setAnalyzeRequest(null); setSchemaTools(null); setServerMonitor(null); setShowMonitor(false); setProjectTransfer(null); setPreferencesOpen(false);
    databaseSessions.current.clear(); aiSessionCleanup.current.clear(); catalogRequests.current.clear(); catalogVersions.current.clear(); setCatalogLoading({}); setCatalogErrors({}); setSessionExecution(null); setRecoveryTabId(null);
    projectGeneration.current++; usageAbort.current?.abort(); usageSequence.current++; usageNavigationSequence.current++; usageNavigationBusy.current = false; projectFilesSequence.current++; setProjectFiles(null); setProjectFilesError(''); setProjectFilesLoading(false); catalogSequence.current++; pendingCatalogRequest.current = null; setDefinitionLoading(false); setUsagesPopup(null); setNavigationHistory({ back: [], forward: [] }); setEditorSelection(null); pendingSourceRequest.current = null; setSourceCredentials(null); sourceLoads.current.clear(); setLoadingSources([]); setSourceErrors({}); setSchemaCache(Object.fromEntries(Object.entries(project.schemaCache ?? {}).map(([id, cached]) => [id, cached.schema.catalog ? { ...cached, schema: staleCatalog(cached.schema) } : cached])));
    pendingExecution.current = null; executionOperation.current = false; sessionTarget.current = null; setExecutionChooser(null); setRenameDialog(null); setResultMenu(null);
    gridDrafts.current.clear(); gridReleases.current.clear(); transactionRef.current = idleTransaction; setTransaction(idleTransaction); setGridRevision(value => value + 1);
    editorStates.current.clear(); gridSessions.current.clear(); resultSelections.current.clear(); setClosedTabs([]); setPendingClose([]); setFindAction(false); setGotoPosition(null); setSymbolPopup(null); setExplorerReveal(null);
    const restoredTabs = project.tabs.map(tab => { const restored = { ...tab, ...coldPinnedResults(tab.pinnedResultRecipes), error: null }; resultSelections.current.set(tab.id, { output: tab.selectedPinnedResultId === null, index: Math.max(0, restored.resultRecipeIds.indexOf(tab.selectedPinnedResultId ?? '')) }); return restored; });
    tabsRef.current = restoredTabs; setTabs(restoredTabs);
    setActiveId(project.activeTabId);
    const visibility = localStorage.getItem(`birdsql-services-view:${project.id}`);
    setResultsVisible(visibility === 'shown' ? true : visibility === 'hidden' ? false : null);
    setMaximizedLayout(null);
    profilesRef.current = project.profiles; setProfiles(project.profiles);
    setHistory(project.history); setSidebarWidth(project.sidebarWidth ?? 290);
    nextTabNumber.current = Math.max(1, ...project.tabs.map(tab => Number(/^Query (\d+)$/.exec(tab.name)?.[1] ?? 0))) + 1;
    setConnection(null); setMetadata(null); setTunnel(null); setProfileId(null); setManagerId(null);
    setConfig(defaultConnection); setConnectError(''); setSshHostKey(null); setStatusError('');
    const selected = resultSelections.current.get(project.activeTabId);
    setServiceOutput(selected?.output ?? false); setStatementIndex(selected?.index ?? 0); setUnsavedTab(null); setContextMenu(null); setSourceMenu(false); setResultMenu(null);
    passwords.current.clear(); sshSecrets.current.clear(); credentialTargets.current.clear(); credentialLoads.current.clear(); managerRequest.current++; setLoadingCredentials(0);
  }
  const projects = useWorkspace(projectSnapshot, restoreProject);
  const updates = useUpdates(projects.ready);
  const blockingDialog = gettingStartedOpen || diagnosticsOpen || aiSettingsOpen || !!schemaTools || !!analyzeRequest || preferencesOpen || !!projectTransfer || !!recoveryTabId || !!pgTool || !!ddlExport || updates.open || !!assistantContext || modal || !!sourceCredentials || !!symbolPopup || !!usagesPopup || !!renameDialog || !!unsavedTab || gotoPosition !== null || about || completionSettingsOpen || !!executionChooser || !!parameterRequest;
  const externalDialog = blockingDialog || findAction;
  const currentProject = projects.workspace?.projects.find(project => project.id === projects.workspace?.activeProjectId);
  const projectName = currentProject?.name ?? 'Default';
  useEffect(() => { if (rightPanel === 'files' && projects.ready && currentProject?.id) void refreshProjectFiles(); }, [rightPanel, projects.ready, currentProject?.id]);
  useEffect(() => () => { usageAbort.current?.abort(); }, []);
  const learningTarget = profiles.find(profile => profile.id === selectedSourceId)?.config;
  const learningScope = completionFingerprint([currentProject?.id ?? 'default', selectedSourceId, learningTarget ? serverIdentity(learningTarget) : 'offline']);
  const personalization = useMemo(() => completionLearning.scope(learningScope), [completionLearning, learningScope]);
  const hasGridDrafts = gridDrafts.current.size > 0;
  const transactionPending = transaction.state !== 'idle';
  const ddlExportActionBusy = blockingDialog || !!projectDialog || gridBusy || pageBusy || !projects.ready || projects.switching || closing || connecting || sourceSaving || loadingCredentials > 0 || loadingSources.length > 0 || !!running || refreshing || definitionLoading || fileBusy;
  const ddlExportBusy = ddlExportActionBusy || findAction;
  const projectBusy = gettingStartedOpen || diagnosticsOpen || aiSettingsOpen || !!schemaTools || !!analyzeRequest || activity.hasActive() || preferencesOpen || !!projectTransfer || anySessionBusy() || !!recoveryTabId || !!pgTool || !!ddlExport || !!assistantContext || anySessionHasWork() || gridBusy || pageBusy || !projects.ready || projects.switching || closing || connecting || sourceSaving || loadingCredentials > 0 || loadingSources.length > 0 || !!running || refreshing || definitionLoading || modal || !!sourceCredentials || !!symbolPopup || !!usagesPopup || !!renameDialog || !!executionChooser || !!parameterRequest || !!unsavedTab || gotoPosition !== null || fileBusy;
  useEffect(() => {
    if (gettingStartedChecked.current || !projects.ready || !projects.workspace || projectBusy || blockingDialog || findAction || projectDialog) return;
    gettingStartedChecked.current = true;
    if (claimGettingStarted(projects.workspace, gettingStartedEligibleAtStartup, localStorage)) setGettingStartedOpen(true);
  }, [projects.ready, projects.workspace, projectBusy, blockingDialog, findAction, projectDialog, gettingStartedEligibleAtStartup]);
  const closeWindow = useRef<() => Promise<void>>(async () => {});
  closeWindow.current = async () => {
    if (closingRef.current) return;
    if (activity.hasActive()) { setStatusError('Wait for background activity to finish or cancel it in Services before closing.'); showActivity(); return; }
    if (anySessionHasWork() || gridOperation.current) { setStatusError('Commit, roll back, or revert pending changes in every console before closing this project.'); setResultsVisible(true); return; }
    if (projects.switching || anySessionBusy() || pageBusy) { setStatusError('Wait for the current operation to finish before closing.'); return; }
    if (gettingStartedOpen || diagnosticsOpen || aiSettingsOpen || aiChatBusy || schemaTools || analyzeRequest || preferencesOpen || projectTransfer || recoveryTabId || pgTool || ddlExport || assistantContext || fileBusy || definitionLoading || modal || symbolPopup || usagesPopup || sourceCredentials || sourceSaving || loadingCredentials > 0 || loadingSources.length > 0 || renameDialog || projectDialog || unsavedTab || connecting) { setStatusError('Finish the current dialog before closing.'); return; }
    closingRef.current = true; setClosing(true);
    try {
      const status = await databaseSessionStatuses();
      if (!status.ok || !Array.isArray(status.value) || status.value.some(item => item.error || item.transaction?.state && item.transaction.state !== 'idle' || item.transaction?.gridPending)) { setStatusError('A database session is busy or has an unfinished transaction. Finish it before closing this project.'); return; }
      await completionLearning.flush();
      if (!projects.ready || await projects.flush()) await getCurrentWindow().destroy();
    }
    catch { setStatusError('The window could not be closed. Your project remains open.'); }
    finally { closingRef.current = false; setClosing(false); }
  };
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow().onCloseRequested(event => { event.preventDefault(); void closeWindow.current(); }).then(stop => { if (disposed) stop(); else unlisten = stop; }).catch(() => setStatusError('The window close handler could not be connected.'));
    return () => { disposed = true; unlisten?.(); };
  }, []);

  const quitWindow = useRef<(requestId?: number, forUpdate?: boolean) => Promise<void>>(async () => {});
  quitWindow.current = async (requestId, forUpdate = false) => {
    if (gettingStartedOpen || diagnosticsOpen || aiSettingsOpen || aiChatBusy || schemaTools || analyzeRequest || preferencesOpen || projectTransfer || activity.hasActive() || anySessionHasWork() || gridOperation.current || anySessionBusy() || pageBusy || projects.switching || definitionLoading || fileBusy || recoveryTabId || pgTool || ddlExport || assistantContext || modal || symbolPopup || usagesPopup || sourceCredentials || sourceSaving || loadingCredentials > 0 || loadingSources.length > 0 || renameDialog || projectDialog || unsavedTab || connecting || (forUpdate && (running || executionOperation.current || refreshing || pageBusy))) {
      await api.quitReady(false, requestId); setStatusError(forUpdate ? 'Commit, roll back, or revert pending changes and finish open operations before installing an update.' : 'Commit, roll back, or revert pending changes and finish open dialogs before quitting.'); return;
    }
    closingRef.current = true; setClosing(true);
    try {
      await completionLearning.flush();
      const saved = !projects.ready || await projects.flush();
      const response = await api.quitReady(saved, requestId);
      if (!saved || !response.ok) { closingRef.current = false; setClosing(false); if (!response.ok) setStatusError(response.error.message); }
    } catch {
      await api.quitReady(false, requestId); closingRef.current = false; setClosing(false); setStatusError('Your project could not be saved. BirdSQL remains open.');
    }
  };
  useEffect(() => {
    let disposed = false;
    const stops: (() => void)[] = [];
    for (const [event, handler] of [
      ['workspace-quit', (event: import('@tauri-apps/api/event').Event<{ requestId?: number }>) => { void quitWindow.current(event.payload?.requestId); }],
      ['workspace-update', (event: import('@tauri-apps/api/event').Event<{ requestId?: number }>) => { void quitWindow.current(event.payload?.requestId, true); }],
      ['workspace-quit-cancelled', () => { closingRef.current = false; setClosing(false); setStatusError('Quit canceled. Finish open dialogs and save all projects before trying again.'); }],
    ] as const) {
      void listen(event, handler).then(stop => { if (disposed) stop(); else stops.push(stop); }).catch(() => setStatusError('Quit coordination could not be connected.'));
    }
    return () => { disposed = true; stops.forEach(stop => stop()); };
  }, []);


  const addTab = useCallback((sql?: string, sourceId: string | null = tabsRef.current.find(tab => tab.id === currentId.current)?.dataSourceId ?? null, schemaName: string | null = tabsRef.current.find(tab => tab.id === currentId.current)?.schemaName ?? null, independent = false) => {
    if (closingRef.current || projects.lockedRef.current) return undefined;
    const tab = { ...newTab(nextTabNumber.current++, sql), dataSourceId: sourceId, schemaName, databaseSessionId: independent ? crypto.randomUUID() : consoleSessionKey(tabsRef.current.find(tab => tab.id === currentId.current)) || null };
    setEditorSelection(null);
    pendingExecution.current = null; setExecutionChooser(null); setSourceMenu(false);
    setTabs(previous => [...previous, tab]);
    setActiveId(tab.id);
    setStatementIndex(0);
    return tab;
  }, [projects.lockedRef]);

  async function openAssistant(mode: AssistantMode = 'generate') {
    if (!currentProject || projectBusy || updates.open) return;
    assistantReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    pendingExecution.current = null; setSourceMenu(false);
    const source = profiles.find(profile => profile.id === selectedSourceId);
    const generation = projectGeneration.current;
    const target = active ? captureAssistantTarget(active.id, active.sql, editor.current?.location()) : null;
    if (mode !== 'generate' && !target) return;
    const errorContext = redactAssistantError(active?.error);
    if (selectedMetadata?.catalog && !selectedMetadata.catalog.complete && connection && profileId === selectedSourceId && validSessionSource) {
      await refreshSchema(profileId, true);
      if (lastSchemaFailure.current || generation !== projectGeneration.current) return;
    }
    const assistantSchema = connection && profileId === selectedSourceId && validSessionSource ? databaseSession.metadata : selectedMetadata;
    if (target && !tabsRef.current.some(tab => tab.id === target.tabId && tab.sql === target.document)) { setStatusError('The SQL document changed while the assistant was opening. Select SQL again.'); return; }
    setAssistantContext({ mode, target, errorContext, generation: projectGeneration.current, projectId: currentProject.id, sourceId: selectedSourceId, sourceIdentity: source ? sessionIdentity(source.config) : null, schemaName: active?.schemaName ?? null, schema: assistantSchema ? structuredClone(assistantSchema) : null, sql: target ? target.document.slice(target.from, target.to) : '', sourceName: source?.config.name || 'No data source', connectionId: connection && validSessionSource && profileId === selectedSourceId ? connection.sessionId : null });
  }

  const aiSourceIdentity = selectedConnectionConfig ? sessionIdentity(selectedConnectionConfig) : null;
  const aiConnectionId = connection && validSessionSource && profileId === selectedSourceId ? connection.sessionId : null;
  const aiChatConnectionId = selectedConnectionConfig && (currentSessionConfig?.searchPath ?? null) === consoleSearchPath(selectedConnectionConfig, active?.schemaName) ? aiConnectionId : null;
  const aiMetadataRevision = useMemo(() => crypto.randomUUID(), [selectedMetadata]);
  const aiScopeKey = JSON.stringify([currentProject?.id, active?.id, selectedSourceId, aiSourceIdentity, active?.schemaName, ai.provider?.kind === 'installed' ? ai.provider.provider : ai.provider, ai.choice === 'cloud' ? ai.cloud?.config : null]);
  const aiPlanContext = useMemo(() => { const plan = parseQueryPlan(active?.result?.statements[statementIndex]); return plan ? JSON.stringify(plan.raw) : null; }, [active?.result, statementIndex]);
  function getAiChatContext(prompt?: string): AssistantPanelContext<AiWorkspaceTarget> | null {
    if (!ai.provider || !active || !currentProject || closing || projects.switching || !projects.ready) return null;
    const snapshot = editor.current?.selectionSnapshot();
    const matches = snapshot?.sessionId === active.id && snapshot.document === active.sql;
    if (prompt !== undefined && !matches) throw new Error('The query selection is still changing. Try sending again.');
    const target = captureAssistantTarget(active.id, active.sql, matches ? snapshot : undefined);
    const currentSql = target.document.slice(target.from, target.to);
    return {
      scopeKey: aiScopeKey, preview: prompt === undefined, hasDataSource: !!selectedSourceId, availableTableCount: selectedMetadata?.tables.length ?? 0, projectName, sourceName: selectedConnectionConfig?.name || 'No data source', schemaTargetLabel: selectedConnectionConfig ? schemaTargetLabel : undefined, documentName: active.name,
      target: { target, projectId: currentProject.id, sourceId: selectedSourceId, sourceIdentity: aiSourceIdentity, schemaName: active.schemaName ?? null },
      request: { ...(prompt === undefined ? { tables: [], foreignKeys: [], connectionId: aiChatConnectionId } : aiSchemaContext(currentSql, selectedMetadata, aiChatConnectionId, prompt)), searchPath: active.schemaName ? [active.schemaName] : [], currentSql, selectedSql: target.from !== 0 || target.to !== target.document.length },
      errorContext: redactAssistantError(active.error), planContext: aiPlanContext,
    };
  }
  const aiChatContext = useMemo(() => getAiChatContext(), [aiScopeKey, active?.sql, active?.error, active?.result, statementIndex, selectedMetadata, aiChatConnectionId, cursor, closing, projects.switching, projects.ready]);
  async function prepareAiChatContext(snapshot: AssistantPanelContext<AiWorkspaceTarget>, isCurrent: () => boolean) {
    const generation = projectGeneration.current;
    const owner = snapshot.target;
    const current = () => isCurrent() && generation === projectGeneration.current && !closingRef.current && !aiTargetError(owner);
    if (!current()) throw new Error('The AI context changed before connecting. Send your message again.');
    if (!owner.sourceId || snapshot.request.connectionId) return { context: snapshot };
    const source = profilesRef.current.find(profile => profile.id === owner.sourceId);
    if (!source) throw new Error('Choose an available data source before asking about its schema.');
    if (sourceSettingsBlocked(source)) throw new Error('Review this data source’s imported SSH settings in Data Sources before sending. Your message is retained.');
    if (!await ensureCredentials(source)) throw new Error('Saved credentials could not be loaded. Check Keychain access or connect this data source, then send again.');
    if (!current()) throw new Error('The AI context changed while loading credentials. Send your message again.');
    const sessionId = crypto.randomUUID();
    const temporary = sessionApi(sessionId);
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      const result = await closeDatabaseSession(sessionId);
      if (!result.ok && generation === projectGeneration.current) {
        databaseSessions.current.set(sessionId, new SessionController(sessionId, temporary));
        aiSessionCleanup.current.set(sessionId, 3);
        setSessionCleanupRevision(value => value + 1);
      }
    };
    try {
      const nextConfig = sourceConfig(source, owner.schemaName);
      const response = await temporary.connect(nextConfig);
      if (!response.ok) throw new Error(`Could not read this data source’s schema. ${connectionErrorText(response.error, nextConfig)} Check Data Sources, then send again.`);
      if (!current()) throw new Error('The AI context changed while connecting. Send your message again.');
      return { context: { ...snapshot, request: { ...snapshot.request, connectionId: response.value.sessionId } }, release };
    } catch (error) {
      await release();
      throw error;
    }
  }
  function aiTargetError(owner: AiWorkspaceTarget): string | undefined {
    if (owner.projectId !== currentProject?.id) return 'The original project changed. Return to it before using this proposal.';
    const source = profilesRef.current.find(item => item.id === owner.sourceId);
    if (owner.sourceId && (!source || sessionIdentity(source.config) !== owner.sourceIdentity)) return 'The original data source changed. Generate a new proposal.';
  }
  function applyAiChat(owner: AiWorkspaceTarget, sql: string): string | undefined {
    const error = aiTargetError(owner); if (error) return error;
    const tab = tabsRef.current.find(item => item.id === owner.target.tabId);
    if (!tab || tab.definition || tab.id !== currentId.current || (tab.dataSourceId ?? null) !== owner.sourceId || (tab.schemaName ?? null) !== owner.schemaName) return 'Return to the original query console to apply this proposal, or open it in a new console.';
    if (closingRef.current || projects.lockedRef.current || externalDialog || running || gridBusy) return 'Wait for the current operation to finish before applying this proposal.';
    try { replaceAssistantTarget(owner.target, tab.id, tab.sql, sql); }
    catch (error) { return error instanceof Error ? error.message : 'The original SQL changed. Generate a new proposal.'; }
    editor.current?.selectRange(owner.target.from, owner.target.to); editor.current?.insert(sql); editor.current?.focus();
  }
  function openAiConsole(owner: AiWorkspaceTarget, sql: string): string | undefined {
    const error = aiTargetError(owner); if (error) return error;
    if (!addTab(sql, owner.sourceId, owner.schemaName)) return 'The workspace is busy. Try opening this proposal again.';
  }
  function revealAiReference(owner: AiWorkspaceTarget, reference: AssistantReference) {
    const origin = navigationOrigin();
    if (!origin?.sourceId || !navigationOwnerCurrent(origin) || aiTargetError(owner) || origin.sourceId !== owner.sourceId ||
        origin.tabId !== owner.target.tabId || origin.schemaName !== owner.schemaName || projects.lockedRef.current) {
      setStatusError('Return to the original console and data source to open this reference.');
      return;
    }
    const symbol = definitionSymbol(reference, selectedMetadata);
    if (!selectedMetadata?.catalog?.stale && symbol.tableInfo && (reference.kind === 'table' || symbol.columnInfo)) {
      navigateSymbol(symbol, true);
    } else {
      invalidateCatalog();
      void loadCatalog({ kind: 'definition', owner: origin, symbol });
    }
  }
  async function cancelInlineRequests() { await Promise.all([...aiInlineRequests.current].map(id => api.cancelAssistant(id))); }
  const inlineRoute = ai.inlineProvider.kind === 'local' ? 'on this Mac' : 'cloud endpoint';
  const inlineSetupLabel = ai.choice === 'local' || ai.choice === 'cloud' ? 'Set up AI' : 'Set up local AI';
  const inlineStatusLabel = !ai.inlineEnabled ? 'AI paused' : !ai.inlineReady ? inlineSetupLabel : {
    idle: 'AI ready', thinking: 'AI completing…', suggestion: 'Tab to accept', error: 'AI unavailable',
  }[aiInlineStatus.state];
  const inlineStatusHint = !ai.inlineEnabled ? 'Automatic AI suggestions paused. Open AI settings.' : !ai.inlineReady ? ai.inlineUnavailable
    : `Automatic SQL suggestions · ${inlineRoute} · Tab accepts · Escape dismisses. Open AI settings.`;
  const inlineCompletion: InlineCompletionConfig = {
    enabled: ai.inlineEnabled && ai.inlineReady && !aiChatBusy && !externalDialog && !closing && projects.ready && !projects.switching && !running && !connecting && !refreshing && !gridBusy && !active?.definition,
    scopeKey: JSON.stringify([aiScopeKey, aiConnectionId, aiMetadataRevision, ai.inlineEnabled, ai.inlineProvider, ai.inlineProvider.kind === 'cloud' ? ai.cloud?.revision : null]),
    request: async (document, caret, requestId) => {
      const request = aiInlineRequest(document, caret, selectedMetadata, aiConnectionId);
      if (!request) return null;
      aiInlineRequests.current.add(requestId);
      try {
        const response = await api.aiInline(requestId, ai.inlineProvider, request);
        if (!response.ok) throw new Error(response.error.message);
        return response.value.skipped ? null : response.value.text;
      } finally { aiInlineRequests.current.delete(requestId); }
    },
    cancel: id => api.cancelAssistant(id),
    onStatus: (state, message) => setAiInlineStatus(previous => previous.state === state && previous.message === message ? previous : { state, message }),
  };

  function closeAssistant() {
    setAssistantContext(null);
    requestAnimationFrame(() => { if (assistantReturnFocus.current?.isConnected) assistantReturnFocus.current.focus(); else editor.current?.focus(); });
  }

  useEffect(() => {
    if (!assistantContext || assistantContext.generation !== projectGeneration.current) return;
    const source = profiles.find(profile => profile.id === assistantContext.sourceId);
    if (!connection || profileId !== assistantContext.sourceId || !validSessionSource || !source || sessionIdentity(source.config) !== assistantContext.sourceIdentity) {
      if (assistantContext.connectionId) setAssistantContext(previous => previous === assistantContext ? { ...previous, connectionId: null } : previous);
      return;
    }
    if (!metadata || metadata.catalog && !metadata.catalog.complete) return;
    if (assistantContext.connectionId === connection.sessionId && assistantContext.schema === metadata) return;
    setAssistantContext(previous => previous === assistantContext ? { ...previous, connectionId: connection.sessionId, schema: metadata } : previous);
  }, [assistantContext, connection, metadata, profileId, profiles, validSessionSource]);

  async function connectAssistantSource(supplied?: ConnectionConfig): Promise<Reply<void>> {
    const previous = assistantContextRef.current;
    const source = profilesRef.current.find(profile => profile.id === previous?.sourceId);
    const context = supplied && previous && source && sessionIdentity(supplied) === sessionIdentity(source.config) ? { ...previous, sourceIdentity: sessionIdentity(source.config), sourceName: source.config.name, connectionId: null, schema: null } : previous;
    const current = () => context && assistantContextRef.current?.sourceId === context.sourceId && assistantContextRef.current?.generation === context.generation && projectGeneration.current === context.generation && profilesRef.current.some(profile => profile.id === source?.id && sessionIdentity(profile.config) === context.sourceIdentity);
    if (!context || !source || !current()) return { ok: false, error: { message: 'The data source or project changed. Reopen the assistant in the intended source.' } };
    if (context !== previous) { assistantContextRef.current = context; setAssistantContext(context); }
    if (executionOperation.current || running || refreshing || projects.switching || !projects.ready) return { ok: false, error: { message: 'Wait for the current database operation to finish, then connect again.' } };
    if (sourceSettingsBlocked(source)) { reviewSourceSettings(source, { sourceId: source.id, kind: 'assistant' }); return { ok: false, error: { message: 'Review this data source’s imported SSH settings before connecting. Your request is retained.' } }; }
    executionOperation.current = true;
    try {
      if (!supplied && !await ensureCredentials(source)) return { ok: false, error: { message: 'Saved credentials could not be loaded. Check macOS Keychain access and try connecting again.' } };
      if (!current()) return { ok: false, error: { message: 'The assistant context changed before connecting.' } };
      const nextConfig = supplied ? { ...supplied, searchPath: context.schemaName ? quoteIdentifier(context.schemaName) : supplied.searchPath } : sourceConfig(source, context.schemaName);
      if (profileIdRef.current === source.id && sessionTarget.current === sessionIdentity(nextConfig)) {
        await refreshSchema(source.id, true);
        return lastSchemaFailure.current ? { ok: false, error: lastSchemaFailure.current } : { ok: true, value: undefined };
      }
      if (!await connect(nextConfig, source.id, true)) {
        const error = lastConnectFailure.current ?? { message: 'Commit, roll back, or revert pending changes before changing connections.' };
        if (lastConnectFailure.current) navigationFailure(error, source, 'assistant');
        return { ok: false, error };
      }
      if (!current()) return { ok: false, error: { message: 'The assistant context changed while connecting.' } };
      if (databaseSession.metadata?.catalog && !databaseSession.metadata.catalog.complete) await refreshSchema(source.id, true);
      if (lastSchemaFailure.current) return { ok: false, error: lastSchemaFailure.current };
      return { ok: true, value: undefined };
    } finally { finishExecutionOperation(); }
  }

  function replaceSuggestedQuery(sql: string): string | undefined {
    const context = assistantContextRef.current;
    if (!context?.target || context.generation !== projectGeneration.current || context.projectId !== currentProject?.id) return 'The original project changed. Reopen the assistant.';
    const tab = tabsRef.current.find(item => item.id === context.target?.tabId);
    const source = profilesRef.current.find(item => item.id === context.sourceId);
    if (!tab || tab.definition || tab.id !== currentId.current || tab.dataSourceId !== context.sourceId || (tab.schemaName ?? null) !== context.schemaName || context.sourceId && (!source || sessionIdentity(source.config) !== context.sourceIdentity)) return 'The original console or data source changed. Open the suggestion in a new console.';
    try { replaceAssistantTarget(context.target, tab.id, tab.sql, sql); }
    catch (error) { return error instanceof Error ? error.message : 'The SQL document changed. Generate a new suggestion.'; }
    editor.current?.selectRange(context.target.from, context.target.to);
    editor.current?.insert(sql);
    closeAssistant();
  }

  function applySuggestedQuery(sql: string): string | undefined {
    if (!assistantContext || assistantContext.generation !== projectGeneration.current || assistantContext.projectId !== currentProject?.id) return 'The project changed. Reopen the assistant in the intended project.';
    const source = profiles.find(profile => profile.id === assistantContext.sourceId);
    if (assistantContext.sourceId && (!source || sessionIdentity(source.config) !== assistantContext.sourceIdentity)) return 'The data source changed. Reopen the assistant before using this suggestion.';
    if (!addTab(sql, assistantContext.sourceId, assistantContext.schemaName)) return 'The workspace is busy. Try opening the suggestion again.';
    setAssistantContext(null);
    requestAnimationFrame(() => editor.current?.focus());
  }

  useEffect(() => {
    const onHistoryKey = (event: KeyboardEvent) => {
      if (!(event.target instanceof Node) || !workbench.current?.contains(event.target)) return;
      if (event.target instanceof Element && event.target.closest('.claude-panel-slot .xterm')) return;
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && !(event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'y')) return;
      const id = key === 'y' || event.shiftKey ? 'edit.redo' : 'edit.undo';
      event.preventDefault(); event.stopPropagation();
      const time = performance.now();
      if (lastShortcut.current.source === 'native' && lastShortcut.current.id === id && time - lastShortcut.current.time < 150) return;
      lastShortcut.current = { id, time, source: 'keyboard' };
      commandHandler.current(id);
    };
    document.addEventListener('keydown', onHistoryKey, true);
    return () => document.removeEventListener('keydown', onHistoryKey, true);
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.target instanceof Element && event.target.closest('.claude-panel-slot .xterm')) return;
      const popup = !!document.querySelector('[role="menu"], [role="dialog"], .shortcut-popover');
      if (event.key === 'Escape') {
        if ((event.target as HTMLElement)?.closest('.assistant-chat')) return;
        if (document.querySelector('.sql-symbol-popup, .find-usages-popup, .definition-loading')) {
          setSymbolPopup(null); setUsagesPopup(null); invalidateCatalog();
          const interaction = navigationInteraction.current;
          const tabId = currentId.current;
          requestAnimationFrame(() => { if (interaction === navigationInteraction.current && tabId === currentId.current) editor.current?.focus(); });
        }
        setHelp(false); setAbout(false); setFindAction(false); setGotoPosition(null); setContextMenu(null); setSourceMenu(false); setResultMenu(null);
        if (gotoPosition !== null) requestAnimationFrame(() => editor.current?.focus());
        if (unsavedTab && !fileBusy) { setUnsavedTab(null); setPendingClose([]); }
        if (!popup && !modal && !projectDialog) editor.current?.focus();
        return;
      }
      if (modal || sourceCredentials || renameDialog || projectDialog || unsavedTab || closingRef.current || projects.lockedRef.current || !projects.ready || popup) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      let id = '';
      if (mod && !event.shiftKey && !event.altKey && key === ',') id = 'app.preferences';
      else if (mod && event.shiftKey && key === 'a') id = 'navigate.findAction';
      else if (mod && event.shiftKey && key === 't') id = 'file.reopenTab';
      else if (mod && event.altKey && (key === 'l' || event.code === 'KeyL')) id = 'code.format';
      else if (mod && !event.altKey && !event.shiftKey && key === 'l') id = 'navigate.gotoLine';
      else if (event.altKey && key === 'f7') id = 'navigate.findUsages';
      else if (mod && !event.altKey && (key === '[' || key === ']')) id = key === '[' ? 'navigate.back' : 'navigate.forward';
      else if (mod && !event.altKey && !event.shiftKey && (key === 'b' || event.code === 'KeyB')) id = 'navigate.declaration';
      else if (event.altKey && event.shiftKey && !mod && (key === 'b' || event.code === 'KeyB')) id = 'navigate.selectInDatabase';
      else if (!event.altKey && !event.shiftKey && (key === 'f1' && !mod || event.ctrlKey && !event.metaKey && key === 'j')) id = 'code.documentation';
      else if (mod && !event.altKey && (key === '/' || event.code === 'Slash')) id = 'code.toggleComment';
      else if (mod && (key === 'f' || event.code === 'KeyF')) id = event.altKey ? 'edit.replace' : 'edit.find';
      else if (event.ctrlKey && !event.metaKey && !event.altKey && (key === ' ' || event.code === 'Space')) id = event.shiftKey ? 'code.completeSmart' : 'code.complete';
      else if (mod && !event.altKey && key === 'n') id = 'file.newQuery';
      else if (mod && !event.altKey && key === 'o') id = 'file.openSql';
      else if (mod && !event.altKey && key === 's') id = event.shiftKey ? 'file.saveSqlAs' : 'file.saveSql';
      else if ((mod && !event.altKey && key === 'w') || (event.ctrlKey && key === 'f4')) id = 'file.closeTab';
      else if (mod && event.shiftKey && (event.code === 'BracketRight' || event.code === 'BracketLeft')) id = event.code === 'BracketRight' ? 'navigate.nextTab' : 'navigate.previousTab';
      else if (event.ctrlKey && !event.metaKey && !event.altKey && ['arrowleft', 'arrowright'].includes(key)) id = key === 'arrowleft' ? 'navigate.previousTab' : 'navigate.nextTab';
      else if (event.ctrlKey && key === 'tab') id = event.shiftKey ? 'navigate.previousTab' : 'navigate.nextTab';
      else if (event.altKey && !mod && ['arrowleft', 'arrowright'].includes(key)) id = key === 'arrowleft' ? 'navigate.previousTab' : 'navigate.nextTab';
      else if (event.ctrlKey && event.shiftKey && key === 'f12') id = 'view.maximizeEditor';
      else if (mod && key === 'enter') id = event.altKey ? 'run.explain' : event.shiftKey ? 'run.all' : 'run.statement';
      else if (mod && key === '.') id = 'run.cancel';
      else if (mod && event.shiftKey && key === 'r') id = 'tools.refreshSchema';
      else if (mod && !event.altKey && key === '1') id = 'view.database';
      else if (mod && !event.altKey && key === '2') id = 'view.history';
      if (!id || event.defaultPrevented) return;
      event.preventDefault();
      const time = performance.now();
      if (lastShortcut.current.source === 'native' && lastShortcut.current.id === id && time - lastShortcut.current.time < 150) return;
      lastShortcut.current = { id, time, source: 'keyboard' };
      commandHandler.current(id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [projectDialog, renameDialog, sourceCredentials, modal, unsavedTab, gotoPosition, fileBusy, projects.lockedRef, projects.ready]);
  useEffect(() => { const retained = new Set(tabs.flatMap(tab => tab.result?.statements.flatMap((statement, index) => tab.hiddenResults?.includes(index) ? [] : [`${tab.id}:${tab.resultIds?.[index] ?? statement.page?.token ?? statement.edit?.token ?? index}`]) ?? [])); for (const id of gridSessions.current.keys()) if (!retained.has(id)) gridSessions.current.delete(id); }, [tabs]);
  useEffect(() => { const retained = new Set([...tabs, ...closedTabs].map(tab => tab.id)); for (const id of editorStates.current.keys()) if (!retained.has(id)) editorStates.current.delete(id); }, [tabs, closedTabs]);

  function openGettingStartedSource(tab: 'general' | 'import') {
    setGettingStartedOpen(false); setManagerInitialTab(tab); setManagerId(null); setConfig(defaultConnection); setConnectError(''); setSshHostKey(null); setModal(true);
  }
  async function manage(profile?: ImportedSource, preserveError = false) {
    if (sourceMutation.current || closingRef.current) return;
    const chosen = profile ?? profilesRef.current.find(item => item.id === selectedSourceId);
    const generation = projectGeneration.current;
    const request = ++managerRequest.current;
    if (chosen && !await ensureCredentials(chosen)) return;
    if (generation !== projectGeneration.current || request !== managerRequest.current || closingRef.current) return;
    setManagerInitialTab('general'); setManagerId(chosen?.id ?? null);
    setConfig(chosen ? { ...chosen.config, password: passwords.current.get(chosen.id) ?? '', ssh: chosen.config.ssh ? { ...chosen.config.ssh, ...sshSecrets.current.get(chosen.id) } : null } : defaultConnection);
    if (!preserveError) { setConnectError(''); setSshHostKey(null); } setModal(true);
  }
  async function persist(next: ImportedSource[]) {
    const response = await projects.saveProfiles(next);
    if (!response.ok) { setConnectError(response.error.message); return false; }
    profilesRef.current = response.value; setProfiles(response.value); return true;
  }
  function rememberCredentials(source: ImportedSource, secrets: CredentialSecrets) {
    passwords.current.set(source.id, secrets.password);
    sshSecrets.current.set(source.id, { password: secrets.sshPassword, passphrase: secrets.sshPassphrase });
    credentialTargets.current.set(source.id, serverIdentity(source.config));
  }
  async function ensureCredentials(source: ImportedSource) {
    const target = serverIdentity(source.config);
    if (credentialTargets.current.get(source.id) === target) return true;
    const requestKey = `${source.id}:${target}`;
    const pending = credentialLoads.current.get(requestKey);
    if (pending) return pending;
    passwords.current.delete(source.id); sshSecrets.current.delete(source.id); credentialTargets.current.delete(source.id);
    const generation = projectGeneration.current;
    setLoadingCredentials(value => value + 1);
    const request = api.loadCredentials(source.id, source.config).then(response => {
      if (generation !== projectGeneration.current || !profilesRef.current.some(profile => profile.id === source.id && serverIdentity(profile.config) === target)) return false;
      if (!response.ok) { setConnectError(response.error.message); setStatusError(response.error.message); return false; }
      rememberCredentials(source, response.value);
      return true;
    }).finally(() => { if (generation === projectGeneration.current) { credentialLoads.current.delete(requestKey); setLoadingCredentials(value => value - 1); } });
    credentialLoads.current.set(requestKey, request);
    return request;
  }
  async function storeCredentials(source: ImportedSource, secrets: CredentialSecrets) {
    const generation = projectGeneration.current;
    const stored = { password: secrets.password, sshPassword: source.config.ssh?.enabled && source.config.ssh.auth === 'password' ? secrets.sshPassword : '', sshPassphrase: source.config.ssh?.enabled && source.config.ssh.auth === 'key' ? secrets.sshPassphrase : '' };
    const response = await api.saveCredentials(source.id, source.config, stored);
    if (generation !== projectGeneration.current) return false;
    if (!response.ok) { setConnectError(response.error.message); setStatusError(response.error.message); return false; }
    rememberCredentials(source, stored);
    return true;
  }
  async function importProfiles(incoming: ImportedSource[]) {
    const generation = projectGeneration.current;
    const next = new Map(profilesRef.current.map(profile => [profile.id, profile]));
    const merged = incoming.map(profile => {
      const existing = next.get(profile.id);
      return { ...profile, config: { ...profile.config, ssh: profile.sshImportState === 'missing' && existing?.config.ssh ? existing.config.ssh : profile.config.ssh } };
    });
    for (const profile of merged) next.set(profile.id, { ...profile, config: { ...profile.config, password: '', ssh: profile.config.ssh ? { ...profile.config.ssh, password: '', passphrase: '' } : null } });
    if (!await persist([...next.values()]) || generation !== projectGeneration.current) return false;
    for (const profile of merged) {
      credentialTargets.current.delete(profile.id);
      if (!await ensureCredentials(profile)) return false;
      if ((profile.config.password || profile.config.ssh?.password || profile.config.ssh?.passphrase) && !await storeCredentials(profile, {
        password: profile.config.password || passwords.current.get(profile.id) || '',
        sshPassword: profile.config.ssh?.password || sshSecrets.current.get(profile.id)?.password || '',
        sshPassphrase: profile.config.ssh?.passphrase || sshSecrets.current.get(profile.id)?.passphrase || '',
      })) return false;
    }
    return true;
  }
  async function importDataGripCredentials(ids: string[]) {
    const generation = projectGeneration.current;
    setLoadingCredentials(value => value + 1);
    try {
      const response = await api.importDataGripCredentials(ids);
      if (generation !== projectGeneration.current) return { ok: false as const, error: { message: 'The project changed while importing saved passwords.' } };
      for (const id of ids) {
        passwords.current.delete(id); sshSecrets.current.delete(id); credentialTargets.current.delete(id);
        const source = profilesRef.current.find(profile => profile.id === id);
        if (source && !await ensureCredentials(source)) return { ok: false as const, error: { message: 'Settings were retained, but BirdSQL could not reload passwords from macOS Keychain. Retry importing saved passwords.' } };
      }
      return response;
    } finally { if (generation === projectGeneration.current) setLoadingCredentials(value => value - 1); }
  }
  async function saveProfile(profile: ImportedSource) {
    const original = profilesRef.current.find(source => source.id === profile.id);
    const changedTarget = !!original && serverIdentity(original.config) !== serverIdentity(profile.config);
    const owners = [...databaseSessions.current.entries()].filter(([, state]) => state.profileId === profile.id);
    const generation = projectGeneration.current;
    if (changedTarget) {
      if (owners.some(([, state]) => sessionHasWork(state) || state.busy)) { setConnectError('Commit, roll back, or revert pending changes in every console using this data source first.'); return false; }
      const statuses = await databaseSessionStatuses();
      if (generation !== projectGeneration.current) return false;
      if (!statuses.ok) { setConnectError(errorText(statuses.error)); return false; }
      if (statuses.value.some(status => owners.some(([key]) => key === (status.sessionId ?? '')) && (status.error || status.transaction && status.transaction.state !== 'idle'))) { setConnectError('Finish pending work in every console using this data source before changing its connection settings.'); return false; }
    }
    const clean = { ...profile, config: { ...profile.config, password: '', ssh: profile.config.ssh ? { ...profile.config.ssh, password: '', passphrase: '' } : null } };
    const next = new Map(profilesRef.current.map(source => [source.id, source]));
    next.set(profile.id, clean);
    if (!await persist([...next.values()]) || generation !== projectGeneration.current) return false;
    if (changedTarget) {
      for (const [key, state] of owners) gridResultIds(tabsRef.current, undefined, key).forEach(id => state.releases.current.add(id));
      const affected = new Set(owners.map(([key]) => key));
      publishTabs(items => items.map(tab => affected.has(consoleSessionKey(tab)) ? coldSessionTab(tab, true) : tab));
      setSchemaCache(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== profile.id)));
    }
    if (!await storeCredentials(profile, { password: profile.config.password, sshPassword: profile.config.ssh?.password ?? '', sshPassphrase: profile.config.ssh?.passphrase ?? '' })) return false;
    setManagerId(profile.id);
    return true;
  }
  async function disconnectSourceSessions(id: string) {
    const owners = [...databaseSessions.current.entries()].filter(([, state]) => state.profileId === id && state.connection);
    if (owners.some(([, state]) => sessionHasWork(state) || state.busy)) { setConnectError('Commit, roll back, or revert pending changes in every console using this data source first.'); return false; }
    for (const [key, state] of owners) {
      const response = await sessionApi(key || null).disconnect();
      if (!response.ok) { setConnectError(errorText(response.error)); return false; }
      state.connection = null; state.tunnel = null; state.metadata = null; state.profileId = null; state.profileIdRef.current = null; state.target.current = null; state.releases.current.clear();
      publishTabs(items => items.map(tab => consoleSessionKey(tab) === key ? coldSessionTab(tab, true) : tab));
    }
    return true;
  }
  async function removeProfile(id: string) {
    if (!await disconnectSourceSessions(id)) return false;
    const source = profilesRef.current.find(profile => profile.id === id);
    if (!source || !await ensureCredentials(source)) return false;
    const remembered = { password: passwords.current.get(id) ?? '', sshPassword: sshSecrets.current.get(id)?.password ?? '', sshPassphrase: sshSecrets.current.get(id)?.passphrase ?? '' };
    const deleted = await api.deleteCredentials(id);
    if (!deleted.ok) { setConnectError(deleted.error.message); return false; }
    const saved = await persist(profilesRef.current.filter(profile => profile.id !== id));
    if (!saved) { await storeCredentials(source, remembered); return false; }
    if (saved) { setSchemaCache(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id))); passwords.current.delete(id); sshSecrets.current.delete(id); credentialTargets.current.delete(id); setTabs(previous => previous.map(tab => tab.dataSourceId === id ? { ...tab, dataSourceId: null, schemaName: null } : tab)); }
    return saved;
  }
  function focusPaneControl(selector: string) {
    const previousFocus = document.activeElement;
    requestAnimationFrame(() => {
      if (document.activeElement === previousFocus || document.activeElement === document.body) {
        workbench.current?.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
      }
    });
  }
  function hideExplorer() {
    setSidebarVisible(false);
    focusPaneControl('.explorer-toggle');
  }
  function hideRightPane() {
    setRightPanel(null);
    focusPaneControl(rightPanel === 'ai' ? '.ai-chat-toggle' : '.right-pane-controls .action-menu > button');
  }
  function revealSidebar(kind: 'database' | 'history', toggle = false) {
    const fits = sidebarFits(window.innerWidth);
    const visible = !toggle || sidebar !== kind || !sidebarVisible || !fits;
    if (visible && !fits) setRightPanel(null);
    setSidebar(kind); setSidebarVisible(visible);
  }
  function resize(event: React.PointerEvent<HTMLElement>, axis: 'sidebar' | 'editor' | 'services' | 'ai') {
    const element = event.currentTarget;
    element.setPointerCapture(event.pointerId);
    const bounds = element.parentElement!.getBoundingClientRect();
    const move = (pointer: PointerEvent) => {
      if (axis === 'ai') setAiPanelWidth(Math.max(280, Math.min(520, bounds.right - pointer.clientX)));
      else if (axis === 'sidebar') setSidebarWidth(Math.max(210, Math.min(520, pointer.clientX - bounds.left)));
      else if (axis === 'services') setServicesWidth(Math.max(160, Math.min(400, pointer.clientX - bounds.left)));
      else setEditorHeight(Math.max(22, Math.min(75, (pointer.clientY - bounds.top) / Math.max(1, bounds.height) * 100)));
    };
    const stop = () => { element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', stop); element.removeEventListener('pointercancel', stop); };
    element.addEventListener('pointermove', move); element.addEventListener('pointerup', stop); element.addEventListener('pointercancel', stop);
  }

  function cacheSchema(id: string | null, schema: SchemaInfo, expectedTarget?: string) {
    const source = profilesRef.current.find(profile => profile.id === id);
    if (source && (!expectedTarget || sessionIdentity(source.config) === expectedTarget)) {
      catalogVersions.current.set(source.id, (catalogVersions.current.get(source.id) ?? 0) + 1);
      setCatalogErrors(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !key.startsWith(`${source.id}:`))));
      setSchemaCache(previous => { const next = { ...previous, [source.id]: { target: sessionIdentity(source.config), schema } }; schemaCacheRef.current = next; return next; });
    }
  }
  async function loadCatalogDetails(sourceId: string, request: CatalogLoadRequest, force = false) {
    if (request.mode !== 'details' || closingRef.current || projects.switching || !projects.ready) return;
    const source = profilesRef.current.find(profile => profile.id === sourceId);
    const cached = schemaCacheRef.current[sourceId];
    if (!source || sourceSettingsBlocked(source) || !matchesSessionIdentity(cached?.target, source.config) || cached.schema.catalog?.stale) return;
    const target = sessionIdentity(source.config);
    const version = (catalogVersions.current.get(sourceId) ?? 0) + (force ? 1 : 0);
    if (force) catalogVersions.current.set(sourceId, version);
    const generation = projectGeneration.current;
    const key = `${sourceId}:${version}:${JSON.stringify(request)}`;
    if (catalogErrors[key] && !force) return;
    if (force) setCatalogErrors(previous => Object.fromEntries(Object.entries(previous).filter(([failed]) => failed !== key)));
    await catalogRequests.current.enqueue(sourceId, `${target}:${version}`, request, async active => {
      const validOwner = () => generation === projectGeneration.current && version === (catalogVersions.current.get(sourceId) ?? 0) && !schemaCacheRef.current[sourceId]?.schema.catalog?.stale && profilesRef.current.some(profile => profile.id === sourceId && !sourceSettingsBlocked(profile) && sessionIdentity(profile.config) === target);
      const current = () => active() && validOwner();
      if (!current()) return;
      const latest = schemaCacheRef.current[sourceId]?.schema;
      const missing = force ? request : latest && missingCatalogDetails(latest, request.tables, request.schemas);
      if (!missing) return;
      setCatalogLoading(previous => ({ ...previous, [key]: { sourceId, request: missing } }));
      try {
        if (!await ensureCredentials(source) || !current()) return;
        const response = await api.introspectSource(sourceConfig(source), missing);
        if (!current()) return;
        if (!response.ok) { setCatalogErrors(previous => ({ ...previous, [key]: response.error.message })); return; }
        setSchemaCache(previous => {
          const existing = previous[sourceId];
          if (!existing || existing.target !== target || !validOwner()) return previous;
          const next = { ...previous, [sourceId]: { ...existing, schema: mergeCatalogDetails(existing.schema, response.value) } }; schemaCacheRef.current = next; return next;
        });
        for (const owner of databaseSessions.current.values()) if (owner.profileId === sourceId && owner.metadata && owner.target.current && serverIdentity(JSON.parse(owner.target.current) as ConnectionConfig) === serverIdentity(source.config)) owner.set('metadata', mergeCatalogDetails(owner.metadata, response.value));
      } catch { if (current()) setCatalogErrors(previous => ({ ...previous, [key]: 'Database details could not be loaded. Refresh this data source to retry.' })); }
      finally { if (generation === projectGeneration.current) setCatalogLoading(previous => Object.fromEntries(Object.entries(previous).filter(([pending]) => pending !== key))); }
    });
  }
  useEffect(() => {
    if (!active || !selectedSourceId || !selectedMetadata?.catalog || selectedMetadata.catalog.complete || closing || !projects.ready) return;
    const timer = setTimeout(() => { const request = catalogForSql(active.sql, selectedMetadata); if (request) void loadCatalogDetails(selectedSourceId, request); }, 180);
    return () => clearTimeout(timer);
  }, [active?.sql, active?.id, selectedSourceId, selectedMetadata, closing, projects.ready]);
  function sourceConfig(source: ImportedSource, schemaName?: string | null): ConnectionConfig {
    return { ...source.config, password: passwords.current.get(source.id) ?? '', searchPath: consoleSearchPath(source.config, schemaName), ssh: source.config.ssh ? { ...source.config.ssh, ...sshSecrets.current.get(source.id) } : null };
  }
  async function refreshSchema(id = profileId, complete = false) {
    const source = profilesRef.current.find(profile => profile.id === id);
    const liveTarget = sessionTarget.current ? JSON.parse(sessionTarget.current) as ConnectionConfig : null;
    const target = source && liveTarget && serverIdentity(source.config) === serverIdentity(liveTarget) ? sessionIdentity(source.config) : undefined;
    setRefreshing(true); setStatusError(''); lastSchemaFailure.current = null;
    try {
      const response = await databaseApi.schema({ mode: complete ? 'full' : 'summary' });
      if (response.ok) { setMetadata(response.value); if (target) cacheSchema(id, response.value, target); }
      else { lastSchemaFailure.current = response.error; setStatusError(response.error.message); }
    } catch { lastSchemaFailure.current = { message: 'Could not reach the database service. Try reconnecting.' }; setStatusError(lastSchemaFailure.current.message); }
    finally { setRefreshing(false); }
  }

  function navigationFailure(error: AppError, source: ImportedSource, kind: SourceRequest['kind'], table?: TableInfo) {
    const message = connectionErrorText(error, sourceConfig(source));
    setStatusError(message); setSourceErrors(previous => ({ ...previous, [source.id]: message }));
    if (error.code === '28P01' && !source.config.credentialSources?.databasePassword) { setModal(false); pendingSourceRequest.current = null; setSourceCredentials({ sourceId: source.id, kind, table, error: message }); return; }
    if (error.code === 'CREDENTIAL_PROVIDER' || error.code === '28P01' || error.code === 'SSH_AUTH_FAILED' || error.code === 'SSH_HOST_KEY_UNKNOWN') {
      setSourceCredentials(null);
      pendingSourceRequest.current = { sourceId: source.id, kind, table };
      void manage(source, true);
      setConnectError(message);
      if (error.code === 'SSH_HOST_KEY_UNKNOWN' && error.detail && /^SHA256:[A-Za-z0-9+/]+={0,2}$/.test(error.detail) && source.config.ssh?.enabled) setSshHostKey({ host: source.config.ssh.host, port: source.config.ssh.port, fingerprint: error.detail });
    }
  }
  function sourceSettingsBlocked(source: ImportedSource) {
    return source.sshImportState === 'unresolved' || source.warnings.some(warning => warning.startsWith('Blocking:'));
  }
  function reviewSourceSettings(source: ImportedSource, request?: SourceRequest) {
    const message = source.warnings.find(warning => warning.startsWith('Blocking:'))?.replace(/^Blocking:\s*/, '') ?? 'The imported SSH configuration could not be resolved. Review this data source before connecting.';
    setStatusError(message); setConnectError(message); setSourceErrors(previous => ({ ...previous, [source.id]: message }));
    if (request) pendingSourceRequest.current = request;
    void manage(source, true);
  }
  async function introspectSource(id: string, force = false, supplied?: ConnectionConfig) {
    const source = profilesRef.current.find(profile => profile.id === id);
    if (!source || sourceLoads.current.has(id) || projects.switching || closingRef.current || !projects.ready) return false;
    if ([...databaseSessions.current.values()].some(owner => owner.profileId === id && owner.catalogDirty)) return false;
    if (!force && sourceMetadata[id] && !sourceMetadata[id].catalog?.stale) return true;
    if (sourceSettingsBlocked(source)) { reviewSourceSettings(source, { sourceId: id, kind: 'introspect' }); return false; }
    const generation = projectGeneration.current;
    sourceLoads.current.add(id); setLoadingSources([...sourceLoads.current]); setSourceErrors(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id))); setStatusError('');
    try {
      if (!supplied && !await ensureCredentials(source)) return false;
      const response = await api.introspectSource(supplied ?? sourceConfig(source), { mode: 'summary' });
      if (generation !== projectGeneration.current || !profilesRef.current.some(profile => profile.id === id && sessionIdentity(profile.config) === sessionIdentity(source.config))) return false;
      if (!response.ok) { navigationFailure(response.error, source, 'introspect'); return false; }
      cacheSchema(id, response.value, sessionIdentity(source.config));
      const live = sessionTarget.current ? JSON.parse(sessionTarget.current) as ConnectionConfig : null;
      if (profileIdRef.current === id && live && serverIdentity(live) === serverIdentity(source.config)) setMetadata(previous => ({ ...response.value, searchPath: previous?.searchPath ?? response.value.searchPath }));
      setStatusError(''); return true;
    } finally {
      if (generation === projectGeneration.current) { sourceLoads.current.delete(id); setLoadingSources([...sourceLoads.current]); }
    }
  }
  async function duplicateSource(id: string) {
    const source = profilesRef.current.find(profile => profile.id === id);
    if (!source || sourceMutation.current) return;
    const generation = projectGeneration.current;
    sourceMutation.current = true; setSourceSaving(true);
    try {
    if (!await ensureCredentials(source) || generation !== projectGeneration.current) return;
    const duplicate = { ...source, id: `local:${crypto.randomUUID()}`, sourceId: null, config: { ...source.config, name: `${Array.from(source.config.name).slice(0, 115).join('')} copy` } };
    if (!await persist([...profilesRef.current, duplicate])) { setStatusError('The data source could not be duplicated.'); return; }
    if (generation !== projectGeneration.current) return;
    if (!await storeCredentials(duplicate, { password: passwords.current.get(id) ?? '', sshPassword: sshSecrets.current.get(id)?.password ?? '', sshPassphrase: sshSecrets.current.get(id)?.passphrase ?? '' })) return;
    const cached = schemaCache[id];
    if (matchesSessionIdentity(cached?.target, source.config)) setSchemaCache(previous => ({ ...previous, [duplicate.id]: cached }));
    } finally { sourceMutation.current = false; setSourceSaving(false); }
  }
  async function refreshObject(table: TableInfo, id: string, supplied?: ConnectionConfig) {
    if (schemaCacheRef.current[id]?.schema.catalog) { await loadCatalogDetails(id, { mode: 'details', tables: [{ schema: table.schema, name: table.name }], schemas: [] }, true); return true; }
    const source = profilesRef.current.find(profile => profile.id === id);
    if (!source || sourceLoads.current.has(id) || projects.switching || closingRef.current || !projects.ready) return false;
    if (sourceSettingsBlocked(source)) { reviewSourceSettings(source, { sourceId: id, kind: 'object', table }); return false; }
    const generation = projectGeneration.current;
    sourceLoads.current.add(id); setLoadingSources([...sourceLoads.current]);
    try {
      if (!supplied && !await ensureCredentials(source)) return false;
      const response = await api.introspectTable(supplied ?? sourceConfig(source), table.schema, table.name);
      if (generation !== projectGeneration.current || !profilesRef.current.some(profile => profile.id === id && sessionIdentity(profile.config) === sessionIdentity(source.config))) return false;
      if (!response.ok) { navigationFailure(response.error, source, 'object', table); return false; }
      setSchemaCache(previous => {
        const cached = previous[id];
        if (!cached || !matchesSessionIdentity(cached.target, source.config)) return previous;
        const tables = cached.schema.tables.filter(item => item.schema !== table.schema || item.name !== table.name);
        if (response.value) tables.push(response.value);
        return { ...previous, [id]: { ...cached, schema: { ...cached.schema, tables } } };
      });
      const live = sessionTarget.current ? JSON.parse(sessionTarget.current) as ConnectionConfig : null;
      if (profileIdRef.current === id && live && serverIdentity(live) === serverIdentity(source.config)) setMetadata(previous => previous ? { ...previous, tables: [...previous.tables.filter(item => item.schema !== table.schema || item.name !== table.name), ...(response.value ? [response.value] : [])] } : previous);
      setSourceErrors(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id))); setStatusError(''); return true;
    } finally { if (generation === projectGeneration.current) { sourceLoads.current.delete(id); setLoadingSources([...sourceLoads.current]); } }
  }
  async function connectSource(id: string, supplied?: ConnectionConfig) {
    const source = profilesRef.current.find(profile => profile.id === id);
    if (!source || executionOperation.current || running || refreshing) return false;
    if (sourceSettingsBlocked(source)) { reviewSourceSettings(source, { sourceId: id, kind: 'connect' }); return false; }
    executionOperation.current = true;
    try {
      if (!supplied && !await ensureCredentials(source)) return false;
      const nextConfig = supplied ?? sourceConfig(source);
      const success = await connect(nextConfig, id);
      if (!success) {
        const failure = lastConnectFailure.current;
        if (failure) navigationFailure(failure, source, 'connect');
        else setStatusError('Commit, roll back, or revert pending changes before changing connections.');
      }
      return success;
    } finally { finishExecutionOperation(); }
  }
  async function connect(nextConfig: ConnectionConfig, id: string | null, preserveRows = false) {
    lastConnectFailure.current = null;
    if (!gridOperation.current && transactionRef.current.state !== 'idle') await syncTransaction();
    if (gridDrafts.current.size || transactionRef.current.state !== 'idle' || gridOperation.current) { setConnectError('Commit, roll back, or revert pending changes before changing connections.'); return false; }
    setConnecting(true); setConnectError(''); setSshHostKey(null);
    try {
      const response = await databaseApi.connect(nextConfig);
      if (!response.ok) {
        lastConnectFailure.current = response.error;
        setConnectError(connectionErrorText(response.error, nextConfig));
        if (response.error.code === 'SSH_HOST_KEY_UNKNOWN' && response.error.detail && /^SHA256:[A-Za-z0-9+/]+={0,2}$/.test(response.error.detail) && nextConfig.ssh?.enabled) setSshHostKey({ host: nextConfig.ssh.host, port: nextConfig.ssh.port, fingerprint: response.error.detail });
        return false;
      }
      databaseSession.catalogDirty = false; gridReleases.current.clear(); sessionTarget.current = sessionIdentity(nextConfig); profileIdRef.current = id;
      setConnection(response.value); setTunnel(nextConfig.ssh?.enabled ? `${nextConfig.ssh.user}@${nextConfig.ssh.host}:${nextConfig.ssh.port}` : null); setProfileId(id); setMetadata(null); setModal(false);
      setConfig({ ...nextConfig, password: '', ssh: nextConfig.ssh ? { ...nextConfig.ssh, password: '', passphrase: '' } : null });
      publishTabs(items => clearSessionResults(items, preserveRows));
      await refreshSchema(id);
      await syncTransaction();
      return true;
    } catch { lastConnectFailure.current = { message: 'Could not reach the database service. Restart BirdSQL and try again.' }; setConnectError(lastConnectFailure.current.message); return false; }
    finally { setConnecting(false); }
  }

  async function disconnect(reportConnectionError = false, preserveRows = false) {
    if (!gridOperation.current && transactionRef.current.state !== 'idle') await syncTransaction();
    if (gridDrafts.current.size || transactionRef.current.state !== 'idle' || gridOperation.current) { const message = 'Commit, roll back, or revert pending changes before disconnecting.'; setStatusError(message); if (reportConnectionError) setConnectError(message); return false; }
    const response = await databaseApi.disconnect();
    if (!response.ok) { setStatusError(response.error.message); if (reportConnectionError) setConnectError(response.error.message); return false; }
    sessionTarget.current = null; gridReleases.current.clear(); profileIdRef.current = null;
    setConnection(null); setTunnel(null); setProfileId(null); setMetadata(null); setStatusError('');
    transactionRef.current = idleTransaction; setTransaction(idleTransaction); gridDrafts.current.clear();
    publishTabs(items => clearSessionResults(items, preserveRows));
    return true;
  }

  function errorText(error: AppError) {
    return [error.message, error.code ? `(${error.code})` : null, error.detail, error.hint].filter(Boolean).join(' ');
  }
  function applyTransaction(status: TransactionStatus) {
    const interrupted = transactionRef.current.state !== 'idle';
    transactionRef.current = status; setTransaction(status);
    if (status.connectionLost) {
      sessionTarget.current = null; gridReleases.current.clear(); profileIdRef.current = null;
      setConnection(null); setTunnel(null); setProfileId(null); setMetadata(null);
      setTabs(previous => previous.map(tab => consoleSessionKey(tab) !== databaseSessionId ? tab : ({ ...tab, transactionInterrupted: tab.transactionInterrupted || interrupted, recoveredEdits: [...(tab.recoveredEdits ?? []), ...(tab.result?.statements.flatMap((result, index) => { const draft = result.edit && gridDrafts.current.get(result.edit.token); const recovered = draft ? recoverGridEdits(result, draft, tab.resultSqls?.[index] ?? tab.resultSql ?? tab.sql) : null; return recovered ? [recovered] : []; }) ?? [])], result: tab.result ? { ...tab.result, statements: tab.result.statements.map(result => ({ ...result, edit: null, page: null, exportToken: null, exportUnavailableReason: 'This result belongs to a previous connection.', readOnlyReason: 'The connection was lost. Reconnect and rerun the query before editing.' })) } : null })));
      setStatusError('The database connection was lost. Revert remaining local edits before reconnecting. If the connection was lost during Commit, verify the saved rows after reconnecting.');
    }
  }
  async function syncTransaction() {
    const response = await databaseApi.transactionStatus();
    if (response.ok && response.value) applyTransaction(response.value);
    return response;
  }
  function gridResultId(tab: Tab, index: number) {
    const id = tab.resultIds?.[index] ?? tab.result?.statements[index]?.edit?.resultId;
    return id && !id.startsWith('local:') ? id : null;
  }
  function gridResultIds(items: Tab[], executingId?: string, owner = databaseSessionId) {
    return [...new Set(items.filter(tab => consoleSessionKey(tab) === owner).flatMap(tab => tab.result?.statements.flatMap((_, index) => {
      if (tab.hiddenResults?.includes(index) || (tab.id === executingId && !tab.pinnedResults?.includes(index) && !tab.resultTitles?.[index])) return [];
      const id = gridResultId(tab, index);
      return id ? [id] : [];
    }) ?? []))];
  }
  function manageGridResults(retain: string[] = []): Promise<Reply<void>> {
    const generation = projectGeneration.current;
    return databaseSession.manageResults(retain, () => generation === projectGeneration.current);
  }
  function releaseGridResults(ids: string[], flush = true) {
    ids.forEach(id => gridReleases.current.add(id));
    if (flush && ids.length && sessionTarget.current && !gridOperation.current && !executionOperation.current) void manageGridResults();
  }
  function releaseReplacedResults(previous: Tab, nextIds: string[]) {
    const retained = new Set(nextIds);
    releaseGridResults(gridResultIds([previous]).filter(id => !retained.has(id)));
  }
  function replaceGridResult(id: string, result: QueryResult, original: StatementResult) {
    const replacement = result.statements[0];
    const tab = tabsRef.current.find(item => item.id === id);
    const index = tab?.result?.statements.indexOf(original) ?? -1;
    const resultId = tab && index >= 0 ? gridResultId(tab, index) : null;
    if (!replacement || !resultId || replacement.edit?.resultId !== resultId) {
      setStatusError('The database returned a different result. Submitted changes remain uncommitted. Roll Back before continuing.');
      return false;
    }
    setTabs(previous => previous.map(item => item.id === id && item.result?.statements.includes(original) ? { ...item, pinnedResultRecipes: pinnedRecipesAfterPage(item, index, replacement), result: { ...item.result, durationMs: item.retainedResults?.includes(index) ? item.result.durationMs : result.durationMs, statements: item.result.statements.map(statement => statement === original ? replacement : statement) } } : item));
    return true;
  }
  function jobOrigin(sourceId: string | null): JobOrigin {
    return { projectId: currentProject?.id ?? 'default', projectName, sourceId, sourceName: profilesRef.current.find(source => source.id === sourceId)?.config.name ?? null };
  }
  function showActivity() {
    setShowMonitor(false); setResultsVisible(true); setServicesTreeVisible(true); setActivityViewRequest(value => value + 1);
  }
  function backgroundResultExport() {
    for (const [id, owner] of resultExportOwners.current) if (owner === databaseSession) foregroundResultExports.current.delete(id);
    showActivity();
  }
  async function exportResult(request: ResultExportRequest): Promise<ResultExportResult | null> {
    const owner = databaseSession;
    if (owner.busy || gridOperation.current) throw new Error('Wait for this session’s current operation to finish before exporting.');
    const cancel = async () => {
      const response = await owner.api.cancelResultExport(request.exportId);
      if (!response.ok) throw new Error(errorText(response.error));
      return response.value;
    };
    activity.begin({ id: request.exportId, kind: 'export', label: 'Export query results', origin: jobOrigin(active?.dataSourceId ?? owner.profileId), cancel });
    owner.set('exporting', true); resultExportOwners.current.set(request.exportId, owner); foregroundResultExports.current.add(request.exportId); setExportProgress(null);
    try {
      const response = await owner.api.exportResult(request);
      if (!response.ok) throw new Error(errorText(response.error));
      if (response.value) { activity.update(request.exportId, { rows: response.value.rows, bytes: response.value.bytes }); activity.finish(request.exportId, { path: response.value.path }); }
      else activity.canceled(request.exportId, 'No export destination was selected.');
      return response.value;
    } catch (error) { activity.fail(request.exportId, error); throw error; }
    finally { resultExportOwners.current.delete(request.exportId); foregroundResultExports.current.delete(request.exportId); owner.set('exporting', false); setExportProgress(previous => previous?.exportId === request.exportId ? null : previous); }
  }
  async function cancelResultExport(exportId: string) {
    await activity.cancel(exportId);
    const job = activity.jobs.find(job => job.id === exportId);
    if (job?.state === 'running' && job.detail) throw new Error(job.detail);
  }
  async function requestGridPage(id: string, result: StatementResult, request: GridPageRequest) {
    if (!result.page || !connection || gridOperation.current || running || refreshing || gridDrafts.current.size || transactionRef.current.state !== 'idle' || transactionRef.current.gridPending) throw new Error('Commit, roll back, or revert pending changes before sorting, paging, counting, or reloading results.');
    const tab = tabsRef.current.find(item => item.id === id);
    const index = tab?.result?.statements.indexOf(result) ?? -1;
    const resultId = tab && index >= 0 ? gridResultId(tab, index) : null;
    if (!tab || index < 0 || !resultId || tab.hiddenResults?.includes(index) || tab.dataSourceId !== profileIdRef.current) throw new Error('This result belongs to another data source. Execute its console again before browsing.');
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const current = () => {
      const latest = tabsRef.current.find(item => item.id === id);
      return generation === projectGeneration.current && target === sessionTarget.current && latest?.dataSourceId === tab.dataSourceId && latest?.schemaName === tab.schemaName && latest?.result?.statements[index] === result && gridResultId(latest, index) === resultId && !latest.hiddenResults?.includes(index);
    };
    gridOperation.current = true; gridOperationOwner.current = databaseSessionId; setPageBusy(true); setStatusError('');
    try {
      const retained = await manageGridResults(gridResultIds(tabsRef.current));
      if (!current()) return;
      if (!retained.ok) throw new Error(errorText(retained.error));
      const response = await databaseApi.gridPage(result.page.token, request.offset, request.limit, request.sort, request.filters);
      if (!current()) return;
      if (!response.ok) { const message = errorText(response.error); setStatusError(message); throw new Error(message); }
      const replacement = response.value.statements[0];
      if (!replacement?.page || replacement.page.token !== result.page.token || replacement.edit?.resultId !== resultId) throw new Error('The database returned an invalid result page. The previous page is preserved.');
      await describePinnedPage(id, resultId);
      if (!current()) return;
      setTabs(previous => previous.map(item => item.id === id && item.result?.statements[index] === result ? { ...item, pinnedResultRecipes: pinnedRecipesAfterPage(item, index, replacement), result: { ...item.result, durationMs: item.retainedResults?.includes(index) ? item.result.durationMs : response.value.durationMs, statements: item.result.statements.map((value, position) => position === index ? replacement : value) } } : item));
    } finally {
      if (generation === projectGeneration.current && target === sessionTarget.current) { await syncTransaction(); await manageGridResults(); }
      gridOperation.current = false; gridOperationOwner.current = null; setPageBusy(false);
    }
  }
  async function submitGridDraft(id: string, result: StatementResult, draft: GridDraft) {
    if (!result.edit || gridOperation.current || running || refreshing) return false;
    const tab = tabsRef.current.find(item => item.id === id);
    const index = tab?.result?.statements.indexOf(result) ?? -1;
    const resultId = tab && index >= 0 ? gridResultId(tab, index) : null;
    if (!tab || index < 0 || !resultId || tab.hiddenResults?.includes(index) || tab.dataSourceId !== profileIdRef.current) return false;
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const current = () => {
      const latest = tabsRef.current.find(item => item.id === id);
      return generation === projectGeneration.current && target === sessionTarget.current && latest?.dataSourceId === tab.dataSourceId && latest?.schemaName === tab.schemaName && latest?.result?.statements[index] === result && gridResultId(latest, index) === resultId && !latest.hiddenResults?.includes(index);
    };
    gridOperation.current = true; gridOperationOwner.current = databaseSessionId; setGridBusy(true); setStatusError('');
    try {
      const retained = await manageGridResults(gridResultIds(tabsRef.current));
      if (!current()) return false;
      if (!retained.ok) { setStatusError(errorText(retained.error)); return false; }
      const response = await databaseApi.submitGrid(result.edit.token, gridChanges(draft));
      if (!current()) return false;
      if (!response.ok) { setStatusError(errorText(response.error)); return false; }
      if (!replaceGridResult(id, response.value, result)) return false;
      gridDrafts.current.delete(result.edit.token); setGridRevision(value => value + 1);
      return true;
    } finally {
      if (generation === projectGeneration.current && target === sessionTarget.current) { await syncTransaction(); await manageGridResults(); }
      gridOperation.current = false; gridOperationOwner.current = null; setGridBusy(false);
    }
  }
  async function refreshGridTabs(items: Tab[]) {
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    for (const tab of items) {
      for (const [oldIndex] of (tab.result?.statements ?? []).entries()) {
        const resultId = gridResultId(tab, oldIndex);
        if (!resultId || tab.hiddenResults?.includes(oldIndex)) continue;
        const latest = tabsRef.current.find(item => item.id === tab.id);
        const index = latest?.result?.statements.findIndex((_, position) => gridResultId(latest, position) === resultId && !latest.hiddenResults?.includes(position)) ?? -1;
        const result = latest?.result?.statements[index];
        if (!latest || index < 0 || !result || latest.dataSourceId !== tab.dataSourceId || latest.schemaName !== tab.schemaName) continue;
        const current = () => {
          const item = tabsRef.current.find(value => value.id === tab.id);
          return generation === projectGeneration.current && target === sessionTarget.current && item?.dataSourceId === tab.dataSourceId && item?.schemaName === tab.schemaName && item?.result?.statements[index] === result && gridResultId(item, index) === resultId && !item.hiddenResults?.includes(index);
        };
        const refreshed = await databaseApi.refreshGridResult(resultId);
        if (!current()) continue;
        const replacement = refreshed.ok ? refreshed.value.statements[0] : null;
        if (refreshed.ok && replacement?.edit?.resultId === resultId) {
          setTabs(previous => previous.map(item => item.id === tab.id && item.result?.statements[index] === result ? { ...item, pinnedResultRecipes: pinnedRecipesAfterPage(item, index, replacement), result: { ...item.result, durationMs: item.retainedResults?.includes(index) ? item.result.durationMs : refreshed.value.durationMs, statements: item.result.statements.map((value, position) => position === index ? replacement : value) } } : item));
        } else {
          const failure = refreshed.ok ? { message: 'The database returned a different or empty result.' } : refreshed.error;
          setTabs(previous => previous.map(item => item.id === tab.id && item.result?.statements[index] === result ? { ...item, result: { ...item.result, statements: item.result.statements.map((value, position) => position === index ? { ...value, edit: null, page: null, exportToken: null, exportUnavailableReason: 'This result belongs to a previous connection.', readOnlyReason: `This result could not be refreshed safely: ${errorText(failure)}` } : value) } } : item));
          setStatusError(`The transaction finished, but a result could not be refreshed: ${errorText(failure)}`);
        }
      }
    }
  }
  async function finishGridTransaction(commit: boolean) {
    if (gridOperation.current || running || refreshing || !connection) return false;
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const items = tabsRef.current.filter(tab => gridResultIds([tab]).length);
    gridOperation.current = true; gridOperationOwner.current = databaseSessionId; setGridBusy(true); setStatusError('');
    try {
      if (commit) {
        const retained = await manageGridResults(gridResultIds(items));
        if (generation !== projectGeneration.current || target !== sessionTarget.current) return false;
        if (!retained.ok) { setStatusError(errorText(retained.error)); return false; }
        if (transactionRef.current.state === 'failed') { setStatusError('Roll back the failed transaction before committing.'); return false; }
        for (const tab of items) for (const [index, result] of tab.result!.statements.entries()) {
          if (tab.hiddenResults?.includes(index)) continue;
          const draft = result.edit && gridDrafts.current.get(result.edit.token);
          if (!draft || !result.edit) continue;
          const resultId = gridResultId(tab, index);
          const current = () => {
            const item = tabsRef.current.find(value => value.id === tab.id);
            return generation === projectGeneration.current && target === sessionTarget.current && item?.dataSourceId === tab.dataSourceId && item?.schemaName === tab.schemaName && item?.result?.statements[index] === result && gridResultId(item, index) === resultId && !item.hiddenResults?.includes(index);
          };
          if (!current()) return false;
          const response = await databaseApi.submitGrid(result.edit.token, gridChanges(draft));
          if (!current()) return false;
          if (!response.ok) { setStatusError(`${errorText(response.error)} Submitted changes remain uncommitted; fix the pending edit or Roll Back.`); return false; }
          if (!replaceGridResult(tab.id, response.value, result)) return false;
          gridDrafts.current.delete(result.edit.token); setGridRevision(value => value + 1);
        }
      }
      const response = await databaseApi.finishTransaction(commit);
      if (generation !== projectGeneration.current || target !== sessionTarget.current) return false;
      if (!response.ok) {
        setStatusError(errorText(response.error));
        const status = await syncTransaction();
        if (status.ok && status.value?.state === 'idle' && !status.value.connectionLost) {
          gridDrafts.current.clear(); setGridRevision(value => value + 1);
          await refreshGridTabs(items);
        }
        return false;
      }
      applyTransaction(response.value);
      if (response.value.connectionLost) return false;
      gridDrafts.current.clear(); setGridRevision(value => value + 1);
      await refreshGridTabs(items);
      if (databaseSession.catalogDirty) { databaseSession.catalogDirty = false; await refreshSchema(profileIdRef.current); }
      return true;
    } finally {
      if (generation === projectGeneration.current && target === sessionTarget.current) { await syncTransaction(); await manageGridResults(); }
      gridOperation.current = false; gridOperationOwner.current = null; setGridBusy(false);
    }
  }
  function queryFailed(id: string, error: AppError, sql: string) {
    const previous = tabsRef.current.find(tab => tab.id === id);
    if (previous) releaseReplacedResults(previous, replaceResultTabs({ statements: [], durationMs: 0, notices: [] }, previous).resultIds);
    setTabs(previous => previous.map(tab => {
      if (tab.id !== id) return tab;
      const retained = replaceResultTabs({ statements: [], durationMs: 0, notices: [] }, tab);
      return { ...tab, result: retained.result.statements.length ? retained.result : null, resultTitles: retained.resultTitles, resultCaptions: retained.resultCaptions, resultSequence: retained.resultSequence, pinnedResults: retained.pinnedResults, retainedResults: retained.retainedResults, resultIds: retained.resultIds, resultRecipeIds: retained.resultRecipeIds, resultSqls: retained.resultSqls, hiddenResults: retained.hiddenResults, resultSql: sql, error };
    }));
    if (currentId.current === id) { setStatementIndex(0); setServiceOutput(true); }
    else resultSelections.current.set(id, { index: 0, output: true });
  }
  function selectResult(tabId: string, index: number | null) {
    setServiceOutput(index === null);
    if (index === null) return;
    setStatementIndex(index);
    const tab = tabsRef.current.find(item => item.id === tabId);
    const recipeId = tab?.resultRecipeIds?.[index];
    if (recipeId && tab?.coldResultRecipes?.includes(recipeId)) loadPinnedResult(tabId, recipeId);
  }
  function loadPinnedResult(tabId: string, recipeId: string) {
    if (running || executionOperation.current || gridOperation.current || gridDrafts.current.size || transactionRef.current.state !== 'idle' || modal || sourceCredentials || projectDialog || projects.switching || projects.lockedRef.current || !projects.ready) return;
    const tab = tabsRef.current.find(item => item.id === tabId);
    const recipe = tab?.pinnedResultRecipes?.find(item => item.id === recipeId);
    if (!tab || !recipe) return;
    const source = profilesRef.current.find(item => item.id === recipe.sourceId);
    const failure = !recipe.spec ? recipe.restoreReason ?? 'This result must be run manually from its original SQL.' : !source ? 'The original data source is no longer available. Restore it before loading this pinned result.' : recipe.sourceTarget !== serverIdentity(source.config) ? 'The original data source connection settings have changed. Open the original SQL and verify the target before running it.' : null;
    if (failure) { setTabs(previous => previous.map(item => item.id === tabId ? { ...item, restoreErrors: { ...item.restoreErrors, [recipeId]: failure } } : item)); return; }
    if ((tab.dataSourceId ?? null) !== recipe.sourceId || (tab.schemaName ?? null) !== recipe.schemaName) {
      releaseGridResults(gridResultIds([tab]));
      publishTabs(previous => previous.map(item => item.id === tabId ? { ...coldSessionTab(item), dataSourceId: recipe.sourceId, schemaName: recipe.schemaName } : item));
    }
    void runExecution({ execution: { sql: recipe.sql, offset: 0 }, tabId, sourceId: recipe.sourceId, schemaName: recipe.schemaName, recipeId });
  }
  async function restorePinnedResult(tabId: string, recipeId: string) {
    const origin = tabsRef.current.find(item => item.id === tabId);
    const recipe = origin?.pinnedResultRecipes?.find(item => item.id === recipeId);
    const index = origin?.resultRecipeIds?.indexOf(recipeId) ?? -1;
    const original = origin?.result?.statements[index];
    const source = profilesRef.current.find(item => item.id === recipe?.sourceId);
    if (!origin || !recipe?.spec || !original || !source || recipe.sourceTarget !== serverIdentity(source.config) || gridOperation.current || gridDrafts.current.size || transactionRef.current.state !== 'idle') return;
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const current = () => { const tab = tabsRef.current.find(item => item.id === tabId); return generation === projectGeneration.current && target === sessionTarget.current && tab?.result?.statements[index] === original && tab.resultRecipeIds?.[index] === recipeId && tab.pinnedResultRecipes?.some(item => item.id === recipeId) && !tab.hiddenResults?.includes(index) && (tab.dataSourceId ?? null) === recipe.sourceId && (tab.schemaName ?? null) === recipe.schemaName; };
    const fail = (message: string) => setTabs(previous => previous.map(item => item.id === tabId ? { ...item, restoreErrors: { ...item.restoreErrors, [recipeId]: message } } : item));
    gridOperation.current = true; gridOperationOwner.current = databaseSessionId; setRunning(tabId); setStatusError('');
    if (currentId.current === tabId) { setStatementIndex(index); setServiceOutput(false); }
    try {
      const retained = await manageGridResults(gridResultIds(tabsRef.current));
      if (!current()) return;
      if (!retained.ok) { fail(errorText(retained.error)); return; }
      const response = await databaseApi.restoreGridResult(recipe.spec);
      if (!current()) { if (response.ok && generation === projectGeneration.current && target === sessionTarget.current) releaseGridResults(response.value.statements.flatMap(result => result.edit?.resultId ? [result.edit.resultId] : []), false); return; }
      if (!response.ok) { fail(errorText(response.error)); return; }
      const replacement = response.value.statements[0];
      const resultId = replacement?.edit?.resultId;
      if (!replacement?.page || !resultId || response.value.statements.length !== 1) { fail('The database returned an invalid restored result. The pinned tab is preserved.'); return; }
      const held = await manageGridResults([...gridResultIds(tabsRef.current), resultId]);
      if (!current()) { releaseGridResults([resultId], false); return; }
      if (!held.ok) { releaseGridResults([resultId], false); fail(errorText(held.error)); return; }
      publishTabs(previous => previous.map(item => item.id === tabId && item.result?.statements[index] === original ? { ...item, result: { ...item.result, statements: item.result.statements.map((value, position) => position === index ? replacement : value) }, resultIds: item.resultIds?.map((value, position) => position === index ? resultId : value), pinnedResultRecipes: pinnedRecipesAfterPage(item, index, replacement), coldResultRecipes: item.coldResultRecipes?.filter(id => id !== recipeId), restoreErrors: { ...item.restoreErrors, [recipeId]: '' } } : item));
    } catch { if (current()) fail('Could not restore this pinned result. Its original SQL and page settings are preserved.'); }
    finally {
      if (generation === projectGeneration.current && target === sessionTarget.current) { await syncTransaction(); await manageGridResults(); }
      gridOperation.current = false; gridOperationOwner.current = null; setRunning(null);
    }
  }
  async function describePinnedPage(tabId: string, resultId: string) {
    const tab = tabsRef.current.find(item => item.id === tabId);
    const index = tab?.resultIds?.indexOf(resultId) ?? -1;
    const recipeId = tab?.resultRecipeIds?.[index];
    if (!recipeId) return;
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const response = await databaseApi.describeGridResult(resultId);
    if (generation !== projectGeneration.current || target !== sessionTarget.current || !response.ok) return;
    setTabs(previous => previous.map(item => item.id === tabId && item.resultIds?.includes(resultId) ? { ...item, pinnedResultRecipes: item.pinnedResultRecipes?.map(recipe => recipe.id === recipeId ? { ...recipe, spec: response.value, sql: response.value.sql, restoreReason: null } : recipe) } : item));
  }
  async function execute(sql: string, id: string, offset = 0, table?: { schema: string; name: string; related?: RelatedRecordRequest }, recipeId?: string) {
    if (recipeId) { await restorePinnedResult(id, recipeId); return; }
    if (gridOperation.current || gridDrafts.current.size) { setStatusError('Submit or revert pending grid edits before running another query.'); return; }
    const previousTransaction = transactionRef.current;
    const priorResults = tabsRef.current.filter(tab => gridResultIds([tab]).length);
    const origin = tabsRef.current.find(tab => tab.id === id);
    if (!origin) return;
    const generation = projectGeneration.current;
    const target = sessionTarget.current;
    const current = () => {
      const tab = tabsRef.current.find(item => item.id === id);
      return generation === projectGeneration.current && target === sessionTarget.current && !!tab && consoleSessionKey(tab) === databaseSessionId && (tab.dataSourceId ?? null) === (origin.dataSourceId ?? null) && (tab.schemaName ?? null) === (origin.schemaName ?? null);
    };
    const retainedIds = gridResultIds(tabsRef.current, id);
    await databaseSession.query({
      tabId: id, sql, table, initialPageSize: preferences.defaultPageSize, retain: retainedIds, release: gridResultIds([origin]).filter(resultId => !retainedIds.includes(resultId)), isCurrent: current, isSessionCurrent: () => generation === projectGeneration.current,
      onStart: () => { if (currentId.current === id) setServiceOutput(false); setStatusError(''); },
      onError: error => setStatusError(errorText(error)),
      onResult: response => {
        if (response.ok) {
          if (response.value.statements.some(statement => /^(CREATE|ALTER|DROP|COMMENT|GRANT|REVOKE)\b/i.test(statement.command))) {
            databaseSession.catalogDirty = true;
            if (databaseSession.metadata) setMetadata(staleCatalog(databaseSession.metadata));
            const source = profileIdRef.current;
            if (source) setSchemaCache(previous => previous[source] ? { ...previous, [source]: { ...previous[source], schema: staleCatalog(previous[source].schema) } } : previous);
          }
          const previous = tabsRef.current.find(tab => tab.id === id) ?? origin;
          const replacement = replaceResultTabs(response.value, previous, sql);
          releaseReplacedResults(previous, replacement.resultIds);
          setTabs(items => items.map(tab => tab.id === id ? { ...tab, result: replacement.result, resultTitles: replacement.resultTitles, resultCaptions: replacement.resultCaptions, resultSequence: replacement.resultSequence, pinnedResults: replacement.pinnedResults, retainedResults: replacement.retainedResults, resultIds: replacement.resultIds, resultRecipeIds: replacement.resultRecipeIds, resultSqls: replacement.resultSqls, hiddenResults: replacement.hiddenResults, resultSql: sql, error: null } : tab));
          setHistory(previous => [{ sql, time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), duration: response.value.durationMs }, ...previous].slice(0, 30));
          if (currentId.current === id) setStatementIndex(replacement.selectedIndex);
          else resultSelections.current.set(id, { index: replacement.selectedIndex, output: false });
        } else {
          queryFailed(id, response.error, sql);
          if (response.error.position && currentId.current === id) editor.current?.focusExecutionError({ sql, offset }, response.error.position);
        }
      },
      onSettled: async status => {
        if (generation !== projectGeneration.current) return;
        if (status.ok && status.value) applyTransaction(status.value);
        if (status.ok && status.value && !status.value.connectionLost && ((previousTransaction.state !== 'idle' && status.value.state === 'idle') || (previousTransaction.gridPending && !status.value.gridPending))) await refreshGridTabs(priorResults);
        if (status.ok && status.value?.state === 'idle' && !status.value.connectionLost && databaseSession.catalogDirty) { databaseSession.catalogDirty = false; await refreshSchema(profileIdRef.current); }
      },
    });
  }

  function requestFor(execution: SqlExecution): ExecutionRequest | null {
    return active ? { execution, tabId: active.id, sourceId: selectedSourceId, schemaName: active.schemaName ?? null } : null;
  }
  function selectSource(id: string | null, schemaName: string | null = null) {
    setSourceMenu(false);
    if (!active || active.definition || executionOperation.current || running || connecting || refreshing) return;
    if (gridDrafts.current.size || transactionRef.current.state !== 'idle' || gridOperation.current) { setStatusError('Commit, roll back, or revert pending changes before changing the console data source or schema.'); pendingExecution.current = null; return; }
    releaseGridResults(gridResultIds([active]));
    publishTabs(previous => previous.map(tab => tab.id === active.id ? { ...coldSessionTab(tab), dataSourceId: id, schemaName } : tab));
    const pending = pendingExecution.current;
    pendingExecution.current = null;
    if (pending && pending.tabId === active.id && id) void runExecution({ ...pending, sourceId: id, schemaName });
  }
  useEffect(() => {
    if (!sessionExecution || running || connecting || refreshing || gridBusy || pageBusy) return;
    const tab = tabsRef.current.find(item => item.id === sessionExecution.tabId);
    if (!tab) { setSessionExecution(null); return; }
    if (consoleSessionKey(tab) !== databaseSessionId) return;
    setSessionExecution(null);
    void runExecution(sessionExecution);
  }, [sessionExecution, databaseSessionId, running, connecting, refreshing, gridBusy, pageBusy]);

  useEffect(() => {
    if (retiringSessions.current || closing || executionOperation.current || connecting || refreshing || running || gridBusy || pageBusy || sessionExecution || projects.switching) return;
    const generation = projectGeneration.current;
    const unused = [...databaseSessions.current.entries()].filter(([key, state]) => key && !tabsRef.current.some(tab => consoleSessionKey(tab) === key) && !sessionHasWork(state) && !state.busy).sort(([left], [right]) => Number((aiSessionCleanup.current.get(right) ?? 0) > 0) - Number((aiSessionCleanup.current.get(left) ?? 0) > 0));
    if (!unused.length) return;
    retiringSessions.current = true;
    void (async () => {
      for (const [key, state] of unused) {
        if (generation !== projectGeneration.current || closingRef.current || executionOperation.current || gridOperation.current) break;
        if (databaseSessions.current.get(key) !== state || tabsRef.current.some(tab => consoleSessionKey(tab) === key) || sessionHasWork(state) || state.busy) continue;
        const response = await closeDatabaseSession(key);
        if (generation !== projectGeneration.current || databaseSessions.current.get(key) !== state) break;
        if (!response.ok) {
          const retries = aiSessionCleanup.current.get(key);
          if (retries) aiSessionCleanup.current.set(key, retries - 1);
          if (!retries || retries === 1) setStatusError(errorText(response.error));
          break;
        }
        databaseSessions.current.delete(key);
        aiSessionCleanup.current.delete(key);
      }
    })().finally(() => {
      retiringSessions.current = false;
      if (generation === projectGeneration.current && [...aiSessionCleanup.current.values()].some(retries => retries > 0)) setTimeout(() => {
        if (generation === projectGeneration.current && !closingRef.current) setSessionCleanupRevision(value => value + 1);
      }, 500);
    });
  }, [tabs, closing, connecting, refreshing, running, gridBusy, pageBusy, sessionExecution, sessionCleanupRevision, projects.switching, databaseSessions]);

  async function runExecution(request: ExecutionRequest) {
    if (databaseSession.exporting || executionOperation.current || running || refreshing || projects.switching || !projects.ready || !request.execution.sql.trim()) return;
    if (!tabsRef.current.some(tab => tab.id === request.tabId && !tab.definition)) return;
    const generation = projectGeneration.current;
    const originTab = tabsRef.current.find(tab => tab.id === request.tabId)!;
    const requestCurrent = () => {
      const tab = tabsRef.current.find(item => item.id === request.tabId);
      return generation === projectGeneration.current && !!tab && consoleSessionKey(tab) === databaseSessionId && (tab.dataSourceId ?? null) === request.sourceId && (tab.schemaName ?? null) === request.schemaName;
    };
    if (consoleSessionKey(originTab) !== databaseSessionId) { setSessionExecution(request); setActiveId(request.tabId); return; }
    const requestedSource = profilesRef.current.find(source => source.id === request.sourceId);
    const connectedTarget = sessionTarget.current ? JSON.parse(sessionTarget.current) as ConnectionConfig : null;
    if (connection && requestedSource && connectedTarget && serverIdentity(connectedTarget) !== serverIdentity(requestedSource.config)) {
      const ownDrafts = originTab.result?.statements.some(result => result.edit && gridDrafts.current.has(result.edit.token));
      const otherOwners = tabsRef.current.some(tab => tab.id !== originTab.id && consoleSessionKey(tab) === databaseSessionId);
      if (ownDrafts || (!otherOwners && transactionRef.current.state !== 'idle')) { setStatusError('Finish the current console’s pending changes before changing its data source.'); return; }
      if (otherOwners) {
        publishTabs(items => items.map(tab => tab.id === request.tabId ? { ...coldSessionTab(tab, true), databaseSessionId: crypto.randomUUID() } : tab));
        setSessionExecution(request); setActiveId(request.tabId); return;
      }
    }
    if (gridDrafts.current.size || gridOperation.current) { setStatusError('Submit or revert pending grid edits before running another query.'); return; }
    if (connection) {
      const previous = transactionRef.current;
      executionOperation.current = true;
      const health = await syncTransaction();
      finishExecutionOperation();
      if (!requestCurrent()) return;
      if (!health.ok) { setStatusError(`The connection could not be checked. SQL was not executed. ${errorText(health.error)}`); return; }
      if (health.value?.connectionLost) {
        if (previous.state !== 'idle' || previous.gridPending) { setStatusError('This console lost its transaction. SQL was not executed. Verify any uncertain commit before running it again.'); return; }
        setSessionExecution(request); return;
      }
    }
    if (!request.sourceId) {
      pendingExecution.current = request;
      if (profilesRef.current.length) setSourceMenu(true);
      else { setSourceMenu(false); void manage(); }
      return;
    }
    const source = profilesRef.current.find(profile => profile.id === request.sourceId);
    if (!source) { setStatusError('This console’s data source is no longer available. Choose a data source before executing.'); return; }
    if (sourceSettingsBlocked(source)) { pendingExecution.current = request; reviewSourceSettings(source); return; }
    executionOperation.current = true;
    const credentialsReady = await ensureCredentials(source);
    finishExecutionOperation();
    if (!credentialsReady || !requestCurrent()) return;
    const nextConfig = sourceConfig(source, request.schemaName);
    const currentTarget = sessionTarget.current ? JSON.parse(sessionTarget.current) as ConnectionConfig : null;
    const tableSession = request.origin === 'table' && currentTarget && serverIdentity(currentTarget) === serverIdentity(nextConfig);
    if (connection && profileId === source.id && !tableSession && currentTarget && serverIdentity(currentTarget) === serverIdentity(nextConfig) && sessionTarget.current !== sessionIdentity(nextConfig)) {
      if (transactionRef.current.state !== 'idle') { setStatusError('Commit or roll back the current transaction before changing schemas.'); return; }
      const previousTarget = sessionTarget.current;
      executionOperation.current = true;
      try {
        const response = await databaseApi.setSearchPath(nextConfig.searchPath ?? null);
        if (!requestCurrent() || sessionTarget.current !== previousTarget) return;
        if (!response.ok) { setStatusError(errorText(response.error)); return; }
        sessionTarget.current = sessionIdentity(nextConfig);
        setMetadata(previous => previous ? { ...previous, searchPath: response.value } : previous);
        const origin = tabsRef.current.find(tab => tab.id === request.tabId);
        if (!origin || origin.definition || origin.dataSourceId !== request.sourceId || (origin.schemaName ?? null) !== (request.schemaName ?? null)) return;
        await execute(request.execution.sql, request.tabId, request.execution.offset, request.table, request.recipeId);
      } finally { finishExecutionOperation(); }
      return;
    }
    if (!connection || profileId !== source.id || (!tableSession && sessionTarget.current !== sessionIdentity(nextConfig))) {
      if (transactionRef.current.state !== 'idle') { setStatusError('Commit or roll back the current transaction before changing connections.'); return; }
      if (nextConfig.ssh?.enabled && nextConfig.ssh.auth === 'password' && !nextConfig.ssh.password && !nextConfig.credentialSources?.sshPassword) { pendingExecution.current = request; manage(source); return; }
      executionOperation.current = true;
      try {
        if (!await connect(nextConfig, source.id, true)) {
          if (!requestCurrent()) return;
          pendingExecution.current = request;
          if (request.origin === 'table' && lastConnectFailure.current?.code === '28P01' && !nextConfig.credentialSources?.databasePassword) setSourceCredentials({ sourceId: source.id, kind: 'execute', error: connectionErrorText(lastConnectFailure.current, nextConfig) });
          else if (request.origin === 'table' && lastConnectFailure.current && !['CREDENTIAL_PROVIDER', '28P01', 'SSH_AUTH_FAILED', 'SSH_HOST_KEY_UNKNOWN'].includes(lastConnectFailure.current.code ?? '')) {
            const failure = lastConnectFailure.current;
            pendingExecution.current = null;
            setTabs(previous => previous.map(tab => tab.id === request.tabId ? { ...tab, result: null, error: failure } : tab));
            const message = connectionErrorText(failure, nextConfig);
            setStatusError(message); setSourceErrors(previous => ({ ...previous, [source.id]: message }));
          } else manage(source, true);
          return;
        }
        if (!requestCurrent()) return;
        await execute(request.execution.sql, request.tabId, request.execution.offset, request.table, request.recipeId);
      } finally { finishExecutionOperation(); }
      return;
    }
    executionOperation.current = true;
    try { await execute(request.execution.sql, request.tabId, request.execution.offset, request.table, request.recipeId); }
    finally { finishExecutionOperation(); }
  }
  async function managerConnect(nextConfig: ConnectionConfig, id: string | null) {
    if (executionOperation.current) return false;
    const sourceRequest = pendingSourceRequest.current;
    if (sourceRequest && sourceRequest.sourceId !== id) pendingSourceRequest.current = null;
    if (sourceRequest && sourceRequest.sourceId === id) {
      if (sourceRequest.kind === 'assistant') {
        const reply = await connectAssistantSource(nextConfig);
        if (reply.ok) { pendingSourceRequest.current = null; setSourceCredentials(null); setModal(false); }
        return reply.ok;
      }
      const catalog = pendingCatalogRequest.current;
      if ((sourceRequest.kind === 'definition' || sourceRequest.kind === 'usages') && catalog) {
        if (catalog.kind === 'usages') findUsages(catalog.symbol, catalog.owner, false);
        const success = await loadCatalog(catalog, nextConfig);
        if (success) { pendingSourceRequest.current = null; setSourceCredentials(null); setModal(false); }
        return success;
      }
      const success = sourceRequest.kind === 'introspect' ? await introspectSource(sourceRequest.sourceId, true, nextConfig) : sourceRequest.kind === 'object' && sourceRequest.table ? await refreshObject(sourceRequest.table, sourceRequest.sourceId, nextConfig) : await connectSource(sourceRequest.sourceId, nextConfig);
      if (success) { pendingSourceRequest.current = null; setSourceCredentials(null); setModal(false); }
      return success;
    }
    const pending = pendingExecution.current;
    const resume = pending && (!pending.sourceId || pending.sourceId === id) ? { ...pending, sourceId: id } : null;
    const targetConfig = resume?.schemaName ? { ...nextConfig, searchPath: quoteIdentifier(resume.schemaName) } : nextConfig;
    executionOperation.current = true;
    try {
      if (!await connect(targetConfig, id)) return false;
      pendingExecution.current = null;
      const bindId = resume?.tabId ?? currentId.current;
      publishTabs(previous => previous.map(tab => tab.id === bindId ? { ...tab, dataSourceId: id, schemaName: resume?.schemaName ?? null } : tab));
      if (resume && tabsRef.current.some(tab => tab.id === resume.tabId)) { await execute(resume.execution.sql, resume.tabId, resume.execution.offset, resume.table, resume.recipeId); }
      return true;
    } finally { finishExecutionOperation(); }
  }
  function withParameters(execution: SqlExecution, tabId: string, proceed: (execution: SqlExecution) => void) {
    const names = [...new Set(sqlParameters(execution.sql).map(parameter => parameter.name))];
    if (names.length) setParameterRequest({ execution, names, tabId, proceed });
    else proceed(execution);
  }
  async function run(scope: 'statement' | 'all' = 'statement') {
    if (projects.switching || !projects.ready || !active || active.definition || executionOperation.current || running || refreshing) return;
    editor.current?.dismissCompletion();
    const options = editor.current?.executionOptions();
    if (!options) return;
    const execution = scope === 'all' ? options.script : options.selection ?? (preferences.executionBehavior === 'script' ? options.script : preferences.executionBehavior === 'statement' ? options.current : options.candidates.length === 1 ? options.candidates[0] : null);
    if (!execution && options.candidates.length > 1) { setExecutionChooser({ options, tabId: active.id, sourceId: selectedSourceId, schemaName: active.schemaName ?? null }); return; }
    if (execution?.sql.trim()) withParameters(execution, active.id, bound => { const request = requestFor(bound); if (request) void runExecution(request); });
    else setStatusError('Nothing to run. Place the caret inside a statement or select SQL.');
  }
  function chooseExecution() {
    editor.current?.dismissCompletion();
    const options = editor.current?.executionOptions();
    if (options && active && !active.definition) setExecutionChooser({ options, tabId: active.id, sourceId: selectedSourceId, schemaName: active.schemaName ?? null });
  }
  async function explainExecution(execution: SqlExecution, sourceId: string | null, schemaName: string | null, analyze = false) {
    let sql: string;
    try { sql = planSql(execution.sql, analyze); }
    catch (error) { setStatusError(error instanceof Error ? error.message : 'This SQL cannot be explained.'); return; }
    const tab = addTab(sql, sourceId, schemaName, analyze);
    if (!tab) return;
    const named = { ...tab, name: analyze ? 'Analyze' : 'Explain' };
    publishTabs(previous => [...previous.filter(item => item.id !== tab.id), named]);
    await runExecution({ execution: { sql: tab.sql, offset: 0 }, tabId: tab.id, sourceId, schemaName });
  }
  function requestAnalyze(execution: SqlExecution, tabId: string, sourceId: string | null, schemaName: string | null) {
    const source = profilesRef.current.find(item => item.id === sourceId);
    if (!source) { setStatusError('Choose a data source before analyzing SQL.'); return; }
    try { planSql(execution.sql, true); }
    catch (error) { setStatusError(error instanceof Error ? error.message : 'This SQL cannot be analyzed.'); return; }
    setAnalyzeRequest({ execution, tabId, sourceId: source.id, schemaName, generation: projectGeneration.current, identity: sessionIdentity(source.config), sourceName: source.config.name });
  }
  function confirmAnalyze() {
    const request = analyzeRequest;
    setAnalyzeRequest(null);
    if (!request) return;
    const source = profilesRef.current.find(item => item.id === request.sourceId);
    if (projectGeneration.current !== request.generation || !source || sessionIdentity(source.config) !== request.identity || !tabsRef.current.some(tab => tab.id === request.tabId)) { setStatusError('The project or data source changed. Review Analyze again.'); return; }
    void explainExecution(request.execution, request.sourceId, request.schemaName, true);
  }
  async function explain(analyze = false) {
    if (projects.switching || !projects.ready || !active || active.definition || executionOperation.current || running || refreshing) return;
    editor.current?.dismissCompletion();
    const options = editor.current?.executionOptions();
    if (!options) return;
    const execution = options.selection ?? (options.candidates.length === 1 ? options.candidates[0] : null);
    if (!execution && options.candidates.length > 1) { setExecutionChooser({ options, tabId: active.id, sourceId: selectedSourceId, schemaName: active.schemaName ?? null, explain: true, analyze }); return; }
    if (execution?.sql.trim()) {
      const tabId = active.id, sourceId = selectedSourceId, schemaName = active.schemaName ?? null;
      withParameters(execution, tabId, bound => {
        if (analyze) requestAnalyze(bound, tabId, sourceId, schemaName);
        else void explainExecution(bound, sourceId, schemaName);
      });
    } else setStatusError('Nothing to explain. Place the caret inside a statement or select SQL.');
  }

  async function cancel() {
    const owner = tabsRef.current.find(tab => tab.id === running);
    const response = await sessionApi((owner ? consoleSessionKey(owner) : gridOperationOwner.current ?? databaseSessionId) || null).cancel();
    if (!response.ok) setStatusError(response.error.message);
  }

  async function navigateRelated(tabId: string, statement: StatementResult, request: RelatedRecordRequest) {
    const origin = tabsRef.current.find(tab => tab.id === tabId);
    if (!origin || currentId.current !== tabId || !origin.result?.statements.includes(statement) || !request.originSessionId.startsWith(`${tabId}:`)) throw new Error('The original result changed. Select the record again.');
    if (!connection || gridOperation.current || databaseSession.busy || gridDrafts.current.size || transactionRef.current.state !== 'idle') throw new Error('Finish this session’s pending work before opening related records.');
    const location = navigationOrigin();
    const sql = relatedQuerySql(request);
    const tab = addTab(sql, origin.dataSourceId ?? null, origin.schemaName ?? null);
    if (!tab) throw new Error('The workspace is busy. Try again.');
    const named = { ...tab, name: request.target.table };
    setTabs(previous => previous.map(item => item.id === tab.id ? named : item));
    tabsRef.current = [...tabsRef.current.filter(item => item.id !== tab.id), named];
    if (location) rememberNavigation(location);
    setResultsVisible(true);
    await runExecution({ execution: { sql, offset: 0 }, tabId: tab.id, sourceId: origin.dataSourceId ?? null, schemaName: origin.schemaName ?? null, origin: 'table', table: { schema: request.target.schema, name: request.target.table, related: request } });
  }
  function previewTable(table: TableInfo, sourceId = profileId ?? undefined) {
    if (gridOperation.current || gridDrafts.current.size) { setStatusError('Submit or revert pending grid edits before opening another table.'); return; }
    if (!sourceId || running || refreshing || connecting || executionOperation.current) return;
    const tab = addTab(`SELECT *\nFROM ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)};\n`, sourceId, table.schema);
    if (!tab) return;
    tabsRef.current = [...tabsRef.current, tab];
    setTabs(previous => previous.map(item => item.id === tab.id ? { ...item, name: table.name } : item));
    void runExecution({ execution: { sql: tab.sql, offset: 0 }, tabId: tab.id, sourceId, schemaName: table.schema, origin: 'table', table: { schema: table.schema, name: table.name } });
  }
  async function closeTabs(ids: string[], confirmedId?: string, savedTab?: Tab) {
    if (closingRef.current) return;
    if (tabs.some(tab => ids.includes(tab.id) && databaseSessions.current.get(consoleSessionKey(tab))?.exporting)) { setStatusError('Finish or cancel this session’s export before closing its query tab.'); return; }
    if (gridOperation.current || tabs.some(tab => ids.includes(tab.id) && tab.result?.statements.some(item => item.edit && databaseSessions.current.get(consoleSessionKey(tab))?.drafts.current.has(item.edit.token)))) { setStatusError('Submit or revert this result’s pending grid edits before closing its tab.'); return; }
    const closingIds: string[] = [];
    let remainder: string[] = [];
    let prompt: string | null = null;
    for (const [index, id] of ids.entries()) {
      const tab = tabs.find(item => item.id === id);
      if (!tab || tabRunning(tab)) continue;
      if (tab.sql !== tab.savedSql && id !== confirmedId) { prompt = id; remainder = ids.slice(index); break; }
      closingIds.push(id);
    }
    if (closingIds.length) {
      const remaining = tabs.filter(tab => !closingIds.includes(tab.id));
      const closingTabs = tabs.filter(tab => closingIds.includes(tab.id));
      const owners = [...new Set(closingTabs.map(consoleSessionKey))];
      for (const owner of owners) {
        const state = databaseSessions.current.get(owner);
        if (!remaining.some(tab => consoleSessionKey(tab) === owner) && state && sessionHasWork(state)) { setStatusError('Commit or roll back this session before closing its last console.'); return; }
        if (owner && !remaining.some(tab => consoleSessionKey(tab) === owner) && state?.connection && state.busy) { setStatusError('Wait for this session’s connection check to finish before closing its last console.'); return; }
      }
      closingRef.current = true; setClosing(true);
      try {
      for (const owner of owners) {
        const ids = gridResultIds(closingTabs, undefined, owner);
        if (owner && !remaining.some(tab => consoleSessionKey(tab) === owner)) {
          if (databaseSessions.current.get(owner)?.busy) continue;
          const reply = await closeDatabaseSession(owner);
          if (!reply.ok) { setStatusError(errorText(reply.error)); return; }
          databaseSessions.current.delete(owner);
          publishTabs(items => items.map(tab => consoleSessionKey(tab) === owner ? coldSessionTab(tab, true) : tab));
        } else if (owner === databaseSessionId) releaseGridResults(ids);
        else if (ids.length) {
          const reply = await sessionApi(owner || null).manageGridResults([], ids);
          if (!reply.ok) { setStatusError(errorText(reply.error)); return; }
        }
      }
      setClosedTabs(previous => [...previous, ...tabs.filter(tab => closingIds.includes(tab.id)).map(tab => ({ ...(tab.id === savedTab?.id ? savedTab : tab), result: null, error: null, pinnedResultRecipes: orderedPinnedRecipes(tab), resultIds: [], retainedResults: [] }))].slice(-20));
      const openTabs = tabsRef.current;
      publishTabs(items => items.filter(tab => !closingIds.includes(tab.id)));
      if (closingIds.includes(currentId.current)) {
        const index = openTabs.findIndex(tab => tab.id === currentId.current);
        const neighbor = openTabs.slice(0, index).reverse().find(tab => !closingIds.includes(tab.id)) ?? tabsRef.current[0];
        selectTab(neighbor?.id ?? '');
      }
      } finally { closingRef.current = false; setClosing(false); }
    }
    setPendingClose(remainder); setUnsavedTab(prompt);
  }
  function closeTab(id: string) { closeTabs([id]); }
  function reopenTab() {
    const tab = closedTabs.at(-1);
    if (!tab) return;
    setClosedTabs(previous => previous.slice(0, -1));
    const restored = { ...tab, id: crypto.randomUUID(), databaseSessionId: tab.databaseSessionId ? crypto.randomUUID() : null, ...coldPinnedResults(tab.pinnedResultRecipes), error: null };
    const selection = resultSelections.current.get(tab.id);
    const recipeId = tab.resultRecipeIds?.[selection?.index ?? 0];
    resultSelections.current.set(restored.id, {
      index: Math.max(0, restored.resultRecipeIds.indexOf(recipeId ?? '')),
      output: selection?.output ?? false,
    });
    resultSelections.current.delete(tab.id);
    publishTabs(items => [...items, restored]);
    selectTab(restored.id);
  }
  function closeTabGroup(action: string, id = active?.id) {
    const index = tabs.findIndex(tab => tab.id === id);
    closeTabs(tabs.filter((tab, position) => action === 'all' || (action === 'unpinned' && !tab.pinned) || (action === 'other' && tab.id !== id) || (action === 'unmodified' && tab.sql === tab.savedSql) || (action === 'left' && position < index) || (action === 'right' && position > index)).map(tab => tab.id));
  }
  function pinTab(id = active?.id) { if (id) setTabs(previous => previous.map(tab => tab.id === id ? { ...tab, pinned: !tab.pinned } : tab)); }
  function selectTab(id: string, preserveSelection = false, focusTab = false) {
    if (foregroundResultExports.current.size) return;
    keyboardQueryTab.current = focusTab ? id : null;
    setSessionExecution(null);
    if (!preserveSelection) setEditorSelection(null);
    const selection = resultSelections.current.get(id);
    setServiceOutput(selection?.output ?? false);
    pendingExecution.current = null;
    setExecutionChooser(null);
    setSourceMenu(false);
    setResultMenu(null);
    setActiveId(id);
    setStatementIndex(selection?.index ?? 0);
  }
  function resultTabAction(action: ResultTabAction, tabId: string, index: number) {
    const tab = tabsRef.current.find(item => item.id === tabId);
    const result = tab?.result?.statements[index];
    if (!tab?.result || !result || tab.hiddenResults?.includes(index)) return;
    if (closingRef.current || gridOperation.current || running || connecting || refreshing || projects.switching || projects.lockedRef.current || !projects.ready) return;
    if (action === 'result.pin') {
      if (tab.pinnedResults?.includes(index)) {
        setTabs(previous => previous.map(item => item.id === tabId ? { ...item, pinnedResults: item.pinnedResults?.filter(position => position !== index) } : item));
        return;
      }
      const savedRecipe = tab.pinnedResultRecipes?.find(recipe => recipe.id === tab.resultRecipeIds?.[index]);
      if (savedRecipe && tab.coldResultRecipes?.includes(savedRecipe.id)) {
        setTabs(previous => previous.map(item => item.id === tabId ? { ...item, pinnedResults: [...(item.pinnedResults ?? []), index] } : item)); return;
      }
      const resultId = gridResultId(tab, index);
      const generation = projectGeneration.current;
      const target = sessionTarget.current;
      gridOperation.current = true; gridOperationOwner.current = databaseSessionId; setGridBusy(true);
      void (async () => {
        const response = await manageGridResults(resultId ? [resultId] : []);
        if (!response.ok) { setStatusError(errorText(response.error)); return; }
        const described = resultId ? await databaseApi.describeGridResult(resultId) : null;
        const current = tabsRef.current.find(item => item.id === tabId);
        if (generation !== projectGeneration.current || target !== sessionTarget.current || current?.result?.statements[index] !== result || current.hiddenResults?.includes(index)) return;
        const source = profilesRef.current.find(profile => profile.id === current.dataSourceId);
        const recipe: PinnedResultRecipe = { id: crypto.randomUUID(), sourceId: current.dataSourceId ?? null, sourceTarget: source ? serverIdentity(source.config) : null, schemaName: current.schemaName ?? null, title: current.resultTitles?.[index], caption: resultTabTitle(result, index, current.resultCaptions?.[index]), originalSql: current.resultSqls?.[index] || undefined, sql: described?.ok ? described.value.sql : current.resultSqls?.[index] ?? current.resultSql ?? '', spec: described?.ok ? described.value : null, restoreReason: described?.ok ? null : described ? errorText(described.error) : 'This result cannot be restored automatically. Open its original SQL to run it manually.' };
        setTabs(previous => previous.map(item => item.id === tabId ? { ...item, pinnedResults: [...(item.pinnedResults ?? []), index], pinnedResultRecipes: [...(item.pinnedResultRecipes ?? []).filter(value => value.id !== item.resultRecipeIds?.[index]), recipe], resultRecipeIds: item.result!.statements.map((_, position) => position === index ? recipe.id : item.resultRecipeIds?.[position] ?? null) } : item));
      })().catch(() => setStatusError('The pinned result could not be saved. Try pinning it again.')).finally(() => { gridOperation.current = false; gridOperationOwner.current = null; setGridBusy(false); });
      return;
    }
    if (action === 'result.rename') {
      setRenameDialog({ kind: 'result', id: tab.id, index, name: resultTabTitle(result, index, tab.resultTitles?.[index] ?? tab.resultCaptions?.[index]) });
      return;
    }
    const visible = tab.result.statements.map((_, position) => position).filter(position => !tab.hiddenResults?.includes(position));
    const closing = visible.filter(position => action === 'result.closeAll' || (action === 'result.closeOther' ? position !== index : action === 'result.closeUnpinned' ? !tab.pinnedResults?.includes(position) : position === index));
    if (closing.some(position => { const item = tab.result!.statements[position]; return item.edit && gridDrafts.current.has(item.edit.token); })) {
      setStatusError('Submit or revert pending grid edits before closing this result.'); return;
    }
    const current = tabId === currentId.current ? statementIndex : resultSelections.current.get(tabId)?.index ?? 0;
    const next = resultSelectionAfterClose(visible, current, closing);
    const hiddenResults = [...new Set([...(tab.hiddenResults ?? []), ...closing])];
    releaseGridResults(closing.flatMap(position => { const resultId = gridResultId(tab, position); return resultId ? [resultId] : []; }));
    setTabs(previous => previous.map(item => item.id === tab.id ? { ...item, hiddenResults, pinnedResultRecipes: item.pinnedResultRecipes?.filter(recipe => !closing.some(position => item.resultRecipeIds?.[position] === recipe.id)) } : item));
    if (tabId === currentId.current) {
      setStatementIndex(next ?? 0);
      if (next === null) setServiceOutput(true);
      document.getElementById(`result-tab-${tabId}-${next ?? 'output'}`)?.focus();
    } else resultSelections.current.set(tabId, { index: next ?? 0, output: next === null || !!resultSelections.current.get(tabId)?.output });
  }
  function chooseServicesVisibility(visible: boolean | null) {
    if (currentProject) {
      const key = `birdsql-services-view:${currentProject.id}`;
      if (visible === null) localStorage.removeItem(key);
      else localStorage.setItem(key, visible ? 'shown' : 'hidden');
    }
    setServerMonitor(current => current?.opensDock ? { ...current, opensDock: false } : current);
    setMaximizedLayout(current => current && { ...current, results: visible });
    setResultsVisible(visible);
  }

  function maximizeEditor() {
    if (maximizedLayout) { setSidebarVisible(maximizedLayout.sidebar); setRightPanel(maximizedLayout.right); setResultsVisible(maximizedLayout.results); setMaximizedLayout(null); }
    else { setMaximizedLayout({ sidebar: sidebarVisible, right: rightPanel, results: resultsOverride }); setSidebarVisible(false); setRightPanel(null); setResultsVisible(false); }
    editor.current?.focus();
  }

  async function openSqlFile() {
    if (fileBusy) return;
    setFileBusy(true);
    try {
    const response = await api.openSqlFile();
    if (!response.ok) { setStatusError(response.error.message); return; }
    if (!response.value) return;
    const file = response.value;
    const existing = tabs.find(tab => tab.path === file.path);
    if (existing) { selectTab(existing.id); return; }
    const tab = addTab(file.sql);
    if (!tab) return;
    setTabs(previous => previous.map(item => item.id === tab.id ? { ...item, name: sqlFileTabName(file.name), path: file.path } : item));
    } finally { setFileBusy(false); }
  }
  async function saveSqlFile(id = active?.id ?? '', saveAs = false) {
    const tab = tabs.find(item => item.id === id);
    if (!tab || fileBusy) return false;
    if (tab.definition) { setStatusError('Copy the read-only definition to a SQL file to save a separate script.'); return false; }
    setFileBusy(true);
    try {
    const response = await api.saveSqlFile(saveAs ? null : tab.path, tab.sql);
    if (!response.ok) { setStatusError(response.error.message); return false; }
    if (!response.value) return false;
    const file = response.value;
    setTabs(previous => previous.map(item => item.id === id ? { ...item, path: file.path, name: sqlFileTabName(file.name), savedSql: tab.sql } : item));
    return { ...tab, path: file.path, name: sqlFileTabName(file.name), savedSql: tab.sql };
    } finally { setFileBusy(false); }
  }
  function openSchemaTools(kind: 'design' | 'compare', sourceId: string | null, schema = active?.schemaName ?? selectedMetadata?.searchPath[0] ?? 'public', table?: string) {
    if (ddlExportBusy || !sourceId || !profilesRef.current.some(source => source.id === sourceId)) return;
    setSchemaTools({ kind, generation: projectGeneration.current, sources: structuredClone(profilesRef.current), sourceId, schema, table });
  }
  function openServerMonitor(sourceId: string | null) {
    const source = profilesRef.current.find(item => item.id === sourceId);
    if (!source || ddlExportBusy) return;
    if (maximizedLayout) maximizeEditor();
    setServerMonitor({ opensDock: true, sourceId: source.id, name: source.config.name, readOnly: !!source.config.readOnly, generation: projectGeneration.current, identity: sessionIdentity(source.config) });
    setShowMonitor(true);
  }
  function closeServerMonitor() {
    setServerMonitor(null);
    setShowMonitor(false);
    requestAnimationFrame(() => editor.current?.focus());
  }
  async function withToolSource<T>(sourceId: string, action: (config: ConnectionConfig) => Promise<Reply<T>>, monitor?: NonNullable<typeof serverMonitor>, lifetime?: AbortSignal): Promise<Reply<T>> {
    const captured = schemaTools?.sources.find(source => source.id === sourceId);
    const identity = monitor?.identity ?? (captured && sessionIdentity(captured.config));
    const generation = monitor?.generation ?? schemaTools?.generation;
    const source = profilesRef.current.find(item => item.id === sourceId);
    const current = () => !lifetime?.aborted && generation === projectGeneration.current && profilesRef.current.some(item => item.id === sourceId && sessionIdentity(item.config) === identity);
    if (!source || !current()) return { ok: false, error: { message: 'The project or data source changed. Reopen the tool.' } };
    if (sourceSettingsBlocked(source)) return { ok: false, error: { message: 'Review the imported connection in Data Sources before reading from it.' } };
    if (!await ensureCredentials(source)) return { ok: false, error: { message: 'Saved credentials could not be loaded. Check Keychain access and retry.' } };
    if (!current()) return { ok: false, error: { message: 'The data source changed while loading credentials.' } };
    return action(sourceConfig(source));
  }
  const loadToolSchema = (sourceId: string, schema: string): Promise<Reply<SchemaSnapshot>> => withToolSource(sourceId, config => loadSchemaStructure(config, schema));
  function openSchemaSql(sql: string, sourceId: string, schema: string) {
    const context = schemaTools;
    const captured = context?.sources.find(source => source.id === sourceId);
    const source = profilesRef.current.find(source => source.id === sourceId);
    if (!context || context.generation !== projectGeneration.current || !source || !captured || sessionIdentity(source.config) !== sessionIdentity(captured.config) || source.config.readOnly) { setStatusError('The target data source changed or is read-only. Reopen the schema tool.'); return; }
    if (addTab(sql, sourceId, schema, true)) { setSchemaTools(null); requestAnimationFrame(() => editor.current?.focus()); }
  }
  function openDdlExport(sourceId: string | null, scope: DdlScope = { kind: 'database' }) {
    if (ddlExportBusy || !sourceId) return;
    const source = profilesRef.current.find(item => item.id === sourceId);
    if (!source) return;
    setDdlExport({ sourceId, scope, generation: projectGeneration.current, target: sessionIdentity(source.config) });
  }
  async function trackDatabaseJob<T>(id: string, kind: BackgroundJobKind, sourceId: string, operation: () => Promise<Reply<T>>, cancel?: () => Promise<boolean | void>): Promise<Reply<T>> {
    const label = kind === 'ddl' ? 'Export DDL' : kind === 'backup' ? 'Back up database' : 'Restore database';
    activity.begin({ id, kind, label, origin: jobOrigin(sourceId), cancel });
    try {
      const response = await operation();
      if (!response.ok) activity.fail(id, errorText(response.error));
      else if (response.value === null) activity.canceled(id, 'No destination was selected.');
      else {
        const result = response.value as { path?: string; bytes?: number; warnings?: string };
        if (typeof result?.bytes === 'number') activity.update(id, { bytes: result.bytes });
        activity.finish(id, { path: result?.path, detail: result?.warnings });
      }
      return response;
    } catch {
      const message = `${label} could not be completed. Check the connection and retry.`;
      activity.fail(id, message);
      return { ok: false, error: { message } };
    }
  }
  async function exportDdl(options: DdlExportOptions): Promise<Reply<DdlExportResult | null>> {
    const request = ddlExport;
    const source = profilesRef.current.find(item => item.id === request?.sourceId);
    const current = () => !!request && request.generation === projectGeneration.current && profilesRef.current.some(item => item.id === request.sourceId && sessionIdentity(item.config) === request.target);
    if (!source || !current()) return { ok: false, error: { message: 'The selected data source changed. Close and reopen Export DDL.' } };
    return trackDatabaseJob(crypto.randomUUID(), 'ddl', source.id, async () => {
      if (sourceSettingsBlocked(source)) return { ok: false, error: { message: 'Review this imported connection in Data Sources before exporting DDL.' } };
      if (!await ensureCredentials(source)) return { ok: false, error: { message: 'Saved credentials could not be loaded. Check macOS Keychain access and retry.' } };
      if (!current()) return { ok: false, error: { message: 'The selected data source changed. Close and reopen Export DDL.' } };
      const response = await api.exportDdl(sourceConfig(source), options);
      return response.ok ? response : { ok: false, error: { ...response.error, message: connectionErrorText(response.error, source.config) } };
    });
  }
  function openPgTool(mode: 'backup' | 'restore', sourceId: string | null, scope: DdlScope = { kind: 'database' }) {
    if (ddlExportBusy || !sourceId) return;
    if (mode === 'restore' && (anySessionHasWork() || activity.hasActive())) { setStatusError('Finish background activity and commit, roll back, or revert pending changes before restoring a database.'); return; }
    const source = profilesRef.current.find(item => item.id === sourceId);
    if (mode === 'restore' && source?.config.readOnly) { setStatusError('This data source is read only. Use a writable data source to restore a database.'); return; }
    if (source) setPgTool({ mode, sourceId, scope, generation: projectGeneration.current, target: sessionIdentity(source.config) });
  }
  async function runPgTool<T>(requestId: string, execute: (config: ConnectionConfig) => Promise<Reply<T>>, restore: boolean): Promise<Reply<T>> {
    const request = pgTool;
    const source = profilesRef.current.find(item => item.id === request?.sourceId);
    const current = () => !!request && request.generation === projectGeneration.current && profilesRef.current.some(item => item.id === request.sourceId && sessionIdentity(item.config) === request.target);
    if (!source || !current()) return { ok: false, error: { message: 'The selected data source changed. Reopen PostgreSQL tools.' } };
    if (restore && source.config.readOnly) return { ok: false, error: { message: 'This data source is read only. Use a writable data source to restore a database.' } };
    return trackDatabaseJob(requestId, restore ? 'restore' : 'backup', source.id, async () => {
    if (sourceSettingsBlocked(source)) return { ok: false, error: { message: 'Review this imported connection in Data Sources before continuing.' } };
    if (!await ensureCredentials(source)) return { ok: false, error: { message: 'Saved credentials could not be loaded. Check macOS Keychain access and retry.' } };
    if (!current()) return { ok: false, error: { message: 'The selected data source changed. Reopen PostgreSQL tools.' } };
    if (restore) {
      if (anySessionHasWork()) return { ok: false, error: { message: 'Commit, roll back, or revert pending changes in every console before restoring.' } };
      if (connection) { const status = await syncTransaction(); if (!status.ok || transactionRef.current.state !== 'idle') return { ok: false, error: { message: 'The current transaction must be checked and finished before restoring.' } }; }
      if (connection && !await disconnect(false, true)) return { ok: false, error: { message: 'The current session could not be safely disconnected. Finish its pending work before restoring.' } };
    }
    const response = await execute(sourceConfig(source));
    if (restore && current()) setSchemaCache(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== source.id)));
    return response.ok ? response : { ok: false, error: { ...response.error, message: connectionErrorText(response.error, source.config) } };
    }, async () => { const response = await api.cancelDatabaseTool(requestId); if (!response.ok) throw new Error(errorText(response.error)); return response.value; });
  }
  const backupDatabase = (requestId: string, options: BackupOptions) => runPgTool(requestId, config => api.backupDatabase(requestId, config, options), false);
  const restoreDatabase = (requestId: string, options: RestoreOptions): Promise<Reply<RestoreResult>> => runPgTool(requestId, config => databaseApi.restoreDatabase(requestId, config, options), true);
  async function copyText(text: string) {
    const response = await api.copyText(text);
    if (!response.ok) setStatusError(response.error.message);
    return response.ok;
  }
  async function readText() { const response = await api.readText(); if (!response.ok) { setStatusError(response.error.message); throw new Error(response.error.message); } return response.value; }
  function nextQuery(direction: number) { if (tabs.length) selectTab(tabs[(tabs.findIndex(tab => tab.id === active?.id) + direction + tabs.length) % tabs.length].id); }
  function navigationOrigin(): NavigationOrigin | null {
    if (!active) return null;
    const source = profilesRef.current.find(source => source.id === active.dataSourceId);
    return { tabId: active.id, sql: active.sql, sourceId: active.dataSourceId ?? null, schemaName: active.schemaName ?? null, sourceTarget: source ? sessionIdentity(source.config) : '', generation: projectGeneration.current, ...editor.current?.location() ?? { from: 0, to: 0 } };
  }
  function navigationOwnerCurrent(owner: NavigationOrigin, requireActive = true) {
    const tab = tabsRef.current.find(tab => tab.id === owner.tabId);
    const source = profilesRef.current.find(source => source.id === owner.sourceId);
    return !closingRef.current && owner.generation === projectGeneration.current && (!requireActive || currentId.current === owner.tabId) && tab?.sql === owner.sql && (tab?.dataSourceId ?? null) === owner.sourceId && (tab?.schemaName ?? null) === owner.schemaName && (source ? sessionIdentity(source.config) : '') === owner.sourceTarget && (!tab?.definition || tab.definition.sourceTarget === owner.sourceTarget);
  }
  function rememberNavigation(owner: NavigationOrigin) {
    setNavigationHistory(previous => ({ back: [...previous.back, owner].slice(-100), forward: [] }));
  }
  function selectNavigation(owner: NavigationOrigin) {
    if (!navigationOwnerCurrent(owner, false)) { setStatusError('This navigation location changed or was closed.'); return; }
    setEditorSelection({ tabId: owner.tabId, from: owner.from, to: owner.to, id: ++editorSelectionSequence.current });
    selectTab(owner.tabId, true);
  }
  function navigateHistory(direction: 'back' | 'forward') {
    invalidateCatalog();
    const destination = navigationHistory[direction].at(-1);
    const current = navigationOrigin();
    if (!destination || !current) return;
    const other = direction === 'back' ? 'forward' : 'back';
    setNavigationHistory(previous => ({ ...previous, [direction]: previous[direction].slice(0, -1), [other]: [...previous[other], current].slice(-100) }));
    selectNavigation(destination);
  }
  function invalidateCatalog() {
    usageAbort.current?.abort(); usageSequence.current++; usageNavigationSequence.current++; usageNavigationBusy.current = false;
    catalogSequence.current++;
    pendingCatalogRequest.current = null;
    setDefinitionLoading(false);
  }
  async function loadCatalog(request: CatalogRequest, supplied?: ConnectionConfig) {
    const { owner, symbol, kind } = request;
    const target = definitionTarget(symbol);
    const source = profilesRef.current.find(source => source.id === owner.sourceId);
    if (!target || !source || !navigationOwnerCurrent(owner)) return false;
    pendingCatalogRequest.current = request;
    if (sourceSettingsBlocked(source)) { setUsagesPopup(null); reviewSourceSettings(source, { sourceId: source.id, kind }); return false; }
    const sequence = ++catalogSequence.current;
    if (kind === 'definition') setDefinitionLoading(true);
    try {
      if ((!supplied && !await ensureCredentials(source)) || sequence !== catalogSequence.current || !navigationOwnerCurrent(owner)) return false;
      const config = supplied ?? sourceConfig(source);
      const response = kind === 'definition' ? await api.objectDefinition(config, target) : await api.objectUsages(config, target);
      if (sequence !== catalogSequence.current || !navigationOwnerCurrent(owner)) return false;
      if (!response.ok) {
        const message = connectionErrorText(response.error, config);
        if (['28P01', 'SSH_AUTH_FAILED', 'SSH_HOST_KEY_UNKNOWN'].includes(response.error.code ?? '')) { setUsagesPopup(null); navigationFailure(response.error, source, kind); }
        else { pendingCatalogRequest.current = null; if (kind === 'usages') setUsagesPopup(previous => previous ? { ...previous, loading: false, error: message } : null); else setStatusError(message); }
        return false;
      }
      pendingCatalogRequest.current = null;
      if (kind === 'usages') {
        setUsagesPopup(previous => previous?.owner === owner ? { ...previous, loading: false, catalog: response.value as ObjectUsages } : previous);
        return true;
      }
      const definition = response.value as ObjectDefinition;
      const key = definitionKey(owner.sourceTarget, definition.target);
      const previous = tabsRef.current.find(tab => tab.definition && definitionKey(tab.definition.sourceTarget, tab.definition.target) === key);
      const tab: Tab = { ...newTab(0, definition.sql), id: previous?.sql === definition.sql ? previous.id : crypto.randomUUID(), name: definition.title, savedSql: definition.sql, dataSourceId: source.id, schemaName: target.schema, definition: { ...definition, sourceTarget: owner.sourceTarget } };
      rememberNavigation(owner);
      if (previous && previous.sql !== definition.sql) editorStates.current.delete(previous.id);
      publishTabs(tabs => [...tabs.filter(item => item.id !== tab.id && item.id !== previous?.id), tab]);
      setEditorSelection({ tabId: tab.id, from: definition.range?.from ?? 0, to: definition.range?.to ?? 0, id: ++editorSelectionSequence.current });
      selectTab(tab.id, true);
      setStatusError('');
      return true;
    } catch {
      if (sequence === catalogSequence.current && navigationOwnerCurrent(owner)) {
        const message = 'The database definition service could not be reached. Try again.';
        if (kind === 'usages') setUsagesPopup(previous => previous ? { ...previous, loading: false, error: message } : null);
        else setStatusError(message);
      }
      return false;
    } finally { if (sequence === catalogSequence.current) setDefinitionLoading(false); }
  }
  function openUsageDocuments(owner: NavigationOrigin): SqlUsageDocument[] {
    return tabsRef.current.filter(tab => !tab.definition || tab.definition.sourceTarget === owner.sourceTarget).map(tab => {
      const metadata = tab.dataSourceId ? sourceMetadata[tab.dataSourceId] ?? null : null;
      return { id: tab.id, name: `${tab.name}.sql`, path: tab.path ?? undefined, sourceId: tab.dataSourceId ?? null, sql: tab.sql, kind: tab.definition ? 'ddl' : tab.path ? 'file' : 'console', declarations: tab.definition?.declarations, metadata: metadata && tab.schemaName ? { ...metadata, searchPath: [tab.schemaName] } : metadata };
    });
  }
  async function refreshProjectFiles() {
    const generation = projectGeneration.current, projectId = currentProject?.id, sequence = ++projectFilesSequence.current;
    if (!projectId) return null;
    setProjectFilesLoading(true); setProjectFilesError('');
    const response = await api.projectSqlFiles(tabsRef.current.flatMap(tab => tab.path ? [tab.path] : []));
    if (generation !== projectGeneration.current || sequence !== projectFilesSequence.current) return null;
    setProjectFilesLoading(false);
    if (!response.ok) { setProjectFilesError(response.error.message); return null; }
    if (!response.value || response.value.projectId !== projectId) { setProjectFilesError('The SQL folder response does not belong to this project.'); return null; }
    setProjectFiles(response.value);
    return response.value;
  }
  async function changeProjectFolder(remove?: string) {
    if (fileBusy || !currentProject) return;
    const generation = projectGeneration.current, projectId = currentProject.id, popup = usagesPopup;
    projectFilesSequence.current++;
    setFileBusy(true); setProjectFilesLoading(false); setProjectFilesError('');
    try {
      const response = remove ? await api.removeProjectSqlFolder(remove) : await api.addProjectSqlFolder();
      if (generation !== projectGeneration.current) return;
      if (!response.ok) { setProjectFilesError(response.error.message); if (popup) setUsagesPopup(previous => previous?.owner === popup.owner ? { ...previous, diskError: response.error.message } : previous); return; }
      if (response.value.projectId !== projectId) { setProjectFilesError('The SQL folder response does not belong to this project.'); return; }
      setProjectFiles(response.value);
      if (popup && popup.searchId === usageSequence.current && navigationOwnerCurrent(popup.owner)) { void loadUsageFiles(popup.symbol, popup.owner, projectId, popup.searchId); }
      else await refreshProjectFiles();
    } finally { if (generation === projectGeneration.current) setFileBusy(false); }
  }
  async function openProjectFile(path: string) {
    if (fileBusy || !currentProject) return;
    const projectId = currentProject.id, generation = projectGeneration.current, ticket = navigationInteraction.current, owner = navigationOrigin();
    const existing = tabsRef.current.find(tab => tab.path && (projectFiles?.aliases[tab.path] ?? tab.path) === path);
    if (existing) { selectTab(existing.id); return; }
    setFileBusy(true); setProjectFilesError('');
    try {
      const response = await api.readProjectSqlFile(path);
      if (generation !== projectGeneration.current || ticket !== navigationInteraction.current || (owner ? !navigationOwnerCurrent(owner) : !!currentId.current)) return;
      if (!response.ok) { setProjectFilesError(response.error.message); return; }
      if (response.value.projectId !== projectId || response.value.path !== path) { setProjectFilesError('The SQL file identity changed. Refresh the project folders.'); return; }
      const opened = tabsRef.current.find(tab => tab.path && (projectFiles?.aliases[tab.path] ?? tab.path) === response.value.path);
      if (opened) { selectTab(opened.id); return; }
      const sql = response.value.sql.replace(/\r\n?/g, '\n');
      const tab: Tab = { ...newTab(nextTabNumber.current++, sql), name: sqlFileTabName(response.value.name), path: response.value.path, dataSourceId: selectedSourceId, schemaName: active?.schemaName ?? null };
      publishTabs(previous => [...previous, tab]); selectTab(tab.id);
    } finally { if (generation === projectGeneration.current) setFileBusy(false); }
  }
  async function loadUsageFiles(symbol: SqlSymbol, owner: NavigationOrigin, projectId: string, searchId: number, preserveError = '') {
    if (searchId !== usageSequence.current || !navigationOwnerCurrent(owner)) return;
    setUsagesPopup(previous => previous?.owner === owner ? { ...previous, diskLoading: true, diskError: preserveError || undefined } : previous);
    const controller = new AbortController(); usageAbort.current?.abort(); usageAbort.current = controller;
    const valid = () => !controller.signal.aborted && searchId === usageSequence.current && navigationOwnerCurrent(owner);
    try {
      const response = await api.projectSqlFiles(tabsRef.current.flatMap(tab => tab.path ? [tab.path] : []));
      if (!valid()) return;
      if (!response.ok || !response.value || response.value.projectId !== projectId) {
        const error = response.ok ? 'The SQL folder response does not belong to this project.' : response.error.message;
        setUsagesPopup(previous => previous?.owner === owner ? { ...previous, diskLoading: false, diskError: error } : previous); return;
      }
      const snapshot = response.value;
      setProjectFiles(snapshot);
      const metadata = owner.sourceId ? sourceMetadata[owner.sourceId] ?? null : null;
      const boundMetadata = metadata && owner.schemaName ? { ...metadata, searchPath: [owner.schemaName] } : metadata;
      const documents = mergeSqlUsageDocuments(openUsageDocuments(owner), snapshot.files, snapshot.aliases, owner.sourceId, boundMetadata);
      const result = await findSqlUsagesAsync({ documentId: owner.tabId, sourceId: owner.sourceId, symbol }, documents, { signal: controller.signal, onProgress: result => {
        if (valid()) setUsagesPopup(previous => previous?.owner === owner ? { ...previous, diskProgress: result.searchedDocuments, documents, roots: snapshot.roots, aliases: snapshot.aliases, diskWarnings: snapshot.warnings, diskTruncated: snapshot.truncated } : previous);
      } });
      if (valid()) setUsagesPopup(previous => previous?.owner === owner ? { ...previous, result, documents, diskLoading: false, diskError: preserveError || undefined, roots: snapshot.roots, aliases: snapshot.aliases, diskWarnings: snapshot.warnings, diskTruncated: snapshot.truncated } : previous);
    } catch (error) {
      if (valid()) setUsagesPopup(previous => previous?.owner === owner ? { ...previous, diskLoading: false, diskError: error instanceof Error ? error.message : 'Project SQL files could not be searched.' } : previous);
    }
  }
  function findUsages(symbol: SqlSymbol, owner = navigationOrigin(), load = true) {
    if (!owner || !navigationOwnerCurrent(owner) || !currentProject) return;
    invalidateCatalog();
    const searchId = usageSequence.current;
    const documents = openUsageDocuments(owner);
    const result = findSqlUsages({ documentId: owner.tabId, sourceId: owner.sourceId, symbol }, documents, { maxDocuments: 100, maxBytes: 2_097_152, maxIdentifiers: 10_000 });
    const catalog = !symbol.range && !!definitionTarget(symbol) && !!owner.sourceId;
    setSymbolPopup(null); setStatusError('');
    setUsagesPopup({ symbol, owner, projectId: currentProject.id, documents, result, loading: catalog, diskLoading: !symbol.range || result.truncated, diskProgress: 0, diskWarnings: [], roots: [], aliases: {}, diskTruncated: false, searchId });
    if (!symbol.range) void loadUsageFiles(symbol, owner, currentProject.id, searchId);
    else if (result.truncated) {
      const controller = new AbortController(); usageAbort.current = controller;
      void findSqlUsagesAsync({ documentId: owner.tabId, sourceId: owner.sourceId, symbol }, documents, { signal: controller.signal, onProgress: progress => {
        if (!controller.signal.aborted && searchId === usageSequence.current && navigationOwnerCurrent(owner)) setUsagesPopup(previous => previous?.owner === owner ? { ...previous, diskProgress: progress.searchedDocuments } : previous);
      } }).then(result => { if (!controller.signal.aborted && searchId === usageSequence.current && navigationOwnerCurrent(owner)) setUsagesPopup(previous => previous?.owner === owner ? { ...previous, result, diskLoading: false } : previous); }).catch(() => {});
    }
    if (catalog && load) void loadCatalog({ kind: 'usages', symbol, owner });
  }
  async function navigateUsage(usage: SqlUsage) {
    const popup = usagesPopup, document = popup?.documents.find(document => document.id === usage.documentId);
    if (!popup || !document || usageNavigationBusy.current || !navigationOwnerCurrent(popup.owner)) return;
    const navigationTicket = ++usageNavigationSequence.current;
    const valid = () => navigationTicket === usageNavigationSequence.current && popup.searchId === usageSequence.current && navigationOwnerCurrent(popup.owner);
    const fail = (message: string) => { if (valid()) { setUsagesPopup(previous => previous?.owner === popup.owner ? { ...previous, navigating: false, diskError: message } : previous); if (document.path) void loadUsageFiles(popup.symbol, popup.owner, popup.projectId, popup.searchId, message); } };
    usageNavigationBusy.current = true;
    setUsagesPopup(previous => previous?.owner === popup.owner ? { ...previous, navigating: true } : previous);
    try {
      let latest = tabsRef.current.find(tab => tab.id === document.id || document.path && tab.path && (popup.aliases[tab.path] ?? tab.path) === document.path);
      let currentSql = latest?.sql ?? document.sql;
      if (!latest && document.path) {
        const response = await api.readProjectSqlFile(document.path);
        if (!valid()) return;
        if (!response.ok) { fail(response.error.message); return; }
        if (response.value.projectId !== popup.projectId || response.value.path !== document.path) { fail('The SQL file identity changed. Refresh Find Usages.'); return; }
        currentSql = response.value.sql;
        latest = tabsRef.current.find(tab => tab.path && (popup.aliases[tab.path] ?? tab.path) === document.path);
        if (latest) currentSql = latest.sql;
      }
      if (!valid()) return;
      if (latest && (latest.dataSourceId ?? (latest.path ? popup.owner.sourceId : null)) !== usage.sourceId) { fail('This file now uses another data source. Refresh Find Usages.'); return; }
      const moved = relocateSqlUsage({ documentId: popup.owner.tabId, sourceId: popup.owner.sourceId, symbol: popup.symbol }, document, usage, currentSql);
      if (!moved) { fail('This SQL file changed and the reference is no longer uniquely identifiable. Refresh Find Usages.'); return; }
      if (!latest) {
        if (!document.path) { fail('This SQL document was closed. Refresh Find Usages.'); return; }
        const sql = currentSql.replace(/\r\n?/g, '\n');
        latest = { ...newTab(nextTabNumber.current++, sql), name: sqlFileTabName(document.name), path: document.path, dataSourceId: popup.owner.sourceId, schemaName: popup.owner.schemaName };
        const created = latest; publishTabs(previous => [...previous, created]);
      }
      rememberNavigation(popup.owner);
      setUsagesPopup(null); invalidateCatalog();
      const destinationSource = profilesRef.current.find(source => source.id === latest!.dataSourceId);
      selectNavigation({ ...popup.owner, tabId: latest.id, sql: latest.sql, sourceId: latest.dataSourceId ?? null, sourceTarget: destinationSource ? sessionIdentity(destinationSource.config) : '', schemaName: latest.schemaName ?? null, from: moved.from, to: moved.to });
    } finally { if (navigationTicket === usageNavigationSequence.current) usageNavigationBusy.current = false; if (valid()) setUsagesPopup(previous => previous?.owner === popup.owner ? { ...previous, navigating: false } : previous); }
  }
  function navigateCatalogUsage(usage: ObjectUsage) {
    const owner = usagesPopup?.owner;
    if (!owner || !navigationOwnerCurrent(owner)) return;
    setUsagesPopup(null); invalidateCatalog();
    void loadCatalog({ kind: 'definition', symbol: definitionSymbol(usage.target, selectedMetadata), owner });
  }
  function navigateSymbol(symbol: SqlSymbol, selectIn = false) {
    invalidateCatalog();
    setSymbolPopup(null);
    const owner = navigationOrigin();
    if (!owner) return;
    if (symbol.range && !selectIn) {
      if (owner.from >= symbol.range.from && owner.to <= symbol.range.to) { findUsages(symbol, owner); return; }
      rememberNavigation(owner);
      setEditorSelection({ tabId: owner.tabId, from: symbol.range.from, to: symbol.range.to, id: ++editorSelectionSequence.current });
      return;
    }
    if (!selectIn) {
      const location = editor.current?.location();
      if (active?.definition && location && definitionDeclarations(active.definition, selectedMetadata).some(item => location.from >= item.from && location.to <= item.to)) { findUsages(symbol, owner); return; }
      if (!definitionTarget(symbol) || !owner.sourceId) { setStatusError('This symbol has no database definition.'); return; }
      void loadCatalog({ kind: 'definition', symbol, owner });
      return;
    }
    const sourceId = selectedSourceId ?? (connection ? displayProfileId ?? 'session' : null);
    if (!sourceId || !symbol.schema || !['table', 'column', 'routine', 'type'].includes(symbol.kind)) {
      setStatusError('This symbol has no cached database declaration.');
      requestAnimationFrame(() => editor.current?.focus());
      return;
    }
    revealSidebar('database'); setStatusError('');
    setExplorerReveal({ requestId: ++revealSequence.current, sourceId, schema: symbol.tableInfo?.schema ?? symbol.schema, table: symbol.kind === 'column' ? symbol.tableInfo?.name ?? symbol.table : symbol.kind === 'table' ? symbol.tableInfo?.name ?? symbol.name : undefined, column: symbol.kind === 'column' ? symbol.columnInfo?.name ?? symbol.name : undefined, routine: symbol.routineInfo ? { name: symbol.routineInfo.name, arguments: symbol.routineInfo.arguments } : undefined, type: symbol.kind === 'type' ? symbol.name : undefined });
  }
  function showSqlSymbol(mode: 'documentation' | 'declaration' | 'usages', selectIn: boolean, focus: Element | null | undefined) {
    if (!active || !focus?.closest('.cm-editor') || completionSettingsOpen || about || help) return;
    invalidateCatalog();
    const symbols = (editor.current?.symbols() ?? []).flatMap(symbol => {
      if (!selectIn) return [symbol];
      if (symbol.kind === 'alias' && symbol.tableInfo) return [{ ...symbol, kind: 'table' as const, name: symbol.tableInfo.name, schema: symbol.tableInfo.schema, range: undefined }];
      return ['table', 'column', 'routine', 'type'].includes(symbol.kind) && symbol.schema ? [symbol] : [];
    });
    if (!symbols.length) { setStatusError('No cached SQL declaration was found at the caret.'); return; }
    setStatusError('');
    if (mode === 'usages' && symbols.length === 1) findUsages(symbols[0]);
    else if (mode === 'declaration' && symbols.length === 1) navigateSymbol(symbols[0], selectIn);
    else setSymbolPopup({ symbols, mode, selectIn });
  }
  function command(id: string, fromMenu = false) {
    navigationInteraction.current++;
    const focused = document.activeElement;
    const commandFocus = focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement ? focused : focused?.closest('[role="menu"], [role="menubar"], .action-menu, .find-action-popup') ? lastContentFocus.current?.element : focused;
    if (commandFocus?.closest('.claude-panel-slot')) {
      const terminal = commandFocus.closest('.xterm');
      if (terminal && ['edit.copy', 'edit.paste', 'edit.selectAll'].includes(id)) {
        terminal.dispatchEvent(new CustomEvent('birdsql-terminal-edit', { detail: id, bubbles: true }));
      }
      if (/^(run|code|grid|edit)\./.test(id) || ['navigate.gotoLine', 'navigate.declaration', 'navigate.findUsages', 'navigate.selectInDatabase'].includes(id)) return;
    }
    const historyAction = id === 'edit.undo' || id === 'edit.redo';
    if (historyAction && (!(commandFocus instanceof Node) || !workbench.current?.contains(commandFocus))) return;
    if (historyAction && (commandFocus instanceof HTMLInputElement || commandFocus instanceof HTMLTextAreaElement)) {
      const textual = commandFocus instanceof HTMLTextAreaElement || ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(commandFocus.type);
      if (textual && commandFocus.isConnected && !commandFocus.matches(':disabled') && !commandFocus.readOnly && !commandFocus.closest('[inert]')) {
        commandFocus.focus({ preventScroll: true });
        document.execCommand(id.slice(5));
      }
      return;
    }
    if (foregroundResultExports.current.size) return;
    if (id === 'file.quit') { void api.requestQuit().then(response => { if (!response.ok) setStatusError(response.error.message); }); return; }
    if (id === 'run.cancel' && gridOperation.current) { void cancel(); return; }
    if ((pgTool || ddlExport) && !id.startsWith('edit.')) return;
    if (gettingStartedOpen || diagnosticsOpen || aiSettingsOpen || findAction || usagesPopup || about || completionSettingsOpen || preferencesOpen || projectTransfer || executionChooser || parameterRequest || analyzeRequest || schemaTools) return;
    if (commandFocus?.closest('.assistant-chat')) {
      if (id === 'run.statement') { commandFocus.closest('form')?.requestSubmit(); return; }
      if (id.startsWith('run.') || id.startsWith('code.') || ['edit.find', 'edit.replace', 'navigate.gotoLine', 'navigate.declaration', 'navigate.findUsages', 'navigate.selectInDatabase'].includes(id)) return;
    }
    if ((id === 'navigate.nextTab' || id === 'navigate.previousTab') && commandFocus?.closest('.results-panel')) {
      if (!active || modal || renameDialog || sourceCredentials) return;
      const indices: (number | null)[] = [null, ...visibleResults.map(item => item.index)];
      const position = indices.indexOf(serviceOutput ? null : selectedResult?.index ?? null);
      const next = indices[(position + (id === 'navigate.nextTab' ? 1 : -1) + indices.length) % indices.length];
      selectResult(active.id, next);
      requestAnimationFrame(() => document.getElementById(`result-tab-${active.id}-${next ?? 'output'}`)?.focus());
      return;
    }
    if (id === 'file.closeTab' && resultMenu) {
      if (!modal && !usagesPopup && !symbolPopup && !sourceCredentials && !renameDialog && !unsavedTab && !projectDialog) { setResultMenu(null); resultTabAction('result.close', resultMenu.tabId, resultMenu.index); }
      return;
    }
    if (id === 'file.closeTab' && commandFocus?.closest('.results-panel')) {
      if (!modal && !usagesPopup && !symbolPopup && !sourceCredentials && !renameDialog && !unsavedTab && !projectDialog && active && !serviceOutput && selectedResult) resultTabAction('result.close', active.id, selectedResult.index);
      return;
    }
    if (closingRef.current || sourceMutation.current || (gridOperation.current && !(commandFocus?.closest('.cm-editor') && ['edit.copy', 'edit.selectAll'].includes(id))) || updates.open || recoveryTabId || pgTool || ddlExport || assistantContext || modal || symbolPopup || usagesPopup || sourceCredentials || renameDialog || unsavedTab || projectDialog || gotoPosition !== null || projects.lockedRef.current || !projects.ready) return;
    setContextMenu(null); setSourceMenu(false); setResultMenu(null);
    if ((id.startsWith('edit.') || id === 'run.statement' || id === 'grid.submit') && (fromMenu || document.activeElement?.closest('[role="menu"], [role="menubar"], .action-menu'))) {
      const remembered = lastContentFocus.current;
      const target = remembered?.element.isConnected ? remembered.element : remembered?.fallback;
      if (target?.isConnected) {
        const selection = target instanceof HTMLInputElement ? [target.selectionStart, target.selectionEnd] : null;
        target.focus();
        if (selection && target instanceof HTMLInputElement) target.setSelectionRange(selection[0], selection[1]);
      }
    }
    const input = document.activeElement;
    if ((input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) && ['edit.cut', 'edit.copy', 'edit.paste', 'edit.selectAll'].includes(id) && (!input.closest('.editable-results') || id === 'edit.cut')) {
      if (id === 'edit.selectAll') { input.select(); return; }
      const value = input.value, from = input.selectionStart, to = input.selectionEnd;
      if (from === null || to === null) return;
      if (id === 'edit.copy') { void copyText(value.slice(from, to)); return; }
      if (input.disabled || input.readOnly) return;
      const replace = (text: string) => {
        if (!input.isConnected || input.value !== value || input.selectionStart !== from || input.selectionEnd !== to) return;
        const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(input, value.slice(0, from) + text + value.slice(to));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus(); input.setSelectionRange(from + text.length, from + text.length);
      };
      if (id === 'edit.cut') { if (from !== to) void copyText(value.slice(from, to)).then(copied => { if (copied) replace(''); }); }
      else void readText().then(replace).catch(() => {});
      return;
    }
    if (active?.definition && ['edit.cut', 'edit.paste', 'edit.undo', 'edit.redo', 'edit.replace', 'code.format', 'code.toggleComment', 'code.complete', 'code.completeSmart'].includes(id) && commandFocus?.closest('.cm-editor')) return;
    if (id.startsWith('edit.') && document.activeElement?.closest('.explorer-tree')) {
      window.dispatchEvent(new CustomEvent('birdsql-explorer-command', { detail: { command: id, handled: false } }));
      return;
    }
    const gridFocused = !!document.activeElement?.closest('.editable-results');
    if (id === 'grid.submit' || (gridFocused && (id === 'run.statement' || id.startsWith('edit.')))) {
      const detail = { command: id === 'grid.submit' || id === 'run.statement' ? 'submit' : id, handled: false };
      window.dispatchEvent(new CustomEvent('birdsql-grid-command', { detail }));
      if (id === 'grid.submit' && !detail.handled && active && statement?.edit) {
        const draft = gridDrafts.current.get(statement.edit.token);
        if (draft) void submitGridDraft(active.id, statement, draft);
      }
      return;
    }
    if (historyAction && !commandFocus?.closest('.cm-editor')) return;
    switch (id) {
      case 'app.preferences': setPreferencesOpen(true); break;
      case 'file.importProject':
      case 'file.exportProject': if (!projectBusy && currentProject) setProjectTransfer({ mode: id === 'file.importProject' ? 'import' : 'export', project: { ...currentProject, ...projectSnapshot } }); break;
      case 'file.newProject': if (!projectBusy) setProjectDialog('new'); break;
      case 'file.openProject': if (!projectBusy) setProjectsOpen(true); break;
      case 'file.openProjectWindow': if (!projectBusy) { setProjectWindowMode(true); setProjectsOpen(true); } break;
      case 'file.renameProject': if (!projectBusy) setProjectDialog('rename'); break;
      case 'file.removeProject': if (!projectBusy && (projects.workspace?.projects.length ?? 0) > 1) setProjectDialog('remove'); break;
      case 'file.newQuery': addTab(); break;
      case 'file.newSession': addTab(undefined, selectedSourceId, active?.schemaName ?? null, true); break;
      case 'file.newSql': addTab(''); break;
      case 'schema.newTable': addTab('CREATE TABLE public.new_table (\n    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY\n);\n'); break;
      case 'schema.newView': addTab('CREATE VIEW public.new_view AS\nSELECT 1 AS value;\n'); break;
      case 'schema.newSchema': addTab('CREATE SCHEMA new_schema;\n'); break;
      case 'file.openSql': void openSqlFile(); break;
      case 'file.saveSql': void saveSqlFile(); break;
      case 'file.saveSqlAs': if (active) void saveSqlFile(active.id, true); break;
      case 'file.closeTab': if (active) closeTab(active.id); break;
      case 'file.closeOtherTabs': closeTabGroup('other'); break;
      case 'file.closeAllTabs': closeTabGroup('all'); break;
      case 'file.closeUnpinnedTabs': closeTabGroup('unpinned'); break;
      case 'file.pinTab': pinTab(); break;
      case 'file.closeUnmodifiedTabs': closeTabGroup('unmodified'); break;
      case 'file.closeTabsLeft': closeTabGroup('left'); break;
      case 'file.closeTabsRight': closeTabGroup('right'); break;
      case 'file.reopenTab': reopenTab(); break;
      case 'file.newConnection': setManagerInitialTab('general'); setManagerId(null); setConfig(defaultConnection); setConnectError(''); setSshHostKey(null); setModal(true); break;
      case 'edit.undo': editor.current?.command('undo'); break;
      case 'edit.redo': editor.current?.command('redo'); break;
      case 'edit.find': editor.current?.command('find'); break;
      case 'edit.replace': editor.current?.command('replace'); break;
      case 'edit.selectAll': editor.current?.command('selectAll'); break;
      case 'edit.cut': void editor.current?.cutToClipboard(copyText); break;
      case 'edit.paste': void editor.current?.pasteFromClipboard(readText).catch(() => {}); break;
      case 'tools.chooseSource': if (!active?.definition) setSourceMenu(true); break;
      case 'run.choose': chooseExecution(); break;
      case 'edit.copy': void copyText(editor.current?.clipboardText() ?? ''); break;
      case 'code.complete': editor.current?.complete(); break;
      case 'code.completeSmart': editor.current?.complete(true); break;
      case 'code.completionSettings': setCompletionSettingsOpen(true); break;
      case 'code.format': editor.current?.command('format'); break;
      case 'code.toggleComment': editor.current?.command('comment'); break;
      case 'code.fold': editor.current?.command('fold'); break;
      case 'code.unfold': editor.current?.command('unfold'); break;
      case 'code.foldAll': editor.current?.command('foldAll'); break;
      case 'code.unfoldAll': editor.current?.command('unfoldAll'); break;
      case 'navigate.gotoLine': if (active) setGotoPosition(`${cursor.line}:${cursor.column}`); break;
      case 'navigate.declaration': showSqlSymbol('declaration', false, commandFocus); break;
      case 'navigate.findUsages': showSqlSymbol('usages', false, commandFocus); break;
      case 'navigate.back': navigateHistory('back'); break;
      case 'navigate.forward': navigateHistory('forward'); break;
      case 'navigate.selectInDatabase': showSqlSymbol('declaration', true, commandFocus); break;
      case 'code.documentation': showSqlSymbol('documentation', false, commandFocus); break;
      case 'view.maximizeEditor': maximizeEditor(); break;
      case 'view.database': revealSidebar('database'); break;
      case 'view.ai': setRightPanel(rightPanel === 'ai' ? null : 'ai'); break;
      case 'ai.settings': setAiSettingsOpen(true); break;
      case 'ai.toggleInline': ai.setInlineEnabled(!ai.inlineEnabled); break;
      case 'view.files': setRightPanel(rightPanel === 'files' ? null : 'files'); break;
      case 'view.structure': setRightPanel(rightPanel === 'structure' ? null : 'structure'); break;
      case 'view.history': revealSidebar('history'); break;
      case 'view.toggleExplorer': revealSidebar(sidebar, true); break;
      case 'view.toggleResults': chooseServicesVisibility(!resultsVisible); break;
      case 'view.autoResults': chooseServicesVisibility(null); break;
      case 'view.toggleServiceTree': setServicesTreeVisible(!servicesTreeVisible); break;
      case 'view.toggleTheme': setTheme(theme === 'dark' ? 'light' : 'dark'); break;
      case 'view.editorZoomIn': setEditorFontSize(size => Math.min(22, size + 1)); break;
      case 'view.editorZoomOut': setEditorFontSize(size => Math.max(10, size - 1)); break;
      case 'view.editorZoomReset': setEditorFontSize(13); break;
      case 'navigate.findAction': setActionQuery(''); setActionIndex(0); setFindAction(true); break;
      case 'navigate.focusEditor': editor.current?.focus(); break;
      case 'navigate.focusExplorer': revealSidebar('database'); requestAnimationFrame(() => (document.querySelector<HTMLElement>('.explorer-tree [role=treeitem][aria-selected="true"]') ?? document.querySelector<HTMLElement>('.explorer-tree [role=treeitem]'))?.focus()); break;
      case 'navigate.nextTab': nextQuery(1); break;
      case 'navigate.previousTab': nextQuery(-1); break;
      case 'grid.commit': void finishGridTransaction(true); break;
      case 'grid.rollback': void finishGridTransaction(false); break;
      case 'run.statement': void run(); break;
      case 'run.all': void run('all'); break;
      case 'run.explain': void explain(); break;
      case 'run.analyze': void explain(true); break;
      case 'tools.tableDesigner': openSchemaTools('design', selectedSourceId ?? profileId); break;
      case 'tools.serverActivity': openServerMonitor(selectedSourceId ?? profileId); break;
      case 'tools.compareSchemas': openSchemaTools('compare', selectedSourceId ?? profileId ?? profilesRef.current[0]?.id ?? null); break;
      case 'run.cancel': if (running) void cancel(); break;
      case 'tools.dataSources': manage(); break;
      case 'tools.refreshSchema': if (!running && !refreshing) { if (selectedSourceId ?? profileId) void introspectSource((selectedSourceId ?? profileId)!, true); else if (connection) void refreshSchema(); } break;
      case 'tools.disconnect': if (connection && !running && !refreshing) void disconnect(); break;
      case 'help.shortcuts': setHelp(true); break;
      case 'help.checkUpdates': void updates.check(); break;
      case 'file.backupDatabase': openPgTool('backup', selectedSourceId ?? profileId); break;
      case 'file.restoreDatabase': openPgTool('restore', selectedSourceId ?? profileId); break;
      case 'file.exportDdl': openDdlExport(selectedSourceId ?? profileId); break;
      case 'query.assistant': void openAssistant(); break;
      case 'query.explain': void openAssistant('explain'); break;
      case 'query.fix': void openAssistant('fix'); break;
      case 'query.modify': void openAssistant('modify'); break;
      case 'help.about': setAbout(true); break;
      case 'help.documentation': setGettingStartedOpen(true); break;
      case 'help.diagnostics': setDiagnosticsOpen(true); break;
    }
  }
  commandHandler.current = command;
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<string>('menu-action', event => { const time = performance.now(); if (lastShortcut.current.source === 'keyboard' && lastShortcut.current.id === event.payload && time - lastShortcut.current.time < 150) return; lastShortcut.current = { id: event.payload, time, source: 'native' }; commandHandler.current(event.payload); }).then(stop => { if (disposed) stop(); else unlisten = stop; }).catch(() => setStatusError('Application menus could not be connected. Use the workspace menu while reconnecting.'));
    return () => { disposed = true; unlisten?.(); };
  }, []);
  const busy = databaseSession.exporting || loadingCredentials > 0 || connecting || gridBusy || pageBusy || !!running || refreshing || projects.switching || closing || !projects.ready;
  const paneNavigationDisabled = !projects.ready || projects.switching || closing || gridBusy || externalDialog || !!projectDialog;
  const navigatorMenu = <div className="navigator-heading-menu"><ActionMenu label="Choose explorer view" disabled={paneNavigationDisabled} icon={<><span>{sidebar === 'database' ? 'Database Explorer' : 'Query History'}</span><ChevronDown size={12} /></>} entries={[
    { id: 'view.database', label: 'Database Explorer', checked: sidebar === 'database', shortcut: '⌘1' },
    { id: 'view.history', label: 'Query History', checked: sidebar === 'history', shortcut: '⌘2' },
    { id: 'sources-separator', label: '', separator: true },
    { id: 'tools.dataSources', label: 'Data Sources…', disabled: busy },
  ]} onAction={id => {
    if (id === 'tools.dataSources') workbench.current?.querySelector<HTMLButtonElement>('.navigator-heading-menu .action-menu > button')?.focus({ preventScroll: true });
    command(id, true);
    if (id !== 'tools.dataSources') focusPaneControl('.navigator-heading-menu .action-menu > button');
  }} /></div>;
  const menuGroups = workspaceMenus({ active, tabs, projectList: projects.workspace?.projects ?? [], currentProjectId: currentProject?.id, projectBusy, busy, ddlExportBusy: ddlExportActionBusy, activityBusy: activity.hasActive(), selectedSourceId, profileId, hasGridDrafts, transactionPending, readOnly: !!selectedConnectionConfig?.readOnly, sourceCount: profiles.length, connection: !!connection, running, gridBusy, pageBusy, transaction, fileBusy, sidebarVisible: showSidebar, sidebar, rightPanel, resultsVisible, maximized: !!maximizedLayout, theme, canGoBack: !!navigationHistory.back.length, canGoForward: !!navigationHistory.forward.length, hasClosedTabs: !!closedTabs.length });
  const actionMap = new Map<string, { id: string; label: string; path: string; disabled: boolean; shortcut?: string }>();
  function collectActions(entries: MenuGroup['entries'], path: string, disabled = false) {
    for (const entry of entries) {
      if (entry.children) collectActions(entry.children, `${path} › ${entry.label}`, disabled || !!entry.disabled);
      else if (!entry.separator && !actionMap.has(entry.id)) actionMap.set(entry.id, { id: entry.id, label: entry.label, path, disabled: disabled || !!entry.disabled, shortcut: entry.shortcut });
    }
  }
  for (const group of menuGroups) collectActions(group.entries, group.label);
  const actionResults = [...actionMap.values()].filter(action => `${action.label} ${action.path}`.toLocaleLowerCase().includes(actionQuery.toLocaleLowerCase())).slice(0, 80);
  const enabledActions = actionResults.filter(action => !action.disabled);
  const selectedAction = enabledActions[Math.min(actionIndex, enabledActions.length - 1)];
  useLayoutEffect(() => {
    if (findAction) actionDialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [findAction, actionQuery, selectedAction?.id, actionDialog]);
  const dispatchMenu = (id: string) => { if (id.startsWith('project:') && !projectBusy) void projects.select(id.slice(8)); else if (id.startsWith('tab:')) selectTab(id.slice(4)); else command(id, true); };
  menuHandler.current = dispatchMenu;
  const runFoundAction = (id: string) => {
    const remembered = lastContentFocus.current;
    const owner = active;
    const generation = projectGeneration.current;
    setFindAction(false);
    requestAnimationFrame(() => {
      const latest = tabsRef.current.find(tab => tab.id === currentId.current);
      if (generation !== projectGeneration.current || latest?.id !== owner?.id || latest?.sql !== owner?.sql || latest?.dataSourceId !== owner?.dataSourceId || latest?.schemaName !== owner?.schemaName) return;
      const target = remembered?.element.isConnected ? remembered.element : remembered?.fallback?.isConnected ? remembered.fallback : null;
      if (target?.closest('.cm-editor')) editor.current?.focus();
      else target?.focus();
      menuHandler.current(id);
    });
  };

  return <div ref={workbench} className={`workbench ${nativeMac ? 'native-macos' : ''}`} style={{ '--sql-font-size': `${editorFontSize}px`, '--ai-panel-width': `${aiPanelWidth}px` } as React.CSSProperties}>
    <header className="titlebar" inert={externalDialog} onMouseDown={event => { if (event.button === 0 && !(event.target as HTMLElement).closest('button,input,select,[role=menu],[role=menubar]')) void getCurrentWindow().startDragging(); }} onDoubleClick={event => { if (!(event.target as HTMLElement).closest('button,[role=menu],[role=menubar]')) void getCurrentWindow().toggleMaximize(); }}>
      <div className="brand" title="BirdSQL"><img className="brand-mark" src={birdsqlMark} alt="BirdSQL" /><span>BirdSQL</span></div>
      <ProjectSwitcher onTransfer={mode => { if (!projectBusy && currentProject) setProjectTransfer({ mode, project: { ...currentProject, ...projectSnapshot } }); }} error={projects.error} workspace={projects.workspace} disabled={projectBusy} open={projectsOpen} setOpen={open => { setProjectsOpen(open); if (!open) setProjectWindowMode(false); }} dialog={projectDialog} setDialog={setProjectDialog} windowMode={projectWindowMode} onOpenWindow={id => projectBusy ? Promise.resolve(false) : projects.openWindow(id)} onSelect={id => projectBusy ? Promise.resolve(false) : projects.select(id)} onAdd={projects.add} onRename={projects.rename} onRemove={projects.remove} />
      <button className="pane-toggle explorer-toggle" aria-label="Explorer" title={showSidebar ? 'Hide explorer' : 'Show explorer'} aria-pressed={showSidebar} aria-controls={showSidebar ? 'workspace-explorer' : undefined} disabled={paneNavigationDisabled} onClick={() => command('view.toggleExplorer')}><PanelLeft size={16} /><span>Explorer</span></button>
      <div className="native-main-menu"><ActionMenu label="Main menu" icon={<Menu size={17} />} entries={menuGroups.map(group => ({ id: `main:${group.label}`, label: group.label, children: group.entries }))} onAction={dispatchMenu} /></div><MenuBar groups={menuGroups} onAction={dispatchMenu} /><button className="icon-button find-action-button" aria-label="Find Action" title="Find Action (⌘⇧A)" onClick={() => command('navigate.findAction')}><Search size={15} /><span>Search actions</span><kbd>⌘⇧A</kbd></button>
      <div className="right-pane-controls" role="group" aria-label="Right pane">
        <button className="pane-toggle ai-chat-toggle" aria-label="AI chat" title={rightPanel === 'ai' ? 'Hide AI chat' : 'Show AI chat'} aria-pressed={rightPanel === 'ai'} aria-controls="workspace-ai-chat" disabled={paneNavigationDisabled} onClick={() => command('view.ai')}><Sparkles size={16} /><span>AI chat</span></button>
        <ActionMenu label="Choose right pane" disabled={paneNavigationDisabled} icon={<ChevronDown size={12} />} entries={[
          { id: 'view.ai', label: 'AI chat', checked: rightPanel === 'ai' },
          { id: 'view.files', label: 'Files', checked: rightPanel === 'files' },
          { id: 'view.structure', label: 'Structure', checked: rightPanel === 'structure' },
        ]} onAction={id => { command(id, true); focusPaneControl('.right-pane-controls .action-menu > button'); }} />
      </div>
      <button className="icon-button theme-toggle" aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}</button>
      {updates.status.availableVersion && <button className="subtle-button" aria-label="BirdSQL update" onClick={() => updates.setOpen(true)}><Download size={14} />Update</button>}
      <button className="subtle-button help-button" aria-label="Keyboard shortcuts" onClick={() => setHelp(!help)}><CircleHelp size={17} /></button>
    </header>
    <div className="workspace-body" inert={!projects.ready || projects.switching || closing || externalDialog || !!projectDialog}>
      {(!projects.ready || projects.switching || closing) && <div className="project-transition"><LoaderCircle size={18} className={projects.error ? '' : 'spin'} />{projects.error || (closing ? 'Saving project…' : projects.switching ? 'Switching project…' : 'Opening project…')}</div>}
      <div className="workspace-panels"><div className="workspace-top" style={{ flex: resultsVisible ? `0 0 ${editorHeight}%` : '1' }}>

      {showSidebar && <><aside className="sidebar" id="workspace-explorer" inert={gridBusy} style={{ width: sidebarWidth }}>
        {sidebar === 'database' ? <DatabaseExplorer viewMenu={navigatorMenu} onDesignTable={(id, schema, table) => openSchemaTools('design', id, schema, table)} onCompareSchemas={id => openSchemaTools('compare', id)} restoreBlocked={anySessionHasWork()} onBackup={(id, scope) => openPgTool('backup', id, scope)} onRestore={id => openPgTool('restore', id)} onExportDdl={openDdlExport} reveal={explorerReveal ?? undefined} key={currentProject?.id} projectId={currentProject?.id ?? 'default'} projectName={projectName} onHide={hideExplorer} connection={connection} profileId={displayProfileId} profiles={profiles} metadata={validSessionSource ? metadata : null} sourceMetadata={sourceMetadata} sourceErrors={{ ...sourceErrors, ...Object.fromEntries(Object.entries(catalogErrors).map(([key, error]) => [Object.keys(schemaCache).find(id => key.startsWith(`${id}:`)) ?? key, error])) }} catalogLoading={Object.values(catalogLoading)} onLoadCatalog={(id, request) => void loadCatalogDetails(id, request)} onDuplicateSource={id => { void duplicateSource(id); }} onRefreshObject={(table, id) => { if (id) void refreshObject(table, id); }} loadingSourceIds={loadingSources} onExpandSource={id => { void introspectSource(id); }} onRefreshSource={id => { void introspectSource(id, true); }} onConnectSource={id => { void connectSource(id); }} onDisconnectSource={id => { if (id === profileId) void disconnect(); }} refreshing={refreshing} busy={busy || sourceSaving} onManage={manage} onRenameProfile={id => { const source = profilesRef.current.find(profile => profile.id === id); if (source && !busy) setRenameDialog({ kind: 'source', id, name: source.config.name }); }} onAction={command} onCopy={text => void copyText(text)} onQuery={(text, sourceId) => { addTab(text, sourceId); }} onOpenTable={previewTable} onInsert={(text, sourceId) => { if (!sourceId || sourceId === selectedSourceId) editor.current?.insert(text); else addTab(text, sourceId, null); }} /> : <><div className="sidebar-heading history-heading">{navigatorMenu}<button className="icon-button" aria-label="Hide history" onClick={hideExplorer}><Minus size={15} /></button></div><div className="project-history-note">{projectName}</div><div className="query-history">{history.length ? history.map((entry, index) => <button key={index} className="history-item" onClick={() => addTab(entry.sql)}><span><FileCode2 size={14} />{entry.time}<small>{Math.round(entry.duration)} ms</small></span><code>{entry.sql.slice(0, 150)}</code></button>) : <div className="tree-empty">No query history.<small>Executed SQL appears here for this project.</small></div>}</div></>}

      </aside>
      <div className="panel-divider sidebar-divider" inert={gridBusy} role="separator" aria-label="Resize database explorer" aria-orientation="vertical" aria-valuemin={210} aria-valuemax={520} aria-valuenow={sidebarWidth} tabIndex={0} onPointerDown={event => resize(event, 'sidebar')} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); setSidebarWidth(Math.max(210, Math.min(520, (event.currentTarget.previousElementSibling?.getBoundingClientRect().width ?? sidebarWidth) + (event.key === 'ArrowRight' ? 20 : -20)))); } }} />
      </>}<main className="main-workspace">
        <div className="query-tabs" inert={gridBusy}><div className="editor-navigation"><button className="icon-button" aria-label="Navigate back" title="Back (⌘[)" disabled={!navigationHistory.back.length} onClick={() => navigateHistory('back')}><ArrowLeft size={15} /></button><button className="icon-button" aria-label="Navigate forward" title="Forward (⌘])" disabled={!navigationHistory.forward.length} onClick={() => navigateHistory('forward')}><ArrowRight size={15} /></button></div><div className="query-tab-list" role="tablist" aria-label="SQL files" ref={queryTabList}>{tabs.map(tab => <div onAuxClick={event => { if (event.button === 1) { event.preventDefault(); closeTab(tab.id); } }} onContextMenu={event => { event.preventDefault(); setContextMenu({ x: event.clientX, y: event.clientY, kind: 'tab', tabId: tab.id }); }} className={`query-tab ${active?.id === tab.id ? 'active' : ''}${tab.pinned ? ' pinned' : ''}`} key={tab.id}><button className="tab-title" role="tab" aria-label={`${tab.name}.sql`} aria-selected={active?.id === tab.id} aria-controls="sql-editor-panel" tabIndex={active?.id === tab.id ? 0 : -1} title={tab.definition ? `${tab.name} — DDL source (read-only)` : tab.path ?? `${tab.name}.sql — Query console`} onClick={() => selectTab(tab.id)} onDoubleClick={maximizeEditor} onKeyDown={event => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const index = tabs.findIndex(item => item.id === tab.id); const next = tabs[event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]; selectTab(next.id, false, true); }} >{tabRunning(tab) ? <LoaderCircle size={14} className="spin" /> : tab.pinned ? <Pin size={13} aria-label="Pinned tab" /> : tab.dataSourceId ? <ConnectedDatabase size={16} /> : <FileCode2 size={16} />}{tab.name}<span className="tab-extension">{tab.definition ? ' DDL' : '.sql'}</span>{tab.sql !== tab.savedSql && <i className="unsaved-dot" title="Unsaved changes" />}</button><button className="tab-close" aria-label={`Close ${tab.name}`} disabled={tabRunning(tab)} onClick={event => event.altKey ? closeTabGroup('other', tab.id) : closeTab(tab.id)}><X size={12} /></button></div>)}</div><ActionMenu label="Editor tab options" entries={[{ id: 'file.newQuery', label: 'New Query Console' }, { id: 'file.newSession', label: 'New Console with Independent Session' }, { id: 'file.openSql', label: 'Open SQL File…' }, { id: 'file.saveSql', label: 'Save', disabled: !active || !!active.definition || fileBusy }, { id: 'file.closeTab', label: 'Close Tab', disabled: !active || running === active?.id }, { id: 'file.closeOtherTabs', label: 'Close Other Tabs', disabled: tabs.length < 2 }, { id: 'file.closeAllTabs', label: 'Close All Tabs', disabled: !tabs.length }, { id: 'file.closeUnpinnedTabs', label: 'Close All but Pinned', disabled: !tabs.some(tab => !tab.pinned) }, { id: 'file.pinTab', label: 'Pin Active Tab', checked: !!active?.pinned, disabled: !active }, { id: 'file.reopenTab', label: 'Reopen Closed Tab', shortcut: '⌘⇧T', disabled: !closedTabs.length }]} onAction={id => command(id, true)} /><button className="icon-button new-query" aria-label="New query" title="New query (⌘N)" onClick={() => addTab()}><Plus size={16} /><span>New query</span></button></div>
        {active ? <>
        <div className="editor-toolbar" inert={gridBusy}>
          <div className="run-actions">
            <button className="primary-button run-button" aria-label={cursor.selected ? 'Run selection' : 'Run query'} title={runDescription} aria-description={runDescription} disabled={busy || !hasRunnableDocument || !runnable} onClick={() => void run()}><Play size={13} fill="currentColor" />{runLabel}{targetLines && <small className="run-lines">{targetLines}</small>}</button>
            <button className="icon-button" aria-label="Choose statements to execute" disabled={busy || !hasRunnableDocument} onClick={chooseExecution}><ChevronRight size={12} className="rotate" /></button>
          </div>
          <div className="editor-context">
            <SourceSelector effectiveReadOnly={contextConnectionConfig?.readOnly} profiles={profiles} sourceId={selectedSourceId} schemaName={active.schemaName ?? null} schemas={selectedMetadata?.schemas ?? []} connected={!!connection && validSessionSource && profileId === selectedSourceId} disabled={busy || !!active.definition || externalDialog || !!projectDialog} open={sourceMenu} onOpen={open => { setSourceMenu(open); if (!open) pendingExecution.current = null; }} onSelect={selectSource} onSchema={name => selectSource(selectedSourceId, name)} onManage={() => { setSourceMenu(false); void manage(); }} />
          </div>
          <div className="editor-utilities">
            <button className="subtle-button" aria-label="Run all statements" title="Run all statements (⌘⇧Return)" disabled={!!running || refreshing || !hasRunnableDocument} onClick={() => void run('all')}>Run all</button>
            <button className="subtle-button" aria-label="Explain current statement" title="Explain without executing (EXPLAIN, no ANALYZE)" disabled={!!running || refreshing || !hasRunnableDocument || currentHint === null} onClick={() => void explain()}>Explain</button>
            {running ? <button className="subtle-button cancel-button" onClick={() => void cancel()}><Square size={12} fill="currentColor" />Cancel</button> : null}
            <button className="ai-inline-status" data-state={aiInlineStatus.state} aria-label="AI completion status" title={aiInlineStatus.message || inlineStatusHint} onClick={() => setAiSettingsOpen(true)}>
              {aiInlineStatus.state === 'thinking' ? <LoaderCircle size={12} className="spin" /> : <Sparkles size={12} />}
              <span>{inlineStatusLabel}</span>
            </button>
            <button className="subtle-button" aria-label="Build query with local AI" title="Build query with local AI" disabled={projectBusy || updates.open} onClick={() => void openAssistant()}><WandSparkles size={14} /><span className="assistant-button-label">Build query</span></button>
            <button className="icon-button" title="Autocomplete (Control-Space)" aria-label="Autocomplete" onClick={() => editor.current?.complete()}><Braces size={16} /></button>
          </div>
        </div>
        {active.definition && <div className="definition-source-banner" inert={gridBusy} role="status"><strong>DDL source · Read-only</strong><span>{active.definition.origin === 'server' ? 'Server-provided definition' : 'Generated from PostgreSQL catalogs'}</span><button className="subtle-button" disabled={definitionLoading} onClick={() => { const owner = navigationOrigin(); if (owner) void loadCatalog({ kind: 'definition', symbol: definitionSymbol(active.definition!.target, selectedMetadata), owner }); }}>Reload definition</button>{active.definition.warnings.length > 0 && <details><summary>Definition details</summary>{active.definition.warnings.map((warning, index) => <p key={index}>{warning}</p>)}</details>}</div>}
        {definitionLoading && <div className="definition-loading" role="status"><LoaderCircle size={13} className="spin" />Loading database definition…</div>}
        <section className="editor-panel" id="sql-editor-panel" role="tabpanel" aria-label={`${active.name}.sql`} onContextMenu={event => { event.preventDefault(); setContextMenu({ x: event.clientX, y: event.clientY, kind: 'editor' }); }} style={{ flex: '1' }}><Editor key={active.id} ref={editor} initialValue={active.sql} initialView={active.editorView} onViewChange={view => { if (!closingRef.current && !projects.lockedRef.current) setTabs(items => items.map(tab => tab.id === active.id && JSON.stringify(tab.editorView) !== JSON.stringify(view) ? { ...tab, editorView: view } : tab)); }} sessionId={active.id} states={editorStates.current} schema={selectedMetadata} personalization={personalization} inlineCompletion={inlineCompletion} readOnly={!!active.definition} selectionRequest={editorSelection?.tabId === active.id ? editorSelection : undefined} declarations={active.definition ? definitionDeclarations(active.definition, selectedMetadata) : undefined} onChange={value => { if (!active.definition && !projects.lockedRef.current) setTabs(previous => previous.map(tab => tab.id === active.id ? { ...tab, sql: value } : tab)); }} onError={message => setStatusError(message)} onRun={() => void run()} onRunAll={() => void run('all')} onCursor={(line, column, selected) => setCursor({ line, column, selected })} /></section>{!selectedMetadata && <div className="editor-help"><kbd>⌃ Space</kbd><span>SQL completion is ready. Connect a data source to include tables and columns.</span></div>}

        </> : <section className="empty-editor-workspace" aria-label="No open query files"><h2>No query files open</h2><p>Open a SQL file or create a query to continue.</p><div><button className="subtle-button" onClick={() => void openSqlFile()}><FolderOpen size={16} />Open SQL File…</button><button className="subtle-button" onClick={() => addTab()}><Plus size={16} />New Query</button></div><p><kbd>⌘N</kbd> New query <kbd>⌘O</kbd> Open SQL file</p></section>}
      </main>
      {rightPanel === 'ai' && <div className="ai-divider" role="separator" aria-label="Resize AI chat" aria-orientation="vertical" aria-valuemin={280} aria-valuemax={520} aria-valuenow={aiPanelWidth} tabIndex={0} onPointerDown={event => resize(event, 'ai')} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); setAiPanelWidth(value => Math.max(280, Math.min(520, value + (event.key === 'ArrowLeft' ? 20 : -20)))); } }} />}
      <div className={ai.choice === 'claude' ? 'ai-panel-slot claude-panel-slot' : 'ai-panel-slot'} id="workspace-ai-chat" hidden={rightPanel !== 'ai'} style={{ width: aiPanelWidth }}>
        <AssistantPanel
          requestScopeKey={JSON.stringify([aiScopeKey, aiChatConnectionId, aiMetadataRevision, ai.ready, ai.choice === 'cloud' ? ai.cloud?.revision : null, closing, projects.switching])}
          context={aiChatContext} getContext={getAiChatContext} prepareContext={prepareAiChatContext}
          provider={ai.provider} providerLabel={ai.providerLabel} recipient={ai.recipient} ready={ai.ready} unavailableReason={ai.unavailableReason}
          visible={!!ai.provider && rightPanel === 'ai'} onConfigure={() => setAiSettingsOpen(true)} onHide={hideRightPane}
          onApply={applyAiChat} onOpenConsole={openAiConsole} onRevealReference={revealAiReference}
          onBeforeSend={cancelInlineRequests} onBusyChange={setAiChatBusy}
        />
        {ai.choice === 'claude' && <ClaudeTerminal
          key={JSON.stringify([currentProject?.id, ai.grantRevision, ai.ready])}
          revision={ai.grantRevision} ready={ai.ready} unavailableReason={ai.unavailableReason}
          visible={rightPanel === 'ai'} onConfigure={() => setAiSettingsOpen(true)} onHide={hideRightPane}
        />}
      </div>
      {rightPanel && rightPanel !== 'ai' && <aside className="right-tool-window" inert={gridBusy} aria-label={rightPanel === 'files' ? 'Files tool window' : 'Structure tool window'}><div className="sidebar-heading"><span>{rightPanel === 'files' ? 'Files' : 'Structure'}</span><button className="icon-button" aria-label="Hide right tool window" onClick={hideRightPane}><X size={14} /></button></div>{rightPanel === 'files' ? <><div className="files-toolbar"><button className="subtle-button" onClick={() => void openSqlFile()}><FolderOpen size={14} />Open SQL File…</button><button className="subtle-button" disabled={fileBusy} onClick={() => void changeProjectFolder()}><Plus size={14} />Add SQL Folder…</button><button className="subtle-button" disabled={projectFilesLoading} onClick={() => void refreshProjectFiles()}>Refresh SQL Folders</button></div><div className="file-tree"><div className="project-file-root"><ChevronRight size={13} className="rotate" /><FolderOpen size={14} />{projectName}</div>{projectFilesLoading && <p role="status">Loading project SQL files…</p>}{projectFilesError && <p role="alert">{projectFilesError}</p>}{!projectFiles?.roots.length && !projectFilesLoading && <p className="tree-empty">Add a SQL folder to include unopened project files.</p>}{projectFiles?.roots.map(root => <div className="sql-folder-root" key={root}><FolderOpen size={14} /><span title={root}>{root}</span><button className="icon-button" aria-label={`Remove SQL folder ${root}`} disabled={fileBusy} onClick={() => void changeProjectFolder(root)}><X size={13} /></button></div>)}{projectFiles?.files.map(file => <button className={active?.path && (projectFiles.aliases[active.path] ?? active.path) === file.path ? 'selected' : ''} key={file.path} title={file.path} aria-label={`Open project SQL file ${file.path}`} disabled={fileBusy} onClick={() => void openProjectFile(file.path)}><FileCode2 size={14} /><span>{file.path}</span></button>)}{(projectFiles?.warnings.length || projectFiles?.truncated) ? <details className="sql-folder-warnings"><summary>Project file scan details</summary>{projectFiles.truncated && <p>The folder scan reached its file or size limit.</p>}{projectFiles.warnings.map((warning, at) => <p key={at}>{warning}</p>)}</details> : null}<div className="tree-database"><FolderOpen size={14} />Open SQL documents</div>{tabs.map(tab => <button className={tab.id === active?.id ? 'selected' : ''} key={tab.id} title={tab.path ?? 'Unsaved query console'} onClick={() => selectTab(tab.id)}><FileCode2 size={14} /><span>{tab.name}.sql</span>{tab.sql !== tab.savedSql && <i className="unsaved-dot" />}</button>)}</div></> : <div className="sql-structure"><div className="tree-database"><FileCode2 size={14} />{active ? `${active.name}.sql` : 'No open file'}</div>{outline.map((item, index) => <button key={item.offset} onClick={() => editor.current?.focusError(item.offset)}><span>{index + 1}</span><code>{item.label}</code></button>)}{!outline.length && <p className="tree-empty">No SQL statements.</p>}</div>}</aside>}
</div>
      {(resultsVisible || serverMonitor) && <>{resultsVisible && <div className="panel-divider results-divider" inert={gridBusy} role="separator" aria-label="Resize query results" aria-orientation="horizontal" aria-valuemin={22} aria-valuemax={75} aria-valuenow={editorHeight} tabIndex={0} onPointerDown={event => resize(event, 'editor')} onKeyDown={event => { if (['ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); setEditorHeight(height => Math.max(22, Math.min(75, height + (event.key === 'ArrowDown' ? 5 : -5)))); } }} />}<section className="services-dock" hidden={!resultsVisible} inert={gridBusy} aria-label="Services" id="workspace-services"><div className="services-heading"><span><ServicesIcon size={15} />Services</span>{serverMonitor && <div className="monitor-view-switch" role="group" aria-label="Services view"><button aria-pressed={!showMonitor} onClick={() => setShowMonitor(false)}>Query results</button><button aria-pressed={showMonitor} onClick={() => setShowMonitor(true)}>Server activity</button></div>}<ActionMenu label="Services view options" entries={[{ id: 'view.toggleServiceTree', label: 'Show Services Tree', checked: servicesTreeVisible }, { id: 'view.autoResults', label: 'Show automatically for query results', checked: resultsOverride === null }, { id: 'view.toggleResults', label: 'Hide Services' }]} onAction={id => command(id, true)} /><button className="icon-button" aria-label="Hide Services" title="Hide Services" aria-expanded={true} aria-controls="workspace-services" onClick={() => { chooseServicesVisibility(false); focusPaneControl('.services-toggle'); }}><Minus size={16} /></button></div>
        {serverMonitor && <ServerActivity key={JSON.stringify([serverMonitor.sourceId, serverMonitor.generation, serverMonitor.identity])} visible={resultsVisible && showMonitor} sourceName={serverMonitor.name} readOnly={serverMonitor.readOnly} onLoad={lifetime => withToolSource(serverMonitor.sourceId, config => api.serverActivity(config), serverMonitor, lifetime)} onSignal={(signal, lifetime) => withToolSource(serverMonitor.sourceId, config => api.signalServerBackend(config, signal), serverMonitor, lifetime)} onClose={closeServerMonitor} />}
        <div className="services-body" hidden={!!serverMonitor && showMonitor}>{servicesTreeVisible && <><div className="services-tree-width" style={{ width: servicesWidth }}><ServicesTree activity={activity} activityViewRequest={activityViewRequest} key={currentProject?.id ?? 'default'} sessions={tabs.filter(tab => tab.result || tab.error || tabRunning(tab)).map(tab => ({ id: tab.id, name: tab.name, sourceId: tab.dataSourceId ?? null, sourceName: profiles.find(profile => profile.id === tab.dataSourceId)?.config.name ?? 'No data source', duration: tab.error || tabRunning(tab) ? null : tab.result?.durationMs ?? null, running: tabRunning(tab), error: !!tab.error }))} activeId={active?.id ?? null} running={!!running} onSelect={selectTab} onNew={() => addTab()} onStop={() => void cancel()} /></div><div className="panel-divider services-tree-divider" role="separator" aria-label="Resize Services tree" aria-orientation="vertical" aria-valuemin={160} aria-valuemax={400} aria-valuenow={servicesWidth} tabIndex={0} onPointerDown={event => resize(event, 'services')} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); setServicesWidth(width => Math.max(160, Math.min(400, width + (event.key === 'ArrowRight' ? 20 : -20)))); } }} /></>}{active ? <>         <section className="results-panel">
          <div className="results-toolbar"><ResultTabs consoleId={active.id} items={visibleResults} titles={{ ...active.resultCaptions, ...active.resultTitles }} pinned={active.pinnedResults} recipeIds={active.resultRecipeIds} resultIds={active.resultIds} selected={outputSelected ? null : selectedResult.index} busy={busy} onSelect={index => selectResult(active.id, index)} onClose={index => resultTabAction('result.close', active.id, index)} onContextMenu={(x, y, index) => setResultMenu({ x, y, tabId: active.id, index })} />{active.result && statement && !outputSelected && running !== active.id ? <div className="results-actions">{!active.error && !active.retainedResults?.includes(selectedResult.index) && <span className="query-duration"><Clock3 size={12} />{Math.round(active.result.durationMs)} ms</span>}<button className="subtle-button" disabled={!statement.columns.length} onClick={() => { void api.exportCsv(toCsv(statement)).then(response => { if (!response.ok) setStatusError(response.error.message); }); }}><Download size={14} />Export CSV</button></div> : null}</div>
          <div className="service-result-content" id={`query-result-${active.id}`} role="tabpanel" aria-labelledby={`result-tab-${active.id}-${selectedResult?.index ?? 0}`} hidden={outputSelected}>
          {running === active.id && !outputSelected ? <div className="results-empty running-state"><LoaderCircle size={24} className="spin" /><h3>Running your query…</h3><p>You can cancel it from the editor toolbar.</p></div> : selectedColdRecipe ? <div className="results-empty pinned-result-placeholder"><Pin size={24} /><h3>Pinned result</h3><p>{active.restoreErrors?.[selectedColdRecipe.id] ?? selectedColdRecipe.restoreReason ?? 'Select Load Result to reconnect and restore this result from its original SQL.'}</p><pre>{pinnedOriginalSql(selectedColdRecipe)}</pre><div><button className="primary-button" disabled={busy || !selectedColdRecipe.spec} onClick={() => loadPinnedResult(active.id, selectedColdRecipe.id)}>Load Result</button><button className="subtle-button" disabled={busy} onClick={() => addTab(pinnedOriginalSql(selectedColdRecipe), selectedColdRecipe.sourceId, selectedColdRecipe.schemaName)}>Open Original SQL</button></div></div> : active.error && !!selectedResult && !outputSelected && !active.retainedResults?.includes(selectedResult.index) ? <div className="query-error" role="alert"><span className="error-tag">{active.error.code === '57014' ? 'Query canceled' : 'Query error'}{active.error.code ? ` / ${active.error.code}` : ''}</span><h3>{active.error.message}</h3>{active.error.detail && <p>{active.error.detail}</p>}{active.error.hint && <p>{active.error.hint}</p>}{active.error.code === '25P02' && <p>Run ROLLBACK; to end the failed transaction.</p>}</div> : statement ? statement.columns.length ? <>
            {!statement.edit && parseQueryPlan(statement) ? <QueryPlanView key={`${active.id}:${active.resultIds?.[selectedResult?.index ?? 0] ?? selectedResult?.index}`} value={statement} query={active.resultSqls?.[selectedResult?.index ?? 0] ?? active.resultSql ?? active.sql} baseline={planBaseline} onBaselineChange={setPlanBaseline} /> : <EditableGrid key={`${active.id}:${active.resultIds?.[selectedResult?.index ?? 0] ?? statement.page?.token ?? statement.edit?.token ?? selectedResult?.index}`} sessionId={`${active.id}:${active.resultIds?.[selectedResult?.index ?? 0] ?? statement.page?.token ?? statement.edit?.token ?? selectedResult?.index}`} sessions={gridSessions.current} statement={statement} schema={selectedMetadata} onNavigateRelated={request => navigateRelated(active.id, statement, request)} defaultPageSize={preferences.defaultPageSize} rowHeight={preferences.density === 'comfortable' ? 32 : 27} onPageRequest={statement.page ? request => requestGridPage(active.id, statement, request) : undefined} drafts={gridDrafts.current} disabled={busy || !connection} transaction={transaction} hasPendingDrafts={hasGridDrafts} onDraftChange={(token, draft) => { if (draft) gridDrafts.current.set(token, draft); else gridDrafts.current.delete(token); setGridRevision(value => value + 1); }} onSubmit={draft => submitGridDraft(active.id, statement, draft)} onCommit={() => finishGridTransaction(true)} onRollback={() => finishGridTransaction(false)} onExport={exportResult} onExportBackground={backgroundResultExport} onCancelExport={cancelResultExport} exportProgress={exportProgress} onCopyText={text => void copyText(text)} onReadText={readText} onExportCsv={async csv => { const response = await api.exportCsv(csv); if (!response.ok) setStatusError(response.error.message); }} />}
            </> : <div className="results-empty success-state"><Check size={25} /><h3>{statement.command}{statement.truncated ? '' : ' completed'}</h3><p>{statement.truncated ? <>PostgreSQL reported {statement.rowCount.toLocaleString()} row{statement.rowCount === 1 ? '' : 's'}. Some result data was not displayed.</> : <>{statement.rowCount} row{statement.rowCount === 1 ? '' : 's'} affected.</>}</p></div> : <div className="results-empty"><div className="result-illustration"><span /><span /><span /></div><h3>No results</h3><p>Run a query to explore the results here.</p><span className="shortcut-note">⌘ Return runs the statement at the cursor. Select SQL to run a selection.</span></div>}
          {!active.error && running !== active.id && active.result?.notices.length ? <details className="query-notices"><summary>{active.result.notices.length} database notice{active.result.notices.length === 1 ? '' : 's'}</summary>{active.result.notices.map((notice, index) => <p key={index}>{notice}</p>)}</details> : null}
          </div><div className="services-output" id={`query-output-${active.id}`} role="tabpanel" aria-labelledby={`result-tab-${active.id}-output`} hidden={!outputSelected}><div role="log" aria-label="Query output log">{active.resultSql && <pre className="output-sql">{active.resultSql}</pre>}{running === active.id && outputSelected && <div className="results-empty running-state"><LoaderCircle size={24} className="spin" /><h3>Running your query…</h3><p>You can cancel it from the editor toolbar.</p></div>}{active.error && outputSelected && <div className="output-error query-error" role="alert"><span className="error-tag">{active.error.code === '57014' ? 'Query canceled' : 'Query error'}{active.error.code ? ` / ${active.error.code}` : ''}</span><strong>{active.error.message}</strong>{active.error.detail && <p>{active.error.detail}</p>}{active.error.hint && <p>{active.error.hint}</p>}{active.error.code === '25P02' && <p>Run ROLLBACK; to end the failed transaction.</p>}</div>}{!active.error && running !== active.id && active.result?.statements.map((result, index) => active.retainedResults?.includes(index) ? null : <p key={index}><Check size={14} />{result.command} · {result.rowCount.toLocaleString()} row{result.rowCount === 1 ? '' : 's'}{result.page ? ' in matching result' : ''}</p>)}{active.result && active.resultSql && !active.error && running !== active.id && <p>Completed in {Math.round(active.result.durationMs)} ms</p>}{!active.error && running !== active.id && active.result?.notices.map((notice, index) => <p key={`notice-${index}`}>{notice}</p>)}{!active.result && !active.error && running !== active.id && <div className="query-output-empty"><OutputIcon size={26} /><h3>Ready for your first query</h3><p>{selectedSourceId ? "Run SQL to see results, timing and database messages here." : "Connect a PostgreSQL database, then run SQL to see your results here."}</p><div>{selectedSourceId ? <button className="primary-button" disabled={busy || !!active.definition || !active.sql.trim()} onClick={() => void run()}><Play size={13} />Run first query</button> : <button className="primary-button" disabled={busy} onClick={() => command('file.newConnection')}><Plus size={14} />Add data source</button>}<span><kbd>⌘ Return</kbd> Run statement</span></div></div>}</div></div>
        </section> </> : <div className="services-no-console"><OutputIcon size={20} /><p>No query console selected.</p><button className="subtle-button" onClick={() => addTab()}>New Query Console</button></div>}</div></section></>}
      </div>

    </div>
    {[...databaseSessions.current.entries()].some(([key, state]) => key !== databaseSessionId && sessionHasWork(state)) && <div className="transaction-session-bar"><span>Another session has pending changes.</span>{[...databaseSessions.current.entries()].filter(([key, state]) => key !== databaseSessionId && sessionHasWork(state)).map(([key]) => { const owner = tabs.find(tab => consoleSessionKey(tab) === key); return owner ? <button key={key} className="subtle-button" onClick={() => selectTab(owner.id)}>Open {owner.name}</button> : null; })}</div>}
    {active?.transactionInterrupted && <div className="transaction-session-bar"><span>This console’s previous transaction ended with its connection. Verify any uncertain commit before running SQL again.</span><button className="subtle-button" onClick={() => setTabs(items => items.map(tab => tab.id === active.id ? { ...tab, transactionInterrupted: false } : tab))}>Dismiss</button></div>}
    {!!active?.recoveredEdits?.length && <div className="transaction-session-bar"><span>Recovered unsent row edits are available for review.</span><button className="subtle-button" onClick={() => setRecoveryTabId(active.id)}>Review Recovered Edits</button></div>}
    {recoveryTabId && <RecoveryDialog edits={tabs.find(tab => tab.id === recoveryTabId)?.recoveredEdits ?? []} onClose={() => setRecoveryTabId(null)} onCopy={text => { void copyText(text); }} onDiscard={() => { setTabs(items => items.map(tab => tab.id === recoveryTabId ? { ...tab, recoveredEdits: [] } : tab)); setRecoveryTabId(null); }} />}
    {connection && (transactionPending || hasGridDrafts) && (!resultsVisible || (serverMonitor && showMonitor) || serviceOutput || !statement?.columns.length || active?.error) && <div className="transaction-session-bar"><GridTransactionStatus transaction={transaction} pending={pendingGridRows(gridDrafts.current)} /><button className="subtle-button" disabled={busy || modal || !!projectDialog || transaction.state === 'failed'} onClick={() => void finishGridTransaction(true)}>Submit and Commit</button><button className="subtle-button" disabled={busy || modal || !!projectDialog} onClick={() => void finishGridTransaction(false)}>Roll Back</button></div>}
    {(gridBusy || pageBusy) && <div className="grid-operation-status" role="status"><LoaderCircle size={14} className="spin" /><span>{pageBusy ? 'Loading result page…' : 'Applying grid changes…'}</span><button className="subtle-button" onClick={() => void cancel()}>Cancel operation</button></div>}
    {transaction.connectionLost && hasGridDrafts && <div className="transaction-session-bar"><span>The connection was lost. Local edits have not been submitted.</span><button className="subtle-button" disabled={gridBusy} onClick={() => { gridDrafts.current.clear(); setGridRevision(value => value + 1); setStatusError('Local edits reverted. Reconnect to continue.'); }}>Revert Local Changes</button></div>}
    {projects.error && projects.ready && <div className="project-save-error" role="alert"><span>{projects.error}</span><button onClick={() => void projects.flush()}>Retry saving project</button></div>}
    <footer className="statusbar">{!resultsVisible && <button className="services-toggle" aria-label="Services" title="Show Services" aria-expanded={false} disabled={paneNavigationDisabled} onClick={() => { command('view.toggleResults'); focusPaneControl('.services-heading button[aria-label="Hide Services"]'); }}><PanelBottom size={14} />Services</button>}<span className={connection ? 'connection-status connected' : 'connection-status'}><span />{connection ? `Connected to ${connection.database}` : 'Not connected'}</span>{tunnel && <span className="ssh-session" title={`SSH tunnel via ${tunnel}`}><ShieldCheck size={12} />SSH tunnel</span>}{statusError ? <span className="status-error" role="alert">{statusError}</span> : <span aria-label="Catalog metadata status">{selectedMetadata ? `${selectedMetadata.tables.length} tables / ${selectedMetadata.tables.reduce((sum, table) => sum + table.columns.length, 0)} columns${Object.values(catalogLoading).some(item => item.sourceId === selectedSourceId) ? ' · Loading database details…' : selectedMetadata.catalog?.stale ? ' · Metadata needs refresh' : selectedMetadata.catalog && !selectedMetadata.catalog.complete ? ' · Details load as needed' : ' available for completion'}` : 'SQL workspace ready'}</span>}<span className="cursor-position">Ln {cursor.line}, Col {cursor.column}</span><span>UTF-8</span></footer>
    {contextMenu && <ContextMenu x={contextMenu.x} y={contextMenu.y} label={contextMenu.kind === 'editor' ? 'SQL editor actions' : 'Editor tab actions'} entries={contextMenu.kind === 'editor' ? [...editorContextEntries({ hasEditor: !!active, busy, hasSelection: cursor.selected, readOnly: !!active?.definition }).map(entry => gridBusy && !['edit.copy', 'edit.selectAll'].includes(entry.id) ? { ...entry, disabled: true } : entry), ...(!cursor.selected ? [{ id: 'source-separator', label: '', separator: true }, { id: 'tools.chooseSource', label: 'Choose Data Source…', disabled: busy }, { id: 'tools.dataSources', label: 'Data Sources…', disabled: busy }] : [])] : editorTabContextEntries({ tabIds: tabs.map(tab => tab.id), targetId: contextMenu.tabId ?? '', runningId: tabs.find(tab => tab.id === contextMenu.tabId && tabRunning(tab))?.id ?? null, targetPath: tabs.find(tab => tab.id === contextMenu.tabId)?.path ?? null, fileBusy, hasClosedTabs: !!closedTabs.length, pinnedTabIds: tabs.filter(tab => tab.pinned).map(tab => tab.id) })} onClose={() => setContextMenu(null)} onAction={id => {
      if (id === 'tab.save') void saveSqlFile(contextMenu.tabId);
      else if (id === 'tab.saveAs') void saveSqlFile(contextMenu.tabId, true);
      else if (id === 'tab.close' && contextMenu.tabId) closeTab(contextMenu.tabId);
      else if (id === 'tab.closeOther') closeTabGroup('other', contextMenu.tabId);
      else if (id === 'tab.closeAll') closeTabGroup('all');
      else if (id === 'tab.closeUnpinned') closeTabGroup('unpinned');
      else if (id === 'tab.pin') pinTab(contextMenu.tabId);
      else if (id === 'tab.closeUnmodified') closeTabGroup('unmodified');
      else if (id === 'tab.closeLeft') closeTabGroup('left', contextMenu.tabId);
      else if (id === 'tab.closeRight') closeTabGroup('right', contextMenu.tabId);
      else if (id === 'tab.reopen') reopenTab();
      else if (id === 'tab.copyPath') void copyText(tabs.find(tab => tab.id === contextMenu.tabId)?.path ?? '');
      else if (id === 'tab.rename') { const tab = tabs.find(tab => tab.id === contextMenu.tabId); if (tab) setRenameDialog({ kind: 'tab', id: tab.id, name: tab.name }); }
      else if (id === 'tab.independent') { const tab = tabs.find(tab => tab.id === contextMenu.tabId); if (tab && !tab.definition) addTab(tab.sql, tab.dataSourceId ?? null, tab.schemaName ?? null, true); }
      else if (id === 'tab.duplicate') { const tab = tabs.find(tab => tab.id === contextMenu.tabId); if (tab && !tab.definition) addTab(tab.sql, tab.dataSourceId ?? null, tab.schemaName ?? null); }
      else command(id, true);
    }} />}
    {resultMenu && <ContextMenu x={resultMenu.x} y={resultMenu.y} label="Result tab actions" entries={resultTabContextEntries(tabs.find(tab => tab.id === resultMenu.tabId)?.result?.statements.filter((_, index) => !tabs.find(tab => tab.id === resultMenu.tabId)?.hiddenResults?.includes(index)).length ?? 0, busy, !!tabs.find(tab => tab.id === resultMenu.tabId)?.pinnedResults?.includes(resultMenu.index), tabs.find(tab => tab.id === resultMenu.tabId)?.result?.statements.filter((_, index) => !tabs.find(tab => tab.id === resultMenu.tabId)?.hiddenResults?.includes(index) && !tabs.find(tab => tab.id === resultMenu.tabId)?.pinnedResults?.includes(index)).length ?? 0)} onClose={() => setResultMenu(null)} onAction={id => resultTabAction(id as ResultTabAction, resultMenu.tabId, resultMenu.index)} />}
    {gotoPosition !== null && <div className="modal-backdrop"><form ref={gotoDialog} tabIndex={-1} className="confirm-dialog" role="dialog" aria-modal="true" aria-label="Go to Line:Column" onSubmit={event => { event.preventDefault(); const match = /^(\d+)(?::(\d+))?$/.exec(gotoPosition.trim()); if (!match) return; const line = Number(match[1]), column = Number(match[2] ?? '1'); if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 1 || column < 1) return; setGotoPosition(null); editor.current?.gotoPosition(line, column); requestAnimationFrame(() => editor.current?.focus()); }}><h2>Go to Line:Column</h2><label className="form-field">Line:Column<input aria-label="Line:Column" value={gotoPosition} pattern="[0-9]+(:[0-9]+)?" required onFocus={event => event.currentTarget.select()} onChange={event => setGotoPosition(event.target.value)} /></label><div className="dialog-actions"><button type="button" className="subtle-button" onClick={() => { setGotoPosition(null); requestAnimationFrame(() => editor.current?.focus()); }}>Cancel</button><button type="submit" className="primary-button">Go</button></div></form></div>}
    {findAction && <div className="modal-backdrop action-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setFindAction(false); }}><section ref={actionDialog} tabIndex={-1} className="find-action-popup" role="dialog" aria-modal="true" aria-label="Find Action"><div className="find-action-heading"><Search size={17} /><input aria-label="Search actions" aria-controls="available-actions" aria-activedescendant={selectedAction ? `action-option-${selectedAction.id}` : undefined} autoComplete="off" spellCheck={false} placeholder="Type an action or menu name" value={actionQuery} onChange={event => { setActionQuery(event.target.value); setActionIndex(0); }} onKeyDown={event => {
      if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setActionIndex(index => enabledActions.length ? (index + (event.key === 'ArrowDown' ? 1 : -1) + enabledActions.length) % enabledActions.length : 0); }
      else if (event.key === 'Enter' && selectedAction) { event.preventDefault(); runFoundAction(selectedAction.id); }
      else if (event.key === 'Escape') { event.preventDefault(); setFindAction(false); editor.current?.focus(); }
    }} /><button className="icon-button" aria-label="Close Find Action" onClick={() => setFindAction(false)}><X size={15} /></button></div><div className="find-action-results" id="available-actions" role={actionResults.length ? 'listbox' : undefined} aria-label={actionResults.length ? 'Available actions' : undefined}>{actionResults.map(action => <button id={`action-option-${action.id}`} key={action.id} role="option" aria-selected={action.id === selectedAction?.id} disabled={action.disabled} className={action.id === selectedAction?.id ? 'selected' : ''} onClick={() => runFoundAction(action.id)}><span><strong>{action.label}</strong><small>{action.path}</small></span>{action.shortcut && <kbd>{action.shortcut}</kbd>}</button>)}{!actionResults.length && <div className="find-action-empty"><Search size={22} /><strong>No matching actions</strong><p>Try an action like Run, Format, or Data Sources.</p><button className="subtle-button" onClick={() => { setActionQuery(''); setActionIndex(0); actionDialog.current?.querySelector('input')?.focus(); }}>Clear search</button></div>}</div><footer className="find-action-footer"><span>{actionResults.length} action{actionResults.length === 1 ? '' : 's'}</span><span><kbd>↑ ↓</kbd> Navigate <kbd>↵</kbd> Run <kbd>esc</kbd> Close</span></footer></section></div>}
    {unsavedTab && <div className="modal-backdrop"><section ref={unsavedDialog} tabIndex={-1} className="confirm-dialog" role="dialog" aria-modal="true" aria-label="Unsaved SQL changes"><h2>Save changes to {tabs.find(tab => tab.id === unsavedTab)?.name}.sql?</h2><p>Your SQL has unsaved changes.</p><div className="dialog-actions"><button className="subtle-button" disabled={fileBusy} onClick={() => { setUnsavedTab(null); setPendingClose([]); }}>Cancel</button><button className="subtle-button" disabled={fileBusy} onClick={() => closeTabs(pendingClose, unsavedTab)}>Discard</button><button className="primary-button" disabled={fileBusy} onClick={() => { void saveSqlFile(unsavedTab).then(saved => { if (saved) closeTabs(pendingClose, unsavedTab, saved); }); }}>Save</button></div></section></div>}
    {analyzeRequest && <AnalyzeConfirmation statement={analyzeRequest.execution.sql} sourceName={analyzeRequest.sourceName} onCancel={() => setAnalyzeRequest(null)} onConfirm={confirmAnalyze} />}
    {schemaTools?.kind === 'design' && <SchemaDesigner sourceName={schemaTools.sources.find(source => source.id === schemaTools.sourceId)?.config.name ?? 'Data source'} schema={schemaTools.schema} table={schemaTools.table} readOnly={schemaTools.sources.find(source => source.id === schemaTools.sourceId)?.config.readOnly} onLoad={schema => loadToolSchema(schemaTools.sourceId, schema)} onOpenSql={sql => openSchemaSql(sql, schemaTools.sourceId, schemaTools.schema)} onClose={() => setSchemaTools(null)} />}
    {schemaTools?.kind === 'compare' && <SchemaCompare sources={schemaTools.sources.map(source => ({ id: source.id, name: source.config.name, readOnly: source.config.readOnly, schemas: schemaCache[source.id]?.schema.schemas }))} initialSourceId={schemaTools.sourceId} onLoad={loadToolSchema} onOpenSql={openSchemaSql} onClose={() => setSchemaTools(null)} />}
    {aiSettingsOpen && <AiSettings ai={ai} onClose={() => { setAiSettingsOpen(false); void ai.refresh(); }} />}
    {assistantContext && <QueryAssistant initialMode={assistantContext.mode} selectionLabel={assistantContext.target && (assistantContext.target.from !== 0 || assistantContext.target.to !== assistantContext.target.document.length) ? 'Selected SQL' : 'Current SQL draft'} errorContext={assistantContext.errorContext} onReplace={assistantContext.target ? replaceSuggestedQuery : undefined} activity={activity} activityOrigin={jobOrigin(assistantContext.sourceId)} onBackground={() => { closeAssistant(); showActivity(); }} schema={assistantContext.schema && assistantContext.schemaName ? { ...assistantContext.schema, searchPath: [assistantContext.schemaName] } : assistantContext.schema} currentSql={assistantContext.sql} sourceName={assistantContext.sourceName} sourceSelected={!!assistantContext.sourceId} connectionId={assistantContext.connectionId} onConnect={connectAssistantSource} onClose={closeAssistant} onApply={applySuggestedQuery} />}
    {updates.open && <UpdateDialog updates={updates} />}
    {gettingStartedOpen && <GettingStarted onClose={() => setGettingStartedOpen(false)} onConnect={() => openGettingStartedSource('general')} onImport={() => openGettingStartedSource('import')} onAiSettings={() => { setGettingStartedOpen(false); setAiSettingsOpen(true); }} />}
    {diagnosticsOpen && <SupportDiagnostics onClose={() => setDiagnosticsOpen(false)} />}
    {about && <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setAbout(false); }}><section ref={aboutDialog} tabIndex={-1} className="confirm-dialog getting-started" role="dialog" aria-modal="true" aria-label="About BirdSQL"><button className="icon-button about-close" aria-label="Close about" onClick={() => setAbout(false)}><X size={16} /></button><div className="about-brand"><img src={birdsqlMark} alt="" /><h2>BirdSQL</h2></div><p>A PostgreSQL desktop workspace with Rust, SSH tunnels, and schema-aware SQL completion.</p><p>Use the project selector to keep separate connection lists, SQL drafts, and history. Open Data Sources to connect or import DataGrip settings. Use SSH for a bastion server. Double-click tables to open data.</p><p>⌘ Return executes the statement at the cursor; ⌘ ⇧ Return executes all SQL. ⌃ Space completes identifiers. Use File → Open / Save for SQL files.</p><small>Version {appVersion} · Build {buildInfo.revision.slice(0, 7)}{buildInfo.dirty ? ' (modified)' : ''} · Independent console sessions · Table editing with manual transactions</small></section></div>}
    {renameDialog && <ConsoleRename key={`${renameDialog.kind}:${renameDialog.id}`} kind={renameDialog.kind} name={renameDialog.name} onClose={() => setRenameDialog(null)} onRename={async name => {
      if (renameDialog.kind === 'result') {
        const tab = tabsRef.current.find(item => item.id === renameDialog.id);
        const index = renameDialog.index ?? 0;
        const result = tab?.result?.statements[index];
        if (!tab || !result || tab.hiddenResults?.includes(index)) throw new Error('This result was closed before it could be renamed.');
        const resultId = gridResultId(tab, index);
        const response = await manageGridResults(resultId ? [resultId] : []);
        if (!response.ok) throw new Error(errorText(response.error));
        if (tabsRef.current.find(item => item.id === tab.id)?.result?.statements[index] !== result) throw new Error('This result changed before it could be renamed.');
        setTabs(previous => previous.map(item => item.id === tab.id ? { ...item, resultTitles: { ...item.resultTitles, [index]: name }, pinnedResultRecipes: item.pinnedResultRecipes?.map(recipe => recipe.id === item.resultRecipeIds?.[index] ? { ...recipe, title: name } : recipe) } : item)); return true;
      }
      if (renameDialog.kind === 'tab') { setTabs(previous => previous.map(tab => tab.id === renameDialog.id ? { ...tab, name } : tab)); return true; }
      const next = profilesRef.current.map(profile => profile.id === renameDialog.id ? { ...profile, config: { ...profile.config, name } } : profile);
      const response = await projects.saveProfiles(next);
      if (!response.ok) throw new Error(response.error.message);
      profilesRef.current = response.value; setProfiles(response.value);
      if (profileId === renameDialog.id) { setConnection(previous => previous ? { ...previous, name } : null); setConfig(previous => ({ ...previous, name })); }
      return true;
    }} />}
    {executionChooser && <ExecutionChooser options={executionChooser.options} onPreview={range => editor.current?.previewExecution(range)} onClose={() => setExecutionChooser(null)} onExecute={chosen => { const { tabId, sourceId, schemaName, explain, analyze } = executionChooser; setExecutionChooser(null); withParameters(chosen, tabId, execution => { if (analyze) requestAnalyze(execution, tabId, sourceId, schemaName); else if (explain) void explainExecution(execution, sourceId, schemaName); else void runExecution({ execution, tabId, sourceId, schemaName }); }); }} />}
    {parameterRequest && <QueryParameters sql={parameterRequest.execution.sql} names={parameterRequest.names} scope={parameterRequest.tabId} onCancel={() => setParameterRequest(null)} onRun={sql => { const { execution, proceed } = parameterRequest; setParameterRequest(null); proceed({ ...execution, sql }); }} />}
    {sourceCredentials && <SourceCredentials key={`${sourceCredentials.sourceId}:${sourceCredentials.kind}`} name={profiles.find(profile => profile.id === sourceCredentials.sourceId)?.config.name ?? 'data source'} error={sourceCredentials.error} onClose={() => { setSourceCredentials(null); pendingExecution.current = null; pendingSourceRequest.current = null; pendingCatalogRequest.current = null; catalogSequence.current++; }} onConnect={async password => {
      const source = profilesRef.current.find(profile => profile.id === sourceCredentials.sourceId);
      if (!source) return false;
      if (!await storeCredentials(source, { password, sshPassword: sshSecrets.current.get(source.id)?.password ?? '', sshPassphrase: sshSecrets.current.get(source.id)?.passphrase ?? '' })) { setSourceCredentials(previous => previous ? { ...previous, error: 'The password could not be saved to macOS Keychain. Check the status message and retry.' } : null); return false; }
      if (sourceCredentials.kind === 'assistant') {
        const reply = await connectAssistantSource();
        if (reply.ok) setSourceCredentials(null);
        return reply.ok;
      }
      if ((sourceCredentials.kind === 'definition' || sourceCredentials.kind === 'usages') && pendingCatalogRequest.current) {
        const request = pendingCatalogRequest.current;
        if (request.kind === 'usages') findUsages(request.symbol, request.owner, false);
        const success = await loadCatalog(request);
        if (success) setSourceCredentials(null);
        return success;
      }
      const success = sourceCredentials.kind === 'introspect' ? await introspectSource(source.id, true) : sourceCredentials.kind === 'object' && sourceCredentials.table ? await refreshObject(sourceCredentials.table, source.id) : sourceCredentials.kind === 'connect' ? await connectSource(source.id) : await managerConnect(sourceConfig(source), source.id);
      if (!success && lastConnectFailure.current && sourceCredentials.kind === 'execute') setSourceCredentials(previous => previous ? { ...previous, error: connectionErrorText(lastConnectFailure.current!, sourceConfig(source)) } : null);
      return success;
    }} />}
    {pgTool && <PgToolsDialog sshEnabled={!!profiles.find(source => source.id === pgTool.sourceId)?.config.ssh?.enabled} mode={pgTool.mode} sourceName={profiles.find(source => source.id === pgTool.sourceId)?.config.name ?? 'Data source'} target={(() => { const config = profiles.find(source => source.id === pgTool.sourceId)?.config; return config ? `${config.database} @ ${config.host}:${config.port}` : ''; })()} initialScope={pgTool.scope} onBackup={backupDatabase} onRestore={restoreDatabase} onCancel={async id => { await activity.cancel(id); const job = activity.jobs.find(job => job.id === id); if (job?.state === 'running' && job.detail) throw new Error(job.detail); }} onBackground={() => { setPgTool(null); showActivity(); }} onClose={() => setPgTool(null)} />}
    {ddlExport && <DdlExportDialog sourceName={profiles.find(source => source.id === ddlExport.sourceId)?.config.name ?? 'Data source'} database={profiles.find(source => source.id === ddlExport.sourceId)?.config.database ?? ''} initialScope={ddlExport.scope} onExport={exportDdl} onBackground={() => { setDdlExport(null); showActivity(); }} onClose={() => setDdlExport(null)} />}
    {modal && <ConnectionManager initialTab={managerInitialTab} initialConfig={config} initialProfileId={managerId} profiles={profiles} connecting={connecting} error={connectError} sshHostKey={sshHostKey} onClearError={() => { setConnectError(''); setSshHostKey(null); }} onChoose={async id => { const source = profilesRef.current.find(profile => profile.id === id); return source && await ensureCredentials(source) ? sourceConfig(source) : null; }} onClose={() => { pendingExecution.current = null; pendingSourceRequest.current = null; setModal(false); }} onConnect={managerConnect} onSave={saveProfile} onImport={importProfiles} onImportCredentials={importDataGripCredentials} onRemove={removeProfile} />}
    {symbolPopup && <SqlSymbolPopup symbols={symbolPopup.symbols} mode={symbolPopup.mode} metadata={selectedMetadata} onNavigate={symbol => symbolPopup.mode === 'usages' ? findUsages(symbol) : navigateSymbol(symbol, symbolPopup.selectIn)} onClose={() => { setSymbolPopup(null); requestAnimationFrame(() => editor.current?.focus()); }} />}
    {usagesPopup && <FindUsages searchId={usagesPopup.searchId} projectScope={!usagesPopup.symbol.range} projectLoading={usagesPopup.diskLoading} projectProgress={usagesPopup.diskProgress} projectError={usagesPopup.diskError} projectWarnings={usagesPopup.diskWarnings} projectRoots={usagesPopup.roots} projectTruncated={usagesPopup.diskTruncated} sourceLabel={`${profiles.find(source => source.id === usagesPopup.owner.sourceId)?.config.name ?? 'Unbound SQL'} · schema ${usagesPopup.owner.schemaName ?? '<default>'}`} navigating={usagesPopup.navigating} onRefresh={() => findUsages(usagesPopup.symbol, usagesPopup.owner)} onAddFolder={() => void changeProjectFolder()} targetLabel={[usagesPopup.symbol.schema, usagesPopup.symbol.kind === 'column' ? usagesPopup.symbol.table : null, usagesPopup.symbol.columnInfo?.name ?? usagesPopup.symbol.name].filter(Boolean).join('.')} result={usagesPopup.result} catalog={usagesPopup.catalog} catalogLoading={usagesPopup.loading} catalogError={usagesPopup.error} onNavigate={navigateUsage} onCatalogNavigate={navigateCatalogUsage} onClose={() => { setUsagesPopup(null); invalidateCatalog(); requestAnimationFrame(() => editor.current?.focus()); }} />}
    {preferencesOpen && <PreferencesDialog preferences={preferences} preferencesError={preferencesError} onChange={updatePreferences} onReset={resetPreferences} completion={completionLearning} onClose={() => setPreferencesOpen(false)} />}
    {projectTransfer && <ProjectTransferDialog mode={projectTransfer.mode} project={projectTransfer.project} projects={projects.workspace?.projects ?? []} preferences={preferences} onPreferences={updatePreferences} onImport={projects.importProject} onClose={() => setProjectTransfer(null)} />}
    {completionSettingsOpen && <CompletionSettings store={completionLearning} onClose={() => setCompletionSettingsOpen(false)} />}
    {help && <div className="shortcut-popover"><div><strong>At your fingertips</strong><button className="icon-button" aria-label="Close shortcuts" onClick={() => setHelp(false)}><X size={14} /></button></div><p>Run statement or selection<kbd>⌘ Return</kbd></p><p>Run all statements<kbd>⌘ ⇧ Return</kbd></p><p>Show autocomplete<kbd>⌃ Space</kbd></p><p>New query tab<kbd>⌘ N</kbd></p><p>Find in editor<kbd>⌘ F</kbd></p><p>Indent selection<kbd>Tab</kbd></p></div>}
  </div>;
}
