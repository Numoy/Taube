import { formatDatabaseError } from './workbenchActions';
import { QueryError, QueryOutput, QueryRunning } from './QueryOutput';
import { useWorkspaceShortcuts } from './useWorkspaceShortcuts';
import { FindActionDialog } from './FindActionDialog';
import { GettingStarted } from './GettingStartedDialog';
import { SupportDiagnostics } from './SupportDiagnostics';
import { AiSettings } from './AiSettings';
import { ClaudeTerminal } from './ClaudeTerminal';
import { AssistantPanel } from './AssistantPanel';
import { SchemaDesigner } from './SchemaDesigner';
import { SchemaCompare } from './SchemaCompare';
import { QueryExecutionDialogs } from './useQueryActions';
import { workspaceMenus } from './workspaceMenus';
import { PreferencesDialog } from './PreferencesDialog';
import { ProjectTransferDialog } from './ProjectTransferDialog';
import { QueryPlanView } from './QueryPlanView';
import { parseQueryPlan } from './queryPlan';
import { useEffect } from 'react';
import {
  ArrowLeft, ArrowRight, Braces, Check, ChevronDown, ChevronRight, CircleHelp, Download, LoaderCircle,
  Moon, PanelBottom, PanelLeft, Plus, Search, ShieldCheck, Sun, X, Minus, Menu, Pin, Sparkles,
  WandSparkles,
} from 'lucide-react';
import birdsqlMark from './assets/birdsql-mark.svg';
import { CompletionSettings } from './CompletionSettings';
import { UpdateDialog } from './UpdateDialog';
import { PgToolsDialog } from './PgToolsDialog';
import { ServerActivity } from './ServerActivity';
import { DdlExportDialog } from './DdlExportDialog';
import { QueryAssistant } from './QueryAssistant';
import { buildInfo } from './buildInfo';
import { version as appVersion } from '../../package.json';
import { Editor } from './Editor';
import { api } from './api';
import { consoleSessionKey, sessionHasWork } from './consoleSessions';
import { connectionErrorText } from './connection';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ConnectionManager } from './ConnectionManager';
import { DatabaseExplorer } from './DatabaseExplorer';
import { WorkspaceNavigationDialogs } from './WorkspaceNavigationDialogs';
import { definitionDeclarations, definitionSymbol } from './definitionNavigation';
import { ActionMenu, ContextMenu, MenuBar } from './Menus';
import SourceCredentials from './SourceCredentials';
import SourceSelector from './SourceSelector';
import { editorContextEntries, editorTabContextEntries } from './EditorContextEntries';
import { ConsoleRename } from './ConsoleRename';
import { toCsv } from './results';
import EditableGrid from './EditableGrid';
import { pendingGridRows } from './gridDrafts';
import { GridTransactionStatus } from './GridTransactionStatus';
import { ProjectSwitcher } from './ProjectSwitcher';
import {
  QueryConsoleIcon as FileCode2, FolderIcon as FolderOpen, HistoryIcon as Clock3, RunIcon as Play,
  StopIcon as Square, ServicesIcon, OutputIcon, DatabaseIcon as ConnectedDatabase,
} from './DatabaseIcons';
import { ServicesTree } from './ServicesTree';
import { ResultTabs, resultTabContextEntries, type ResultTabAction } from './ResultTabs';
import { pinnedOriginalSql } from './pinnedResults';
import { RecoveryDialog } from './RecoveryDialog';
import './recovery.css';
import './transactions.css';
import './services.css';
import './definition-source.css';
import { useWorkbenchState } from './useWorkbenchState';
import { useWorkbenchProject } from './useWorkbenchProject';
import { useWorkbenchAssistant } from './useWorkbenchAssistant';
import { useDataSourceActions } from './useDataSourceActions';
import { createResultActions } from './createResultActions';
import { useConsoleExecution } from './useConsoleExecution';
import { createEditorTabActions } from './createEditorTabActions';
import { createDatabaseTools } from './createDatabaseTools';
import { defaultConnection } from './workbenchActions';

export function App() {
  const workspace = useWorkbenchState();
  const {
    currentId, editor, unsavedTab, fileBusy, setUnsavedTab, setPendingClose, closedTabs, editorStates,
    active, cursor, tabsRef, history, queryTabList, runDescription, hasRunnableDocument, runnable,
    runLabel, targetLines, currentHint, setCursor, outline, tabAwaitingClose, closeSaveError,
    pendingClose, tabs, setTabs,
  } = workspace.editor;
  const {
    databaseSessionId, gridDrafts, profileId, running, refreshing, connection, databaseSession,
    connecting, transaction, anySessionHasWork, validSessionSource, metadata, tabRunning,
    pendingExecution, databaseSessions, tunnel, setConnection, lastConnectFailure,
  } = workspace.sessions;
  const {
    selectedMetadata, setManagerInitialTab, managerInitialTab, modal, sourceCredentials,
    sourceMutation, selectedSourceId, setManagerId, setConfig, setConnectError, setSshHostKey,
    setModal, profilesRef, loadingCredentials, selectedConnectionConfig, profiles, displayProfileId,
    sourceMetadata, sourceErrors, catalogErrors, catalogLoading, loadingSources, sourceSaving,
    contextConnectionConfig, setProfiles, setSourceCredentials, pendingSourceRequest, storeCredentials,
    rememberedCredentials, sourceConfig, config, managerId, connectError, sshHostKey,
    ensureCredentials, importDataGripCredentials, schemaCache,
  } = workspace.sources;
  const {
    planBaseline, setPlanBaseline, gridSessions, foregroundResultExports, gridOperation,
    visibleResults, serviceOutput, selectedResult, recoveryTabId, statement, gridBusy, pageBusy,
    showMonitor, setShowMonitor, outputSelected, selectedColdRecipe, setGridRevision, exportProgress,
    setRecoveryTabId,
  } = workspace.results;
  const {
    projectTransfer, setProjectTransfer, projectSnapshot, projectGeneration, closingRef, closing,
    projectDialog, setProjectDialog, setProjectsOpen, setProjectWindowMode, projectsOpen,
    projectWindowMode,
  } = workspace.projects;
  const {
    aiSettingsOpen, completionSettingsOpen, assistantContext, setCompletionSettingsOpen,
    setAiSettingsOpen, ai, aiInlineStatus, setAiChatBusy, completionLearning,
  } = workspace.assistant;
  const { activity, activityViewRequest } = workspace.jobs;
  const {
    pgTool, ddlExport, schemaTools, serverMonitor, setSchemaTools, setPgTool, setDdlExport,
  } = workspace.tools;
  const {
    navigationInteraction, workbench, lastContentFocus, revealSidebar, layout, sidebar, resultsVisible,
    servicesTreeVisible, focusPaneControl, showSidebar, rightPanel, nativeMac, sidebarWidth,
  } = workspace.layout;
  const {
    preferencesOpen, setPreferencesOpen, setTheme, theme, setEditorFontSize, editorFontSize,
    preferences, preferencesError, updatePreferences, resetPreferences,
  } = workspace.preferences;
  const {
    setHelp, setAbout, setFindAction, setContextMenu, setSourceMenu, setResultMenu, setStatusError,
    renameDialog, gettingStartedOpen, diagnosticsOpen, findAction, about, resultMenu,
    setGettingStartedOpen, setDiagnosticsOpen, menuHandler, help, setRenameDialog, sourceMenu,
    statusError, contextMenu, gotoDialog, actionDialog, unsavedDialog, aboutDialog, setGotoPosition,
    gotoPosition,
  } = workspace.dialogs;
  const projectScope = useWorkbenchProject(workspace, {
    reviewSourceSettings: (source, request) => dataSources.reviewSourceSettings(source, request),
    navigationFailure: (error, source, kind, table) => dataSources.navigationFailure(error, source, kind, table),
    showActivity: () => resultActions.showActivity(),
    runExecution: request => queryExecution.runExecution(request),
    openPlanTab: (sql, sourceId, schemaName, analyze) => queryExecution.openPlanTab(sql, sourceId, schemaName, analyze),
    selectTab: (id, preserveSelection, focusTab) => editorTabs.selectTab(id, preserveSelection, focusTab),
  });
  const {
    projects, updates, projectBusy, currentProject, addTab, externalDialog, ddlExportActionBusy,
    hasGridDrafts, transactionPending, projectName, personalization, queryActions, navigation,
  } = projectScope;
  const {
    setSymbolPopup, setUsagesPopup, invalidateCatalog, usagesPopup, symbolPopup, showSqlSymbol,
    navigateHistory, navigationHistory, explorerReveal, definitionLoading, navigationOrigin,
    loadCatalog, editorSelection, changeProjectFolder, projectFilesLoading, refreshProjectFiles,
    projectFilesError, projectFiles, openProjectFile, cancelCatalogRequest, pendingCatalogRequest,
    retryCatalog,
  } = projectScope.navigation;
  const {
    executionChooser, parameterRequest, analyzeRequest, chooseExecution, run, explain,
  } = projectScope.queryActions;
  const sqlAssistant = useWorkbenchAssistant(workspace, projectScope, {
    refreshSchema: (id, complete) => dataSources.refreshSchema(id, complete),
    reviewSourceSettings: (source, request) => dataSources.reviewSourceSettings(source, request),
    connect: (nextConfig, id, preserveRows) => dataSources.connect(nextConfig, id, preserveRows),
    navigationFailure: (error, source, kind, table) => dataSources.navigationFailure(error, source, kind, table),
  });
  const {
    openAssistant, inlineStatusHint, inlineStatusLabel, inlineCompletion, aiScopeKey,
    aiChatConnectionId, aiMetadataRevision, aiChatContext, getAiChatContext, prepareAiChatContext,
    applyAiChat, openAiConsole, revealAiReference, cancelInlineRequests, replaceSuggestedQuery,
    closeAssistant, connectAssistantSource, applySuggestedQuery,
  } = sqlAssistant;

  function dismissShortcutPopups(popup: boolean) {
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
  }

  useWorkspaceShortcuts(workbench, {
    command, onEscape: dismissShortcutPopups, onError: setStatusError,
    blocked: () => !!(modal || sourceCredentials || renameDialog || projectDialog || unsavedTab || closingRef.current || projects.lockedRef.current || !projects.ready),
  });
  useEffect(() => { const retained = new Set(tabs.flatMap(tab => tab.result?.statements.flatMap((statement, index) => tab.hiddenResults?.includes(index) ? [] : [`${tab.id}:${tab.resultIds?.[index] ?? statement.page?.token ?? statement.edit?.token ?? index}`]) ?? [])); for (const id of gridSessions.current.keys()) if (!retained.has(id)) gridSessions.current.delete(id); }, [tabs]);
  useEffect(() => { const retained = new Set([...tabs, ...closedTabs].map(tab => tab.id)); for (const id of editorStates.current.keys()) if (!retained.has(id)) editorStates.current.delete(id); }, [tabs, closedTabs]);

  const dataSources = useDataSourceActions(workspace, projectScope, {
    gridResultIds: (items, executingId, owner) => resultActions.gridResultIds(items, executingId, owner),
    syncTransaction: () => resultActions.syncTransaction(),
  });
  const {
    manage, introspectSource, refreshSchema, disconnect, loadCatalogDetails, duplicateSource,
    refreshObject, connectSource, openGettingStartedSource, saveProfile, importProfiles,
    removeProfile,
  } = dataSources;
  const resultActions = createResultActions(workspace, projectScope, dataSources, {
    runExecution: request => queryExecution.runExecution(request),
  });
  const {
    selectResult, submitGridDraft, finishGridTransaction, loadPinnedResult, requestGridPage,
    exportResult, backgroundResultExport, cancelResultExport, jobOrigin, showActivity, gridResultId,
    manageGridResults,
  } = resultActions;
  const queryExecution = useConsoleExecution(workspace, projectScope, sqlAssistant, dataSources, resultActions);
  const { cancel, previewTable, selectSource, navigateRelated, managerConnect } = queryExecution;
  const editorTabs = createEditorTabActions(workspace, projectScope, resultActions);
  const {
    selectTab, resultTabAction, openSqlFile, saveSqlFile, closeTab, closeTabGroup, pinTab, reopenTab,
    maximizeEditor, chooseServicesVisibility, closeTabs, saveClosingTab,
  } = editorTabs;
  const databaseTools = createDatabaseTools(workspace, projectScope, dataSources, resultActions, editorTabs);
  const {
    openSchemaTools, openServerMonitor, openPgTool, openDdlExport, withToolSource, closeServerMonitor,
    loadToolSchema, openSchemaSql, backupDatabase, restoreDatabase, exportDdl,
  } = databaseTools;

  async function copyText(text: string) {
    const response = await api.copyText(text);
    if (!response.ok) setStatusError(response.error.message);
    return response.ok;
  }
  async function readText() { const response = await api.readText(); if (!response.ok) { setStatusError(response.error.message); throw new Error(response.error.message); } return response.value; }
  function nextQuery(direction: number) { if (tabs.length) selectTab(tabs[(tabs.findIndex(tab => tab.id === active?.id) + direction + tabs.length) % tabs.length].id); }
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
      case 'view.ai': layout.toggleRightPane('ai'); break;
      case 'ai.settings': setAiSettingsOpen(true); break;
      case 'ai.toggleInline': ai.setInlineEnabled(!ai.inlineEnabled); break;
      case 'view.files': layout.toggleRightPane('files'); break;
      case 'view.structure': layout.toggleRightPane('structure'); break;
      case 'view.history': revealSidebar('history'); break;
      case 'view.toggleExplorer': revealSidebar(sidebar, true); break;
      case 'view.toggleResults': chooseServicesVisibility(!resultsVisible); break;
      case 'view.autoResults': chooseServicesVisibility(null); break;
      case 'view.toggleServiceTree': layout.setServicesTreeVisible(!servicesTreeVisible); break;
      case 'view.toggleTheme': setTheme(theme === 'dark' ? 'light' : 'dark'); break;
      case 'view.editorZoomIn': setEditorFontSize(size => Math.min(22, size + 1)); break;
      case 'view.editorZoomOut': setEditorFontSize(size => Math.max(10, size - 1)); break;
      case 'view.editorZoomReset': setEditorFontSize(13); break;
      case 'navigate.findAction': setFindAction(true); break;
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
  const menuGroups = workspaceMenus({ active, tabs, projectList: projects.workspace?.projects ?? [], currentProjectId: currentProject?.id, projectBusy, busy, ddlExportBusy: ddlExportActionBusy, activityBusy: activity.hasActive(), selectedSourceId, profileId, hasGridDrafts, transactionPending, readOnly: !!selectedConnectionConfig?.readOnly, sourceCount: profiles.length, connection: !!connection, running, gridBusy, pageBusy, transaction, fileBusy, sidebarVisible: showSidebar, sidebar, rightPanel, resultsVisible, maximized: layout.maximized, theme, canGoBack: !!navigationHistory.back.length, canGoForward: !!navigationHistory.forward.length, hasClosedTabs: !!closedTabs.length });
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

  return <div ref={workbench} className={`workbench ${nativeMac ? 'native-macos' : ''}`} style={{ '--sql-font-size': `${editorFontSize}px`, '--ai-panel-width': `${layout.sizes.ai}px` } as React.CSSProperties}>
    <header className="titlebar" inert={externalDialog} onMouseDown={event => { if (event.button === 0 && !(event.target as HTMLElement).closest('button,input,select,[role=menu],[role=menubar]')) void getCurrentWindow().startDragging(); }} onDoubleClick={event => { if (!(event.target as HTMLElement).closest('button,[role=menu],[role=menubar]')) void getCurrentWindow().toggleMaximize(); }}>
      <div className="brand" title="BirdSQL"><img className="brand-mark" src={birdsqlMark} alt="BirdSQL" /><span>BirdSQL</span></div>
      <ProjectSwitcher onTransfer={mode => { if (!projectBusy && currentProject) setProjectTransfer({ mode, project: { ...currentProject, ...projectSnapshot } }); }} error={projects.error} windowWarning={projects.windowWarning} onDismissWindowWarning={projects.clearWindowWarning} workspace={projects.workspace} disabled={projectBusy} open={projectsOpen} setOpen={open => { setProjectsOpen(open); if (!open) setProjectWindowMode(false); }} dialog={projectDialog} setDialog={setProjectDialog} windowMode={projectWindowMode} onOpenWindow={id => projectBusy ? Promise.resolve(false) : projects.openWindow(id)} onSelect={id => projectBusy ? Promise.resolve(false) : projects.select(id)} onAdd={projects.add} onRename={projects.rename} onRemove={projects.remove} />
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
      <div className="workspace-panels"><div className="workspace-top" style={{ flex: resultsVisible ? `0 0 ${layout.sizes.editor}%` : '1' }}>

      {showSidebar && <><aside className="sidebar" id="workspace-explorer" inert={gridBusy} style={{ width: sidebarWidth }}>
        {sidebar === 'database' ? <DatabaseExplorer viewMenu={navigatorMenu} onDesignTable={(id, schema, table) => openSchemaTools('design', id, schema, table)} onCompareSchemas={id => openSchemaTools('compare', id)} restoreBlocked={anySessionHasWork()} onBackup={(id, scope) => openPgTool('backup', id, scope)} onRestore={id => openPgTool('restore', id)} onExportDdl={openDdlExport} reveal={explorerReveal ?? undefined} key={currentProject?.id} projectId={currentProject?.id ?? 'default'} projectName={projectName} onHide={layout.hideExplorer} connection={connection} profileId={displayProfileId} profiles={profiles} metadata={validSessionSource ? metadata : null} sourceMetadata={sourceMetadata} sourceErrors={{ ...sourceErrors, ...Object.fromEntries(Object.entries(catalogErrors).map(([key, error]) => [Object.keys(schemaCache).find(id => key.startsWith(`${id}:`)) ?? key, error])) }} catalogLoading={Object.values(catalogLoading)} onLoadCatalog={(id, request) => void loadCatalogDetails(id, request)} onDuplicateSource={id => { void duplicateSource(id); }} onRefreshObject={(table, id) => { if (id) void refreshObject(table, id); }} loadingSourceIds={loadingSources} onExpandSource={id => { void introspectSource(id); }} onRefreshSource={id => { void introspectSource(id, true); }} onConnectSource={id => { void connectSource(id); }} onDisconnectSource={id => { if (id === profileId) void disconnect(); }} refreshing={refreshing} busy={busy || sourceSaving} onManage={manage} onRenameProfile={id => { const source = profilesRef.current.find(profile => profile.id === id); if (source && !busy) setRenameDialog({ kind: 'source', id, name: source.config.name }); }} onAction={command} onCopy={text => void copyText(text)} onQuery={(text, sourceId) => { addTab(text, sourceId); }} onOpenTable={previewTable} onInsert={(text, sourceId) => { if (!sourceId || sourceId === selectedSourceId) editor.current?.insert(text); else addTab(text, sourceId, null); }} /> : <><div className="sidebar-heading history-heading">{navigatorMenu}<button className="icon-button" aria-label="Hide history" onClick={layout.hideExplorer}><Minus size={15} /></button></div><div className="project-history-note">{projectName}</div><div className="query-history">{history.length ? history.map((entry, index) => <button key={index} className="history-item" onClick={() => addTab(entry.sql)}><span><FileCode2 size={14} />{entry.time}<small>{Math.round(entry.duration)} ms</small></span><code>{entry.sql.slice(0, 150)}</code></button>) : <div className="tree-empty">No query history.<small>Executed SQL appears here for this project.</small></div>}</div></>}

      </aside>
      <div className="panel-divider sidebar-divider" inert={gridBusy} {...layout.divider('sidebar')} />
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
      {rightPanel === 'ai' && <div className="ai-divider" {...layout.divider('ai')} />}
      <div className={ai.choice === 'claude' ? 'ai-panel-slot claude-panel-slot' : 'ai-panel-slot'} id="workspace-ai-chat" hidden={rightPanel !== 'ai'} style={{ width: layout.sizes.ai }}>
        <AssistantPanel
          requestScopeKey={JSON.stringify([aiScopeKey, aiChatConnectionId, aiMetadataRevision, ai.ready, ai.choice === 'cloud' ? ai.cloud?.revision : null, closing, projects.switching])}
          context={aiChatContext} getContext={getAiChatContext} prepareContext={prepareAiChatContext}
          provider={ai.provider} providerLabel={ai.providerLabel} recipient={ai.recipient} ready={ai.ready} unavailableReason={ai.unavailableReason}
          visible={!!ai.provider && rightPanel === 'ai'} onConfigure={() => setAiSettingsOpen(true)} onHide={layout.hideRightPane}
          onApply={applyAiChat} onOpenConsole={openAiConsole} onRevealReference={revealAiReference}
          onBeforeSend={cancelInlineRequests} onBusyChange={setAiChatBusy}
        />
        {ai.choice === 'claude' && <ClaudeTerminal
          key={JSON.stringify([currentProject?.id, ai.grantRevision, ai.ready])}
          revision={ai.grantRevision} ready={ai.ready} unavailableReason={ai.unavailableReason}
          visible={rightPanel === 'ai'} onConfigure={() => setAiSettingsOpen(true)} onHide={layout.hideRightPane}
        />}
      </div>
      {rightPanel && rightPanel !== 'ai' && <aside className="right-tool-window" inert={gridBusy} aria-label={rightPanel === 'files' ? 'Files tool window' : 'Structure tool window'}><div className="sidebar-heading"><span>{rightPanel === 'files' ? 'Files' : 'Structure'}</span><button className="icon-button" aria-label="Hide right tool window" onClick={layout.hideRightPane}><X size={14} /></button></div>{rightPanel === 'files' ? <><div className="files-toolbar"><button className="subtle-button" onClick={() => void openSqlFile()}><FolderOpen size={14} />Open SQL File…</button><button className="subtle-button" disabled={fileBusy} onClick={() => void changeProjectFolder()}><Plus size={14} />Add SQL Folder…</button><button className="subtle-button" disabled={projectFilesLoading} onClick={() => void refreshProjectFiles()}>Refresh SQL Folders</button></div><div className="file-tree"><div className="project-file-root"><ChevronRight size={13} className="rotate" /><FolderOpen size={14} />{projectName}</div>{projectFilesLoading && <p role="status">Loading project SQL files…</p>}{projectFilesError && <p role="alert">{projectFilesError}</p>}{!projectFiles?.roots.length && !projectFilesLoading && <p className="tree-empty">Add a SQL folder to include unopened project files.</p>}{projectFiles?.roots.map(root => <div className="sql-folder-root" key={root}><FolderOpen size={14} /><span title={root}>{root}</span><button className="icon-button" aria-label={`Remove SQL folder ${root}`} disabled={fileBusy} onClick={() => void changeProjectFolder(root)}><X size={13} /></button></div>)}{projectFiles?.files.map(file => <button className={active?.path && (projectFiles.aliases[active.path] ?? active.path) === file.path ? 'selected' : ''} key={file.path} title={file.path} aria-label={`Open project SQL file ${file.path}`} disabled={fileBusy} onClick={() => void openProjectFile(file.path)}><FileCode2 size={14} /><span>{file.path}</span></button>)}{(projectFiles?.warnings.length || projectFiles?.truncated) ? <details className="sql-folder-warnings"><summary>Project file scan details</summary>{projectFiles.truncated && <p>The folder scan reached its file or size limit.</p>}{projectFiles.warnings.map((warning, at) => <p key={at}>{warning}</p>)}</details> : null}<div className="tree-database"><FolderOpen size={14} />Open SQL documents</div>{tabs.map(tab => <button className={tab.id === active?.id ? 'selected' : ''} key={tab.id} title={tab.path ?? 'Unsaved query console'} onClick={() => selectTab(tab.id)}><FileCode2 size={14} /><span>{tab.name}.sql</span>{tab.sql !== tab.savedSql && <i className="unsaved-dot" />}</button>)}</div></> : <div className="sql-structure"><div className="tree-database"><FileCode2 size={14} />{active ? `${active.name}.sql` : 'No open file'}</div>{outline.map((item, index) => <button key={item.offset} onClick={() => editor.current?.focusError(item.offset)}><span>{index + 1}</span><code>{item.label}</code></button>)}{!outline.length && <p className="tree-empty">No SQL statements.</p>}</div>}</aside>}
</div>
      {(resultsVisible || serverMonitor) && <>{resultsVisible && <div className="panel-divider results-divider" inert={gridBusy} {...layout.divider('editor')} />}<section className="services-dock" hidden={!resultsVisible} inert={gridBusy} aria-label="Services" id="workspace-services"><div className="services-heading"><span><ServicesIcon size={15} />Services</span>{serverMonitor && <div className="monitor-view-switch" role="group" aria-label="Services view"><button aria-pressed={!showMonitor} onClick={() => setShowMonitor(false)}>Query results</button><button aria-pressed={showMonitor} onClick={() => setShowMonitor(true)}>Server activity</button></div>}<ActionMenu label="Services view options" entries={[{ id: 'view.toggleServiceTree', label: 'Show Services Tree', checked: servicesTreeVisible }, { id: 'view.autoResults', label: 'Show automatically for query results', checked: layout.resultsOverride === null }, { id: 'view.toggleResults', label: 'Hide Services' }]} onAction={id => command(id, true)} /><button className="icon-button" aria-label="Hide Services" title="Hide Services" aria-expanded={true} aria-controls="workspace-services" onClick={() => { chooseServicesVisibility(false); focusPaneControl('.services-toggle'); }}><Minus size={16} /></button></div>
        {serverMonitor && <ServerActivity key={JSON.stringify([serverMonitor.sourceId, serverMonitor.generation, serverMonitor.identity])} visible={resultsVisible && showMonitor} sourceName={serverMonitor.name} readOnly={serverMonitor.readOnly} onLoad={lifetime => withToolSource(serverMonitor.sourceId, config => api.serverActivity(config), serverMonitor, lifetime)} onSignal={(signal, lifetime) => withToolSource(serverMonitor.sourceId, config => api.signalServerBackend(config, signal), serverMonitor, lifetime)} onClose={closeServerMonitor} />}
        <div className="services-body" hidden={!!serverMonitor && showMonitor}>{servicesTreeVisible && <><div className="services-tree-width" style={{ width: layout.sizes.services }}><ServicesTree activity={activity} activityViewRequest={activityViewRequest} key={currentProject?.id ?? 'default'} sessions={tabs.filter(tab => tab.result || tab.error || tabRunning(tab)).map(tab => ({ id: tab.id, name: tab.name, sourceId: tab.dataSourceId ?? null, sourceName: profiles.find(profile => profile.id === tab.dataSourceId)?.config.name ?? 'No data source', duration: tab.error || tabRunning(tab) ? null : tab.result?.durationMs ?? null, running: tabRunning(tab), error: !!tab.error }))} activeId={active?.id ?? null} running={!!running} onSelect={selectTab} onNew={() => addTab()} onStop={() => void cancel()} /></div><div className="panel-divider services-tree-divider" {...layout.divider('services')} /></>}{active ? <>         <section className="results-panel">
          <div className="results-toolbar"><ResultTabs consoleId={active.id} items={visibleResults} titles={{ ...active.resultCaptions, ...active.resultTitles }} pinned={active.pinnedResults} recipeIds={active.resultRecipeIds} resultIds={active.resultIds} selected={outputSelected ? null : selectedResult.index} busy={busy} onSelect={index => selectResult(active.id, index)} onClose={index => resultTabAction('result.close', active.id, index)} onContextMenu={(x, y, index) => setResultMenu({ x, y, tabId: active.id, index })} />{active.result && statement && !outputSelected && running !== active.id ? <div className="results-actions">{!active.error && !active.retainedResults?.includes(selectedResult.index) && <span className="query-duration"><Clock3 size={12} />{Math.round(active.result.durationMs)} ms</span>}<button className="subtle-button" disabled={!statement.columns.length} onClick={() => { void api.exportCsv(toCsv(statement)).then(response => { if (!response.ok) setStatusError(response.error.message); }); }}><Download size={14} />Export CSV</button></div> : null}</div>
          <div className="service-result-content" id={`query-result-${active.id}`} role="tabpanel" aria-labelledby={`result-tab-${active.id}-${selectedResult?.index ?? 0}`} hidden={outputSelected}>
          {running === active.id && !outputSelected ? <QueryRunning /> : selectedColdRecipe ? <div className="results-empty pinned-result-placeholder"><Pin size={24} /><h3>Pinned result</h3><p>{active.restoreErrors?.[selectedColdRecipe.id] ?? selectedColdRecipe.restoreReason ?? 'Select Load Result to reconnect and restore this result from its original SQL.'}</p><pre>{pinnedOriginalSql(selectedColdRecipe)}</pre><div><button className="primary-button" disabled={busy || !selectedColdRecipe.spec} onClick={() => loadPinnedResult(active.id, selectedColdRecipe.id)}>Load Result</button><button className="subtle-button" disabled={busy} onClick={() => addTab(pinnedOriginalSql(selectedColdRecipe), selectedColdRecipe.sourceId, selectedColdRecipe.schemaName)}>Open Original SQL</button></div></div> : active.error && !!selectedResult && !outputSelected && !active.retainedResults?.includes(selectedResult.index) ? <QueryError error={active.error} /> : statement ? statement.columns.length ? <>
            {!statement.edit && parseQueryPlan(statement) ? <QueryPlanView key={`${active.id}:${active.resultIds?.[selectedResult?.index ?? 0] ?? selectedResult?.index}`} value={statement} query={active.resultSqls?.[selectedResult?.index ?? 0] ?? active.resultSql ?? active.sql} baseline={planBaseline} onBaselineChange={setPlanBaseline} /> : <EditableGrid key={`${active.id}:${active.resultIds?.[selectedResult?.index ?? 0] ?? statement.page?.token ?? statement.edit?.token ?? selectedResult?.index}`} sessionId={`${active.id}:${active.resultIds?.[selectedResult?.index ?? 0] ?? statement.page?.token ?? statement.edit?.token ?? selectedResult?.index}`} sessions={gridSessions.current} statement={statement} schema={selectedMetadata} onNavigateRelated={request => navigateRelated(active.id, statement, request)} defaultPageSize={preferences.defaultPageSize} rowHeight={preferences.density === 'comfortable' ? 32 : 27} onPageRequest={statement.page ? request => requestGridPage(active.id, statement, request) : undefined} drafts={gridDrafts.current} disabled={busy || !connection} transaction={transaction} hasPendingDrafts={hasGridDrafts} onDraftChange={(token, draft) => { if (draft) gridDrafts.current.set(token, draft); else gridDrafts.current.delete(token); setGridRevision(value => value + 1); }} onSubmit={draft => submitGridDraft(active.id, statement, draft)} onCommit={() => finishGridTransaction(true)} onRollback={() => finishGridTransaction(false)} onExport={exportResult} onExportBackground={backgroundResultExport} onCancelExport={cancelResultExport} exportProgress={exportProgress} onCopyText={text => void copyText(text)} onReadText={readText} onExportCsv={async csv => { const response = await api.exportCsv(csv); if (!response.ok) setStatusError(response.error.message); }} />}
            </> : <div className="results-empty success-state"><Check size={25} /><h3>{statement.command}{statement.truncated ? '' : ' completed'}</h3><p>{statement.truncated ? <>PostgreSQL reported {statement.rowCount.toLocaleString()} row{statement.rowCount === 1 ? '' : 's'}. Some result data was not displayed.</> : <>{statement.rowCount} row{statement.rowCount === 1 ? '' : 's'} affected.</>}</p></div> : <div className="results-empty"><div className="result-illustration"><span /><span /><span /></div><h3>No results</h3><p>Run a query to explore the results here.</p><span className="shortcut-note">⌘ Return runs the statement at the cursor. Select SQL to run a selection.</span></div>}
          {!active.error && running !== active.id && active.result?.notices.length ? <details className="query-notices"><summary>{active.result.notices.length} database notice{active.result.notices.length === 1 ? '' : 's'}</summary>{active.result.notices.map((notice, index) => <p key={index}>{notice}</p>)}</details> : null}
          </div><QueryOutput tab={active} selected={outputSelected} running={running === active.id} busy={busy}
            onRun={() => void run()} onAddSource={() => command('file.newConnection')} />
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
    {findAction && <FindActionDialog groups={menuGroups} dialog={actionDialog} onRun={runFoundAction}
      onClose={() => setFindAction(false)} onEscape={() => { setFindAction(false); editor.current?.focus(); }} />}
    {unsavedTab && <div className="modal-backdrop"><section ref={unsavedDialog} tabIndex={-1} className="confirm-dialog" role="dialog" aria-modal="true" aria-label="Unsaved SQL changes">
      <h2>Save changes to {tabAwaitingClose?.name}.sql?</h2>
      <p>Your SQL has unsaved changes.</p>
      {closeSaveError && <div className="connection-error" role="alert">{closeSaveError}</div>}
      <div className="dialog-actions">
        <button className="subtle-button" disabled={fileBusy} onClick={() => { setUnsavedTab(null); setPendingClose([]); }}>Cancel</button>
        <button className="subtle-button" disabled={fileBusy} onClick={() => closeTabs(pendingClose, unsavedTab)}>Discard</button>
        {closeSaveError && tabAwaitingClose?.path && <button className="subtle-button" disabled={fileBusy} onClick={() => void saveClosingTab(true)}>Save As…</button>}
        <button className="primary-button" disabled={fileBusy} onClick={() => void saveClosingTab()}>Save</button>
      </div>
    </section></div>}
    <QueryExecutionDialogs actions={queryActions} />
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
        if (!response.ok) throw new Error(formatDatabaseError(response.error));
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
    {sourceCredentials && <SourceCredentials key={`${sourceCredentials.sourceId}:${sourceCredentials.kind}`} name={profiles.find(profile => profile.id === sourceCredentials.sourceId)?.config.name ?? 'data source'} error={sourceCredentials.error} onClose={() => { setSourceCredentials(null); pendingExecution.current = null; pendingSourceRequest.current = null; cancelCatalogRequest(); }} onConnect={async password => {
      const source = profilesRef.current.find(profile => profile.id === sourceCredentials.sourceId);
      if (!source) return false;
      if (!await storeCredentials(source, { ...rememberedCredentials(source), password })) { setSourceCredentials(previous => previous ? { ...previous, error: 'The password could not be saved to macOS Keychain. Check the status message and retry.' } : null); return false; }
      if (sourceCredentials.kind === 'assistant') {
        const reply = await connectAssistantSource();
        if (reply.ok) setSourceCredentials(null);
        return reply.ok;
      }
      if ((sourceCredentials.kind === 'definition' || sourceCredentials.kind === 'usages') && pendingCatalogRequest.current) {
        const request = pendingCatalogRequest.current;
        const success = await retryCatalog(request);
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
    <WorkspaceNavigationDialogs navigation={navigation} sources={profiles} metadata={selectedMetadata} focusEditor={() => editor.current?.focus()} />
    {preferencesOpen && <PreferencesDialog preferences={preferences} preferencesError={preferencesError} onChange={updatePreferences} onReset={resetPreferences} completion={completionLearning} onClose={() => setPreferencesOpen(false)} />}
    {projectTransfer && <ProjectTransferDialog mode={projectTransfer.mode} project={projectTransfer.project} projects={projects.workspace?.projects ?? []} preferences={preferences} onPreferences={updatePreferences} onImport={projects.importProject} onClose={() => setProjectTransfer(null)} />}
    {completionSettingsOpen && <CompletionSettings store={completionLearning} onClose={() => setCompletionSettingsOpen(false)} />}
    {help && <div className="shortcut-popover"><div><strong>At your fingertips</strong><button className="icon-button" aria-label="Close shortcuts" onClick={() => setHelp(false)}><X size={14} /></button></div><p>Run statement or selection<kbd>⌘ Return</kbd></p><p>Run all statements<kbd>⌘ ⇧ Return</kbd></p><p>Show autocomplete<kbd>⌃ Space</kbd></p><p>New query tab<kbd>⌘ N</kbd></p><p>Find in editor<kbd>⌘ F</kbd></p><p>Indent selection<kbd>Tab</kbd></p></div>}
  </div>;
}
