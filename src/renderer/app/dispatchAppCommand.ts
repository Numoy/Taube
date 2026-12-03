import { api } from '../api';
import type { AppController } from './appController';
import { defaultConnection } from './workbenchActions';

export function dispatchAppCommand(id: string, fromMenu: boolean, app: AppController) {
  const {
    workspace,
    projectScope,
    sqlAssistant,
    dataSources,
    resultActions,
    queryExecution,
    editorTabs,
    databaseTools,
  } = app;
  const { editor, currentId: _c, tabs, active, cursor, unsavedTab } = workspace.editor;
  const { gridDrafts, profileId, running, refreshing, connection } = workspace.sessions;
  const {
    sourceMutation,
    selectedSourceId,
    setManagerInitialTab,
    setManagerId,
    setConfig,
    setConnectError,
    setSshHostKey,
    setModal,
    modal,
    sourceCredentials,
    profilesRef,
  } = workspace.sources;
  const {
    foregroundResultExports,
    gridOperation,
    visibleResults,
    serviceOutput,
    selectedResult,
    recoveryTabId,
    statement,
  } = workspace.results;
  const {
    projectTransfer,
    closingRef,
    closing,
    projectDialog,
    setProjectTransfer,
    projectSnapshot,
    setProjectDialog,
    setProjectsOpen,
    setProjectWindowMode,
  } = workspace.projects;
  const {
    gettingStartedOpen,
    diagnosticsOpen,
    findAction,
    about,
    resultMenu,
    renameDialog,
    sourceMenu: _sm,
    setHelp,
    setAbout,
    setFindAction,
    setContextMenu,
    setSourceMenu,
    setResultMenu,
    setStatusError,
    setGettingStartedOpen,
    setDiagnosticsOpen,
    setGotoPosition,
    gotoPosition,
  } = workspace.dialogs;
  const {
    aiSettingsOpen,
    completionSettingsOpen,
    assistantContext,
    setCompletionSettingsOpen,
    setAiSettingsOpen,
    ai,
  } = workspace.assistant;
  const { pgTool, ddlExport, schemaTools } = workspace.tools;
  const {
    navigationInteraction,
    workbench,
    lastContentFocus,
    revealSidebar,
    layout,
    sidebar,
    resultsVisible,
    servicesTreeVisible,
  } = workspace.layout;
  const { setPreferencesOpen, setTheme, theme, setEditorFontSize, preferencesOpen } =
    workspace.preferences;
  const { projects, updates, projectBusy, currentProject, addTab } = projectScope;
  const { usagesPopup, symbolPopup, showSqlSymbol, navigateHistory } = projectScope.navigation;
  const { executionChooser, parameterRequest, analyzeRequest, chooseExecution, run, explain } =
    projectScope.queryActions;

  navigationInteraction.current++;
  const focused = document.activeElement;
  const commandFocus =
    focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement
      ? focused
      : focused?.closest('[role="menu"], [role="menubar"], .action-menu, .find-action-popup')
        ? lastContentFocus.current?.element
        : focused;
  if (commandFocus?.closest('.claude-panel-slot')) {
    const terminal = commandFocus.closest('.xterm');
    if (terminal && ['edit.copy', 'edit.paste', 'edit.selectAll'].includes(id)) {
      terminal.dispatchEvent(
        new CustomEvent('birdsql-terminal-edit', { detail: id, bubbles: true }),
      );
    }
    if (
      /^(run|code|grid|edit)\./.test(id) ||
      [
        'navigate.gotoLine',
        'navigate.declaration',
        'navigate.findUsages',
        'navigate.selectInDatabase',
      ].includes(id)
    )
      return;
  }
  const historyAction = id === 'edit.undo' || id === 'edit.redo';
  if (
    historyAction &&
    (!(commandFocus instanceof Node) || !workbench.current?.contains(commandFocus))
  )
    return;
  if (
    historyAction &&
    (commandFocus instanceof HTMLInputElement || commandFocus instanceof HTMLTextAreaElement)
  ) {
    const textual =
      commandFocus instanceof HTMLTextAreaElement ||
      ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(commandFocus.type);
    if (
      textual &&
      commandFocus.isConnected &&
      !commandFocus.matches(':disabled') &&
      !commandFocus.readOnly &&
      !commandFocus.closest('[inert]')
    ) {
      commandFocus.focus({ preventScroll: true });
      document.execCommand(id.slice(5));
    }
    return;
  }
  if (foregroundResultExports.current.size) return;
  if (id === 'file.quit') {
    void api.requestQuit().then((response) => {
      if (!response.ok) setStatusError(response.error.message);
    });
    return;
  }
  if (id === 'run.cancel' && gridOperation.current) {
    void queryExecution.cancel();
    return;
  }
  if ((pgTool || ddlExport) && !id.startsWith('edit.')) return;
  if (
    gettingStartedOpen ||
    diagnosticsOpen ||
    aiSettingsOpen ||
    findAction ||
    usagesPopup ||
    about ||
    completionSettingsOpen ||
    preferencesOpen ||
    projectTransfer ||
    executionChooser ||
    parameterRequest ||
    analyzeRequest ||
    schemaTools
  )
    return;
  if (commandFocus?.closest('.assistant-chat')) {
    if (id === 'run.statement') {
      commandFocus.closest('form')?.requestSubmit();
      return;
    }
    if (
      id.startsWith('run.') ||
      id.startsWith('code.') ||
      [
        'edit.find',
        'edit.replace',
        'navigate.gotoLine',
        'navigate.declaration',
        'navigate.findUsages',
        'navigate.selectInDatabase',
      ].includes(id)
    )
      return;
  }
  if (
    (id === 'navigate.nextTab' || id === 'navigate.previousTab') &&
    commandFocus?.closest('.results-panel')
  ) {
    if (!active || modal || renameDialog || sourceCredentials) return;
    const indices: (number | null)[] = [null, ...visibleResults.map((item) => item.index)];
    const position = indices.indexOf(serviceOutput ? null : (selectedResult?.index ?? null));
    const next =
      indices[(position + (id === 'navigate.nextTab' ? 1 : -1) + indices.length) % indices.length];
    resultActions.selectResult(active.id, next);
    requestAnimationFrame(() =>
      document.getElementById(`result-tab-${active.id}-${next ?? 'output'}`)?.focus(),
    );
    return;
  }
  if (id === 'file.closeTab' && resultMenu) {
    if (
      !modal &&
      !usagesPopup &&
      !symbolPopup &&
      !sourceCredentials &&
      !renameDialog &&
      !unsavedTab &&
      !projectDialog
    ) {
      setResultMenu(null);
      editorTabs.resultTabAction('result.close', resultMenu.tabId, resultMenu.index);
    }
    return;
  }
  if (id === 'file.closeTab' && commandFocus?.closest('.results-panel')) {
    if (
      !modal &&
      !usagesPopup &&
      !symbolPopup &&
      !sourceCredentials &&
      !renameDialog &&
      !unsavedTab &&
      !projectDialog &&
      active &&
      !serviceOutput &&
      selectedResult
    )
      editorTabs.resultTabAction('result.close', active.id, selectedResult.index);
    return;
  }
  if (
    closingRef.current ||
    sourceMutation.current ||
    (gridOperation.current &&
      !(commandFocus?.closest('.cm-editor') && ['edit.copy', 'edit.selectAll'].includes(id))) ||
    updates.open ||
    recoveryTabId ||
    pgTool ||
    ddlExport ||
    assistantContext ||
    modal ||
    symbolPopup ||
    usagesPopup ||
    sourceCredentials ||
    renameDialog ||
    unsavedTab ||
    projectDialog ||
    gotoPosition !== null ||
    projects.lockedRef.current ||
    !projects.ready ||
    closing
  )
    return;
  setContextMenu(null);
  setSourceMenu(false);
  setResultMenu(null);
  if (
    (id.startsWith('edit.') || id === 'run.statement' || id === 'grid.submit') &&
    (fromMenu || document.activeElement?.closest('[role="menu"], [role="menubar"], .action-menu'))
  ) {
    const remembered = lastContentFocus.current;
    const target = remembered?.element.isConnected ? remembered.element : remembered?.fallback;
    if (target?.isConnected) {
      const selection =
        target instanceof HTMLInputElement ? [target.selectionStart, target.selectionEnd] : null;
      target.focus();
      if (selection && target instanceof HTMLInputElement)
        target.setSelectionRange(selection[0], selection[1]);
    }
  }
  const input = document.activeElement;
  if (
    (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) &&
    ['edit.cut', 'edit.copy', 'edit.paste', 'edit.selectAll'].includes(id) &&
    (!input.closest('.editable-results') || id === 'edit.cut')
  ) {
    if (id === 'edit.selectAll') {
      input.select();
      return;
    }
    const value = input.value,
      from = input.selectionStart,
      to = input.selectionEnd;
    if (from === null || to === null) return;
    if (id === 'edit.copy') {
      void app.copyText(value.slice(from, to));
      return;
    }
    if (input.disabled || input.readOnly) return;
    const replace = (text: string) => {
      if (
        !input.isConnected ||
        input.value !== value ||
        input.selectionStart !== from ||
        input.selectionEnd !== to
      )
        return;
      const prototype =
        input instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(
        input,
        value.slice(0, from) + text + value.slice(to),
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      input.setSelectionRange(from + text.length, from + text.length);
    };
    if (id === 'edit.cut') {
      if (from !== to)
        void app.copyText(value.slice(from, to)).then((copied) => {
          if (copied) replace('');
        });
    } else
      void app
        .readText()
        .then(replace)
        .catch(() => {});
    return;
  }
  if (
    active?.definition &&
    [
      'edit.cut',
      'edit.paste',
      'edit.undo',
      'edit.redo',
      'edit.replace',
      'code.format',
      'code.toggleComment',
      'code.complete',
      'code.completeSmart',
    ].includes(id) &&
    commandFocus?.closest('.cm-editor')
  )
    return;
  if (id.startsWith('edit.') && document.activeElement?.closest('.explorer-tree')) {
    window.dispatchEvent(
      new CustomEvent('birdsql-explorer-command', { detail: { command: id, handled: false } }),
    );
    return;
  }
  const gridFocused = !!document.activeElement?.closest('.editable-results');
  if (id === 'grid.submit' || (gridFocused && (id === 'run.statement' || id.startsWith('edit.')))) {
    const detail = {
      command: id === 'grid.submit' || id === 'run.statement' ? 'submit' : id,
      handled: false,
    };
    window.dispatchEvent(new CustomEvent('birdsql-grid-command', { detail }));
    if (id === 'grid.submit' && !detail.handled && active && statement?.edit) {
      const draft = gridDrafts.current.get(statement.edit.token);
      if (draft) void resultActions.submitGridDraft(active.id, statement, draft);
    }
    return;
  }
  if (historyAction && !commandFocus?.closest('.cm-editor')) return;
  switch (id) {
    case 'app.preferences':
      setPreferencesOpen(true);
      break;
    case 'file.importProject':
    case 'file.exportProject':
      if (!projectBusy && currentProject)
        setProjectTransfer({
          mode: id === 'file.importProject' ? 'import' : 'export',
          project: { ...currentProject, ...projectSnapshot },
        });
      break;
    case 'file.newProject':
      if (!projectBusy) setProjectDialog('new');
      break;
    case 'file.openProject':
      if (!projectBusy) setProjectsOpen(true);
      break;
    case 'file.openProjectWindow':
      if (!projectBusy) {
        setProjectWindowMode(true);
        setProjectsOpen(true);
      }
      break;
    case 'file.renameProject':
      if (!projectBusy) setProjectDialog('rename');
      break;
    case 'file.removeProject':
      if (!projectBusy && (projects.workspace?.projects.length ?? 0) > 1)
        setProjectDialog('remove');
      break;
    case 'file.newQuery':
      addTab();
      break;
    case 'file.newSession':
      addTab(undefined, selectedSourceId, active?.schemaName ?? null, true);
      break;
    case 'file.newSql':
      addTab('');
      break;
    case 'schema.newTable':
      addTab(
        'CREATE TABLE public.new_table (\n    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY\n);\n',
      );
      break;
    case 'schema.newView':
      addTab('CREATE VIEW public.new_view AS\nSELECT 1 AS value;\n');
      break;
    case 'schema.newSchema':
      addTab('CREATE SCHEMA new_schema;\n');
      break;
    case 'file.openSql':
      void editorTabs.openSqlFile();
      break;
    case 'file.saveSql':
      void editorTabs.saveSqlFile();
      break;
    case 'file.saveSqlAs':
      if (active) void editorTabs.saveSqlFile(active.id, true);
      break;
    case 'file.closeTab':
      if (active) editorTabs.closeTab(active.id);
      break;
    case 'file.closeOtherTabs':
      editorTabs.closeTabGroup('other');
      break;
    case 'file.closeAllTabs':
      editorTabs.closeTabGroup('all');
      break;
    case 'file.closeUnpinnedTabs':
      editorTabs.closeTabGroup('unpinned');
      break;
    case 'file.pinTab':
      editorTabs.pinTab();
      break;
    case 'file.closeUnmodifiedTabs':
      editorTabs.closeTabGroup('unmodified');
      break;
    case 'file.closeTabsLeft':
      editorTabs.closeTabGroup('left');
      break;
    case 'file.closeTabsRight':
      editorTabs.closeTabGroup('right');
      break;
    case 'file.reopenTab':
      editorTabs.reopenTab();
      break;
    case 'file.newConnection':
      setManagerInitialTab('general');
      setManagerId(null);
      setConfig(defaultConnection);
      setConnectError('');
      setSshHostKey(null);
      setModal(true);
      break;
    case 'edit.undo':
      editor.current?.command('undo');
      break;
    case 'edit.redo':
      editor.current?.command('redo');
      break;
    case 'edit.find':
      editor.current?.command('find');
      break;
    case 'edit.replace':
      editor.current?.command('replace');
      break;
    case 'edit.selectAll':
      editor.current?.command('selectAll');
      break;
    case 'edit.cut':
      void editor.current?.cutToClipboard(app.copyText);
      break;
    case 'edit.paste':
      void editor.current?.pasteFromClipboard(app.readText).catch(() => {});
      break;
    case 'tools.chooseSource':
      if (!active?.definition) setSourceMenu(true);
      break;
    case 'run.choose':
      chooseExecution();
      break;
    case 'edit.copy':
      void app.copyText(editor.current?.clipboardText() ?? '');
      break;
    case 'code.complete':
      editor.current?.complete();
      break;
    case 'code.completeSmart':
      editor.current?.complete(true);
      break;
    case 'code.completionSettings':
      setCompletionSettingsOpen(true);
      break;
    case 'code.format':
      editor.current?.command('format');
      break;
    case 'code.toggleComment':
      editor.current?.command('comment');
      break;
    case 'code.fold':
      editor.current?.command('fold');
      break;
    case 'code.unfold':
      editor.current?.command('unfold');
      break;
    case 'code.foldAll':
      editor.current?.command('foldAll');
      break;
    case 'code.unfoldAll':
      editor.current?.command('unfoldAll');
      break;
    case 'navigate.gotoLine':
      if (active) setGotoPosition(`${cursor.line}:${cursor.column}`);
      break;
    case 'navigate.declaration':
      showSqlSymbol('declaration', false, commandFocus);
      break;
    case 'navigate.findUsages':
      showSqlSymbol('usages', false, commandFocus);
      break;
    case 'navigate.back':
      navigateHistory('back');
      break;
    case 'navigate.forward':
      navigateHistory('forward');
      break;
    case 'navigate.selectInDatabase':
      showSqlSymbol('declaration', true, commandFocus);
      break;
    case 'code.documentation':
      showSqlSymbol('documentation', false, commandFocus);
      break;
    case 'view.maximizeEditor':
      editorTabs.maximizeEditor();
      break;
    case 'view.database':
      revealSidebar('database');
      break;
    case 'view.ai':
      layout.toggleRightPane('ai');
      break;
    case 'ai.settings':
      setAiSettingsOpen(true);
      break;
    case 'ai.toggleInline':
      ai.setInlineEnabled(!ai.inlineEnabled);
      break;
    case 'view.files':
      layout.toggleRightPane('files');
      break;
    case 'view.structure':
      layout.toggleRightPane('structure');
      break;
    case 'view.history':
      revealSidebar('history');
      break;
    case 'view.toggleExplorer':
      revealSidebar(sidebar, true);
      break;
    case 'view.toggleResults':
      editorTabs.chooseServicesVisibility(!resultsVisible);
      break;
    case 'view.autoResults':
      editorTabs.chooseServicesVisibility(null);
      break;
    case 'view.toggleServiceTree':
      layout.setServicesTreeVisible(!servicesTreeVisible);
      break;
    case 'view.toggleTheme':
      setTheme(theme === 'dark' ? 'light' : 'dark');
      break;
    case 'view.editorZoomIn':
      setEditorFontSize((size) => Math.min(22, size + 1));
      break;
    case 'view.editorZoomOut':
      setEditorFontSize((size) => Math.max(10, size - 1));
      break;
    case 'view.editorZoomReset':
      setEditorFontSize(13);
      break;
    case 'navigate.findAction':
      setFindAction(true);
      break;
    case 'navigate.focusEditor':
      editor.current?.focus();
      break;
    case 'navigate.focusExplorer':
      revealSidebar('database');
      requestAnimationFrame(() =>
        (
          document.querySelector<HTMLElement>(
            '.explorer-tree [role=treeitem][aria-selected="true"]',
          ) ?? document.querySelector<HTMLElement>('.explorer-tree [role=treeitem]')
        )?.focus(),
      );
      break;
    case 'navigate.nextTab':
      app.nextQuery(1);
      break;
    case 'navigate.previousTab':
      app.nextQuery(-1);
      break;
    case 'grid.commit':
      void resultActions.finishGridTransaction(true);
      break;
    case 'grid.rollback':
      void resultActions.finishGridTransaction(false);
      break;
    case 'run.statement':
      void run();
      break;
    case 'run.all':
      void run('all');
      break;
    case 'run.explain':
      void explain();
      break;
    case 'run.analyze':
      void explain(true);
      break;
    case 'tools.tableDesigner':
      databaseTools.openSchemaTools('design', selectedSourceId ?? profileId);
      break;
    case 'tools.serverActivity':
      databaseTools.openServerMonitor(selectedSourceId ?? profileId);
      break;
    case 'tools.compareSchemas':
      databaseTools.openSchemaTools(
        'compare',
        selectedSourceId ?? profileId ?? profilesRef.current[0]?.id ?? null,
      );
      break;
    case 'run.cancel':
      if (running) void queryExecution.cancel();
      break;
    case 'tools.dataSources':
      dataSources.manage();
      break;
    case 'tools.refreshSchema':
      if (!running && !refreshing) {
        if (selectedSourceId ?? profileId)
          void dataSources.introspectSource((selectedSourceId ?? profileId)!, true);
        else if (connection) void dataSources.refreshSchema();
      }
      break;
    case 'tools.disconnect':
      if (connection && !running && !refreshing) void dataSources.disconnect();
      break;
    case 'help.shortcuts':
      setHelp(true);
      break;
    case 'help.checkUpdates':
      void updates.check();
      break;
    case 'file.backupDatabase':
      databaseTools.openPgTool('backup', selectedSourceId ?? profileId);
      break;
    case 'file.restoreDatabase':
      databaseTools.openPgTool('restore', selectedSourceId ?? profileId);
      break;
    case 'file.exportDdl':
      databaseTools.openDdlExport(selectedSourceId ?? profileId);
      break;
    case 'query.assistant':
      void sqlAssistant.openAssistant();
      break;
    case 'query.explain':
      void sqlAssistant.openAssistant('explain');
      break;
    case 'query.fix':
      void sqlAssistant.openAssistant('fix');
      break;
    case 'query.modify':
      void sqlAssistant.openAssistant('modify');
      break;
    case 'help.about':
      setAbout(true);
      break;
    case 'help.documentation':
      setGettingStartedOpen(true);
      break;
    case 'help.diagnostics':
      setDiagnosticsOpen(true);
      break;
  }
  void _c;
  void _sm;
  void tabs;
}
