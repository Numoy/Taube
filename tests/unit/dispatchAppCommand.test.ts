import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppController } from '../../src/renderer/app/appController';

const requestQuitMock = vi.fn();

vi.mock('../../src/renderer/api', () => ({
  api: {
    requestQuit: () => requestQuitMock(),
  },
}));

import { dispatchAppCommand } from '../../src/renderer/app/dispatchAppCommand';

class FakeNode {
  connected = true;
  children: FakeNode[] = [];
  selectors = new Map<string, FakeNode | null>();
  closestMap = new Map<string, FakeNode | null>();
  focused = false;

  get isConnected() {
    return this.connected;
  }

  contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((child) => child.contains(other));
  }

  matches(selector: string) {
    void selector;
    return false;
  }

  closest(selector: string) {
    return this.closestMap.get(selector) ?? null;
  }

  focus() {
    this.focused = true;
  }

  querySelector(selector: string) {
    return this.selectors.get(selector) ?? null;
  }
}

class FakeInput extends FakeNode {
  type = 'text';
  private _value = '';
  disabled = false;
  readOnly = false;
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;
  selectedAll = false;
  dispatched: string[] = [];
  rangeCalls: [number | null, number | null][] = [];

  get value() {
    return this._value;
  }

  set value(next: string) {
    this._value = next;
  }

  override matches(selector: string) {
    return selector === ':disabled' ? this.disabled : false;
  }

  select() {
    this.selectedAll = true;
  }

  setSelectionRange(start: number | null, end: number | null) {
    this.selectionStart = start;
    this.selectionEnd = end;
    this.rangeCalls.push([start, end]);
  }

  dispatchEvent(event: Event) {
    this.dispatched.push(event.type);
    return true;
  }
}

class FakeTextArea extends FakeInput {}

class FakeEvent {
  type: string;
  bubbles: boolean;
  constructor(type: string, init?: { bubbles?: boolean }) {
    this.type = type;
    this.bubbles = !!init?.bubbles;
  }
}

class FakeCustomEvent<T = unknown> extends FakeEvent {
  detail: T;
  constructor(type: string, init: { detail: T }) {
    super(type);
    this.detail = init.detail;
  }
}

function createHarness() {
  const editorApi = {
    command: vi.fn(),
    cutToClipboard: vi.fn(async () => {}),
    pasteFromClipboard: vi.fn(async () => {}),
    clipboardText: vi.fn(() => 'selected sql'),
    complete: vi.fn(),
    focus: vi.fn(),
  };
  const workbenchNode = new FakeNode();
  const focusNode = new FakeNode();
  focusNode.closestMap.set('.cm-editor', focusNode);
  workbenchNode.children.push(focusNode);
  const domElements = new Map<string, FakeNode>();
  const windowEvents: CustomEvent[] = [];
  let activeElement: FakeNode | null = focusNode;
  const execCommand = vi.fn(() => true);

  vi.stubGlobal('Node', FakeNode);
  vi.stubGlobal('HTMLInputElement', FakeInput);
  vi.stubGlobal('HTMLTextAreaElement', FakeTextArea);
  vi.stubGlobal('Event', FakeEvent);
  vi.stubGlobal('CustomEvent', FakeCustomEvent);
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    cb();
    return 1;
  });
  vi.stubGlobal('document', {
    get activeElement() {
      return activeElement;
    },
    execCommand,
    getElementById: (id: string) => domElements.get(id) ?? null,
    querySelector: (selector: string) => domElements.get(selector) ?? null,
  });
  vi.stubGlobal('window', {
    dispatchEvent: (event: CustomEvent) => {
      windowEvents.push(event);
      return true;
    },
  });

  const controller = {
    workspace: {
      editor: {
        editor: { current: editorApi },
        currentId: { current: 'tab-1' },
        tabs: [{ id: 'tab-1', definition: null, schemaName: 'public' }],
        active: { id: 'tab-1', definition: null, schemaName: 'public' },
        cursor: { line: 4, column: 9 },
        unsavedTab: null,
      },
      sessions: {
        databaseSession: { preparing: null },
        gridDrafts: { current: new Map<string, unknown>() },
        profileId: 'prof-1' as string | null,
        running: null as string | null,
        refreshing: false,
        connection: { database: 'app' },
      },
      sources: {
        sourceMutation: { current: false },
        selectedSourceId: 'src-1' as string | null,
        setManagerInitialTab: vi.fn(),
        setManagerId: vi.fn(),
        setConfig: vi.fn(),
        setConnectError: vi.fn(),
        setSshHostKey: vi.fn(),
        setModal: vi.fn(),
        modal: false,
        sourceCredentials: null,
        profilesRef: { current: [{ id: 'fallback-src' }] },
      },
      results: {
        foregroundResultExports: { current: new Set<string>() },
        gridOperation: { current: false },
        visibleResults: [{ index: 0 }, { index: 1 }],
        serviceOutput: false,
        selectedResult: { index: 0 },
        recoveryTabId: null,
        statement: { edit: { token: 'tok-1' } },
      },
      projects: {
        projectTransfer: null,
        closingRef: { current: false },
        closing: false,
        projectDialog: null,
        setProjectTransfer: vi.fn(),
        projectSnapshot: { tabs: [] },
        setProjectDialog: vi.fn(),
        setProjectsOpen: vi.fn(),
        setProjectWindowMode: vi.fn(),
      },
      dialogs: {
        gettingStartedOpen: false,
        diagnosticsOpen: false,
        findAction: false,
        about: false,
        resultMenu: null as { tabId: string; index: number } | null,
        renameDialog: null,
        sourceMenu: false,
        setHelp: vi.fn(),
        setAbout: vi.fn(),
        setFindAction: vi.fn(),
        setContextMenu: vi.fn(),
        setSourceMenu: vi.fn(),
        setResultMenu: vi.fn(),
        setStatusError: vi.fn(),
        setGettingStartedOpen: vi.fn(),
        setDiagnosticsOpen: vi.fn(),
        setGotoPosition: vi.fn(),
        gotoPosition: null as string | null,
      },
      assistant: {
        aiSettingsOpen: false,
        completionSettingsOpen: false,
        assistantContext: null,
        setCompletionSettingsOpen: vi.fn(),
        setAiSettingsOpen: vi.fn(),
        ai: { inlineEnabled: false, setInlineEnabled: vi.fn() },
      },
      tools: {
        pgTool: null as unknown,
        ddlExport: null as unknown,
        schemaTools: null as unknown,
      },
      layout: {
        navigationInteraction: { current: 0 },
        workbench: { current: workbenchNode },
        lastContentFocus: { current: null as { element: FakeNode; fallback?: FakeNode } | null },
        revealSidebar: vi.fn(),
        layout: {
          toggleRightPane: vi.fn(),
          setServicesTreeVisible: vi.fn(),
        },
        sidebar: 'database',
        resultsVisible: false,
        servicesTreeVisible: true,
      },
      preferences: {
        setPreferencesOpen: vi.fn(),
        setTheme: vi.fn(),
        theme: 'dark',
        setEditorFontSize: vi.fn((next: number | ((n: number) => number)) =>
          typeof next === 'function' ? next(13) : next,
        ),
        preferencesOpen: false,
      },
    },
    projectScope: {
      projects: {
        lockedRef: { current: false },
        ready: true,
        workspace: { projects: [{ id: 'p1' }, { id: 'p2' }] },
      },
      updates: { open: false, check: vi.fn(async () => {}) },
      projectBusy: false,
      currentProject: { id: 'p1', name: 'Main' },
      addTab: vi.fn(),
      navigation: {
        usagesPopup: null,
        symbolPopup: null,
        showSqlSymbol: vi.fn(),
        navigateHistory: vi.fn(),
      },
      queryActions: {
        executionChooser: null,
        parameterRequest: null,
        analyzeRequest: null,
        chooseExecution: vi.fn(),
        run: vi.fn(async () => {}),
        explain: vi.fn(async () => {}),
      },
    },
    sqlAssistant: { openAssistant: vi.fn(async () => {}) },
    dataSources: {
      manage: vi.fn(),
      introspectSource: vi.fn(async () => {}),
      refreshSchema: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
    },
    resultActions: {
      selectResult: vi.fn(),
      submitGridDraft: vi.fn(async () => {}),
      finishGridTransaction: vi.fn(async () => {}),
    },
    queryExecution: { cancel: vi.fn(async () => {}), cancelGrid: vi.fn(async () => {}) },
    editorTabs: {
      openSqlFile: vi.fn(async () => {}),
      saveSqlFile: vi.fn(async () => {}),
      closeTab: vi.fn(),
      closeTabGroup: vi.fn(),
      pinTab: vi.fn(),
      reopenTab: vi.fn(),
      maximizeEditor: vi.fn(),
      chooseServicesVisibility: vi.fn(),
      resultTabAction: vi.fn(),
    },
    databaseTools: {
      openSchemaTools: vi.fn(),
      openServerMonitor: vi.fn(),
      openPgTool: vi.fn(),
      openDdlExport: vi.fn(),
    },
    busy: false,
    paneNavigationDisabled: false,
    copyText: vi.fn(async () => true),
    readText: vi.fn(async () => 'INSERTED'),
    nextQuery: vi.fn(),
    command: vi.fn(),
  };

  return {
    controller: controller as unknown as AppController,
    raw: controller,
    editorApi,
    focusNode,
    workbenchNode,
    domElements,
    windowEvents,
    execCommand,
    setActiveElement: (node: FakeNode | null) => {
      activeElement = node;
    },
  };
}

describe('dispatchAppCommand', () => {
  beforeEach(() => {
    requestQuitMock.mockReset();
    requestQuitMock.mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('handles quit, grid cancel, foreground export lock, and pgTool guard', async () => {
    const h = createHarness();
    requestQuitMock.mockResolvedValueOnce({ ok: false, error: { message: 'Still saving' } });
    dispatchAppCommand('file.quit', true, h.controller);
    await Promise.resolve();
    expect(h.raw.workspace.dialogs.setStatusError).toHaveBeenCalledWith('Still saving');

    h.raw.workspace.results.gridOperation.current = true;
    dispatchAppCommand('run.cancel', false, h.controller);
    expect(h.raw.queryExecution.cancelGrid).toHaveBeenCalledTimes(1);
    expect(h.raw.queryExecution.cancel).not.toHaveBeenCalled();

    h.raw.workspace.results.gridOperation.current = false;
    h.raw.workspace.results.foregroundResultExports.current.add('exp-1');
    dispatchAppCommand('help.about', false, h.controller);
    expect(h.raw.workspace.dialogs.setAbout).not.toHaveBeenCalled();

    h.raw.workspace.results.foregroundResultExports.current.clear();
    h.raw.workspace.tools.pgTool = { kind: 'backup' };
    dispatchAppCommand('file.newQuery', false, h.controller);
    expect(h.raw.projectScope.addTab).not.toHaveBeenCalled();
    dispatchAppCommand('edit.selectAll', false, h.controller);
    expect(h.editorApi.command).not.toHaveBeenCalled();
    const pgInput = new FakeInput();
    h.workbenchNode.children.push(pgInput);
    h.setActiveElement(pgInput);
    dispatchAppCommand('edit.undo', false, h.controller);
    expect(h.execCommand).toHaveBeenCalledWith('undo');
  });

  it('routes history commands to connected text inputs and ignores outside workbench', () => {
    const h = createHarness();
    const external = new FakeNode();
    h.setActiveElement(external);
    dispatchAppCommand('edit.undo', false, h.controller);
    expect(h.execCommand).not.toHaveBeenCalled();
    expect(h.editorApi.command).not.toHaveBeenCalled();

    const input = new FakeInput();
    h.workbenchNode.children.push(input);
    h.setActiveElement(input);
    dispatchAppCommand('edit.redo', false, h.controller);
    expect(h.execCommand).toHaveBeenCalledWith('redo');

    input.readOnly = true;
    dispatchAppCommand('edit.undo', false, h.controller);
    expect(h.execCommand).toHaveBeenCalledTimes(1);
  });

  it('handles assistant-chat, results-panel, and definition-tab restrictions', () => {
    const h = createHarness();
    const chatInput = new FakeInput();
    const requestSubmit = vi.fn();
    chatInput.closestMap.set('.assistant-chat', chatInput);
    chatInput.closestMap.set('form', { requestSubmit } as unknown as FakeNode);
    h.setActiveElement(chatInput);
    dispatchAppCommand('run.statement', false, h.controller);
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    dispatchAppCommand('code.format', false, h.controller);
    expect(h.editorApi.command).not.toHaveBeenCalled();

    const resultsNode = new FakeNode();
    resultsNode.closestMap.set('.results-panel', resultsNode);
    const targetTab = new FakeNode();
    h.domElements.set('result-tab-tab-1-1', targetTab);
    h.setActiveElement(resultsNode);
    dispatchAppCommand('navigate.nextTab', false, h.controller);
    expect(h.raw.resultActions.selectResult).toHaveBeenCalledWith('tab-1', 1);
    expect(targetTab.focused).toBe(true);
    dispatchAppCommand('file.closeTab', false, h.controller);
    expect(h.raw.editorTabs.resultTabAction).toHaveBeenCalledWith('result.close', 'tab-1', 0);

    h.raw.workspace.dialogs.resultMenu = { tabId: 'tab-1', index: 1 };
    dispatchAppCommand('file.closeTab', false, h.controller);
    expect(h.raw.editorTabs.resultTabAction).toHaveBeenCalledWith('result.close', 'tab-1', 1);

    h.raw.workspace.dialogs.resultMenu = null;
    h.setActiveElement(h.focusNode);
    h.raw.workspace.editor.active = {
      id: 'tab-1',
      definition: { schema: 'public', name: 'users', kind: 'table' },
      schemaName: 'public',
    } as never;
    dispatchAppCommand('code.format', false, h.controller);
    expect(h.editorApi.command).not.toHaveBeenCalled();
  });

  it('handles native input edit commands, explorer events, and grid fallback submit', async () => {
    const h = createHarness();
    const input = new FakeInput();
    input.value = 'hello world';
    input.selectionStart = 0;
    input.selectionEnd = 5;
    h.setActiveElement(input);
    dispatchAppCommand('edit.selectAll', false, h.controller);
    expect(input.selectedAll).toBe(true);

    dispatchAppCommand('edit.copy', false, h.controller);
    expect(h.controller.copyText).toHaveBeenCalledWith('hello');

    dispatchAppCommand('edit.cut', false, h.controller);
    await Promise.resolve();
    await Promise.resolve();
    expect(input.value).toBe(' world');
    expect(input.dispatched).toContain('input');

    input.selectionStart = 0;
    input.selectionEnd = 0;
    dispatchAppCommand('edit.paste', false, h.controller);
    await Promise.resolve();
    await Promise.resolve();
    expect(input.value).toBe('INSERTED world');

    const treeNode = new FakeNode();
    treeNode.closestMap.set('.explorer-tree', treeNode);
    h.setActiveElement(treeNode);
    dispatchAppCommand('edit.copy', false, h.controller);
    expect(h.windowEvents.some((ev) => ev.type === 'taube-explorer-command')).toBe(true);

    h.setActiveElement(h.focusNode);
    const draft = { dirty: true };
    h.raw.workspace.sessions.gridDrafts.current.set('tok-1', draft);
    dispatchAppCommand('grid.submit', false, h.controller);
    expect(h.windowEvents.some((ev) => ev.type === 'taube-grid-command')).toBe(true);
    expect(h.raw.resultActions.submitGridDraft).toHaveBeenCalledWith(
      'tab-1',
      h.raw.workspace.results.statement,
      draft,
    );
  });

  it('dispatches project, editor, navigation, view, tools, query, and help commands', () => {
    const h = createHarness();
    const explorerItem = new FakeNode();
    h.domElements.set('.explorer-tree [role=treeitem][aria-selected="true"]', explorerItem);

    const commands = [
      'app.preferences',
      'file.importProject',
      'file.exportProject',
      'file.newProject',
      'file.openProject',
      'file.openProjectWindow',
      'file.renameProject',
      'file.removeProject',
      'file.newQuery',
      'file.newSession',
      'file.newSql',
      'schema.newTable',
      'schema.newView',
      'schema.newSchema',
      'file.openSql',
      'file.saveSql',
      'file.saveSqlAs',
      'file.closeTab',
      'file.closeOtherTabs',
      'file.closeAllTabs',
      'file.closeUnpinnedTabs',
      'file.pinTab',
      'file.closeUnmodifiedTabs',
      'file.closeTabsLeft',
      'file.closeTabsRight',
      'file.reopenTab',
      'file.newConnection',
      'edit.find',
      'edit.replace',
      'edit.selectAll',
      'edit.cut',
      'edit.paste',
      'edit.copy',
      'tools.chooseSource',
      'run.choose',
      'code.complete',
      'code.completeSmart',
      'code.completionSettings',
      'code.format',
      'code.toggleComment',
      'code.fold',
      'code.unfold',
      'code.foldAll',
      'code.unfoldAll',
      'navigate.gotoLine',
      'navigate.declaration',
      'navigate.findUsages',
      'navigate.back',
      'navigate.forward',
      'navigate.selectInDatabase',
      'code.documentation',
      'view.maximizeEditor',
      'view.database',
      'view.ai',
      'ai.settings',
      'ai.toggleInline',
      'view.files',
      'view.structure',
      'view.history',
      'view.toggleExplorer',
      'view.toggleResults',
      'view.autoResults',
      'view.toggleServiceTree',
      'view.toggleTheme',
      'view.editorZoomIn',
      'view.editorZoomOut',
      'view.editorZoomReset',
      'navigate.findAction',
      'navigate.focusEditor',
      'navigate.focusExplorer',
      'navigate.nextTab',
      'navigate.previousTab',
      'grid.commit',
      'grid.rollback',
      'run.statement',
      'run.all',
      'run.explain',
      'run.analyze',
      'tools.tableDesigner',
      'tools.serverActivity',
      'tools.compareSchemas',
      'tools.dataSources',
      'tools.refreshSchema',
      'tools.disconnect',
      'help.shortcuts',
      'help.checkUpdates',
      'file.backupDatabase',
      'file.restoreDatabase',
      'file.exportDdl',
      'query.assistant',
      'query.explain',
      'query.fix',
      'query.modify',
      'help.about',
      'help.documentation',
      'help.diagnostics',
    ];
    for (const id of commands) dispatchAppCommand(id, false, h.controller);

    h.raw.workspace.sessions.running = 'tab-1';
    dispatchAppCommand('run.cancel', false, h.controller);
    h.raw.workspace.sessions.running = null;
    h.raw.workspace.sources.selectedSourceId = null;
    h.raw.workspace.sessions.profileId = null;
    dispatchAppCommand('tools.refreshSchema', false, h.controller);

    expect(h.raw.workspace.preferences.setPreferencesOpen).toHaveBeenCalledWith(true);
    expect(h.raw.workspace.projects.setProjectTransfer).toHaveBeenCalledTimes(2);
    expect(h.raw.workspace.projects.setProjectWindowMode).toHaveBeenCalledWith(true);
    expect(h.raw.projectScope.addTab).toHaveBeenCalledTimes(6);
    expect(h.raw.editorTabs.closeTabGroup).toHaveBeenCalledTimes(6);
    expect(h.raw.workspace.assistant.ai.setInlineEnabled).toHaveBeenCalledWith(true);
    expect(h.raw.workspace.preferences.setTheme).toHaveBeenCalledWith('light');
    expect(explorerItem.focused).toBe(true);
    expect(h.raw.sqlAssistant.openAssistant).toHaveBeenCalledTimes(4);
    expect(h.raw.queryExecution.cancel).toHaveBeenCalledTimes(1);
    expect(h.raw.dataSources.refreshSchema).toHaveBeenCalledTimes(1);
    expect(h.raw.dataSources.disconnect).toHaveBeenCalledTimes(1);
    expect(h.raw.workspace.dialogs.setAbout).toHaveBeenCalledWith(true);
    expect(h.raw.workspace.dialogs.setGettingStartedOpen).toHaveBeenCalledWith(true);
    expect(h.raw.workspace.dialogs.setDiagnosticsOpen).toHaveBeenCalledWith(true);
  });
});
