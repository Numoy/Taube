import type {
  WorkspaceState,
  ConnectionConfig,
  ImportResult,
  UpdateStatus,
} from '../../src/shared/types';
import type { AiChatResponse, AiCloudStatus, InstalledAssistantStatus } from '../../src/shared/ai';
import type { Page } from '@playwright/test';
import { expect, test as base } from './coverage';
import { installTauriMockApi, type MockFixtureState } from './fixtureMockApi';
import { installAiMockHandler } from './fixtureMockAi';
import { installProjectMockHandler } from './fixtureMockProjects';

export async function editorText(page: Page, text: string, position = text.length) {
  await page.getByRole('textbox', { name: 'SQL editor' }).click();
  await page.keyboard.press('Meta+A');
  await page.keyboard.insertText(text);
  if (position >= text.length) return;
  if (position < text.length - position) {
    await page.keyboard.press('Meta+ArrowUp');
    for (let index = 0; index < position; index++) await page.keyboard.press('ArrowRight');
    return;
  }
  for (let index = text.length; index > position; index--) await page.keyboard.press('ArrowLeft');
}
export async function chooseExplorerEntry(
  page: Page,
  name: 'Database Explorer' | 'Query History' | 'Data Sources…',
) {
  const picker = page.getByRole('button', { name: 'Choose explorer view', exact: true });
  if (!(await picker.isVisible()))
    await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await picker.click();
  await page
    .getByRole('menu', { name: 'Choose explorer view', exact: true })
    .getByRole(name === 'Data Sources…' ? 'menuitem' : 'menuitemcheckbox', { name, exact: true })
    .click();
}
export async function chooseRightPane(page: Page, name: 'AI chat' | 'Files' | 'Structure') {
  await page.getByRole('button', { name: 'Choose right pane', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Choose right pane', exact: true })
    .getByRole('menuitemcheckbox', { name, exact: true })
    .click();
}
export async function connect(
  page: Page,
  name = 'Verification workspace',
  environment?: NonNullable<ConnectionConfig['environment']>,
) {
  const chat = await page.getByRole('region', { name: 'AI chat', exact: true }).boundingBox();
  if (chat && (page.viewportSize()?.width ?? 1380) < chat.width + 650)
    await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  else if (!(await page.getByRole('button', { name: 'Connect database', exact: true }).isVisible()))
    await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await page.getByRole('button', { name: 'Connect database' }).click();
  await page.getByLabel('Connection name', { exact: true }).fill(name);
  if (environment)
    await page.getByLabel('Connection environment', { exact: true }).selectOption(environment);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  await expect(page.getByText('2 tables / 6 columns available for completion')).toBeVisible();
}
export async function newProject(page: Page, name: string) {
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New Project…', exact: true }).click();
  await page.getByLabel('Project name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Create Project', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'New Project', exact: true })).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(name);
}
export async function switchProject(page: Page, name: string) {
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('menuitem', { name: `Open project ${name}`, exact: true }).click();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(name);
  await expect(page.locator('.project-transition')).not.toBeVisible();
}

function installFixtureState() {
  if (localStorage.getItem('test-enable-getting-started') !== 'true')
    localStorage.setItem('birdsql-getting-started', '1');
  const metadata = {
    schemas: ['public'],
    searchPath: ['public'],
    routines: [],
    tables: [
      {
        schema: 'public',
        name: 'customers',
        kind: 'table',
        columns: [
          { name: 'id', dataType: 'integer', primaryKey: true, nullable: false },
          { name: 'display_name', dataType: 'text', primaryKey: false, nullable: false },
          { name: 'email', dataType: 'text', primaryKey: false, nullable: true },
        ],
      },
      {
        schema: 'public',
        name: 'orders',
        kind: 'table',
        columns: [
          { name: 'id', dataType: 'integer', primaryKey: true, nullable: false },
          { name: 'customer_id', dataType: 'integer', primaryKey: false, nullable: false },
          { name: 'total', dataType: 'numeric', primaryKey: false, nullable: false },
        ],
      },
    ],
  };
  const currentProjectId = new URLSearchParams(location.search).get('project');
  const windowLabel = currentProjectId ? `project-${currentProjectId}` : 'main';
  const defaultAssistants: InstalledAssistantStatus = {
    revision: 0,
    providers: [
      {
        id: 'codex',
        revision: 0,
        installed: true,
        approved: false,
        authenticated: true,
        authDetail: 'Signed in with ChatGPT',
        binaryPath: '/opt/homebrew/bin/codex',
      },
      {
        id: 'gemini',
        revision: 0,
        installed: true,
        approved: false,
        authenticated: null,
        authDetail: 'Uses agy Terminal sign-in',
        binaryPath: '/opt/homebrew/bin/agy',
      },
      {
        id: 'claude',
        revision: 0,
        installed: true,
        approved: false,
        authenticated: true,
        authDetail: 'Signed in',
        binaryPath: '/Users/test/.local/bin/claude',
      },
    ],
  };
  const state: MockFixtureState = {
    metadata,
    executed: [],
    openedTables: [],
    connected: [],
    introspected: [],
    introspectedObjects: [],
    testedConnections: [],
    credentialSaves: [],
    credentialLoads: [],
    credentialDeletes: [],
    dataGripCredentialImports: [],
    dataGripCredentialMode: 'missing',
    importPreview: null,
    failCredentials: false,
    holdCredentialLoads: false,
    credentialWaiters: [],
    changedHost: false,
    failWorkspaceSave: false,
    failProjectWindow: false,
    failDisconnect: false,
    disconnects: 0,
    destroyed: 0,
    holdSaves: false,
    saveWaiters: [],
    callbacks: new Map(),
    nextCallback: 1,
    menuCallback: 0,
    closeCallback: 0,
    eventCallbacks: new Map(),
    openedWindows: [],
    currentProjectId,
    windowLabel,
    updateChecks: 0,
    updateDownloads: 0,
    failUpdateCheck: false,
    failUpdateDownload: false,
    holdUpdateDownload: false,
    updateWaiters: [],
    shutdownCalls: [],
    assistant: {
      memoryGB: 32,
      busy: false,
      models: [
        {
          id: 'qwen-coder-compact',
          label: 'Qwen2.5-Coder 1.5B · Compact',
          memoryGB: 8,
          bytes: 1117320768,
          present: false,
          ready: false,
          phase: 'missing',
          downloaded: 0,
          error: null,
        },
        {
          id: 'qwen-coder-7b',
          label: 'Qwen2.5-Coder 7B · Higher quality',
          memoryGB: 16,
          bytes: 4683073536,
          present: false,
          ready: false,
          phase: 'missing',
          downloaded: 0,
          error: null,
        },
      ],
    },
    assistantRequests: [],
    assistantDownloads: 0,
    assistantCancels: 0,
    holdAssistant: false,
    lateAssistantCancel: false,
    failAssistantDownload: false,
    assistantValidationError: null,
    assistantPending: null,
    aiInlineRequests: [],
    aiChatRequests: [],
    aiInlineText: '',
    holdAiInline: false,
    aiInlineCancels: 0,
    aiInlinePending: null,
    holdAiChat: false,
    aiChatCancels: 0,
    lateAiChatCancel: false,
    aiChatPending: null,
    aiChatResponse: {
      text: 'This query selects the customer display names.',
      sql: 'SELECT display_name FROM public.customers;',
      validated: false,
      validationError: null,
      elapsedMs: 32,
      contextTables: [],
      schemaInspected: false,
      catalogTableCount: null,
    },
    installedKey: 'test-installed-assistants',
    aiCloud: {
      config: JSON.parse(
        localStorage.getItem('test-ai-cloud-config') ??
          '{"enabled":false,"baseUrl":"https://api.openai.com/v1","model":"","inlineModel":"","approvedForSqlSchema":false,"secretSource":null}',
      ),
      sessionKeyPresent: false,
      revision: 0,
    },
    savedFiles: [],
    copied: [],
    matchingSecrets(saved, config) {
      const routing = (value: ConnectionConfig) =>
        value.ssh?.enabled ? [value.ssh.host, value.ssh.port, value.ssh.user] : null;
      const dbTarget = (value: ConnectionConfig) =>
        JSON.stringify([value.host, value.port, value.database, value.user, routing(value)]);
      const sshTarget = (value: ConnectionConfig) =>
        value.ssh?.enabled
          ? JSON.stringify([routing(value), value.ssh.auth, value.ssh.privateKey])
          : null;
      return {
        password:
          saved && dbTarget(saved.config) === dbTarget(config) ? saved.secrets.password : '',
        sshPassword:
          saved && sshTarget(saved.config) === sshTarget(config) ? saved.secrets.sshPassword : '',
        sshPassphrase:
          saved && sshTarget(saved.config) === sshTarget(config) ? saved.secrets.sshPassphrase : '',
      };
    },
    emitEvent(event, payload = null) {
      for (const id of state.eventCallbacks.get(event) ?? [])
        state.callbacks.get(id)?.({ event, id, payload });
    },
    readUpdate(): UpdateStatus {
      return JSON.parse(
        localStorage.getItem('test-update-status') ??
          '{"revision":0,"phase":"idle","currentVersion":"0.1.0","availableVersion":null,"notes":null,"downloaded":0,"total":null,"error":null,"enabled":false}',
      );
    },
    setUpdate(change) {
      const status = {
        ...state.readUpdate(),
        ...change,
        revision: state.readUpdate().revision + 1,
      };
      localStorage.setItem('test-update-status', JSON.stringify(status));
      state.emitEvent('update-status', status);
      return status;
    },
    readInstalledAssistants() {
      const saved = localStorage.getItem(state.installedKey);
      return saved ? JSON.parse(saved) : structuredClone(defaultAssistants);
    },
    readOwners() {
      return JSON.parse(localStorage.getItem('test-window-owners') ?? '{}');
    },
    completeShutdown() {
      const request = localStorage.getItem('test-shutdown-id');
      if (
        state.windowLabel !== 'main' ||
        !request ||
        !Object.keys(state.readOwners()).every(
          (label) => localStorage.getItem(`test-quit-ack-${label}`) === request,
        )
      )
        return;
      localStorage.removeItem('test-shutdown-id');
      if (localStorage.getItem('test-install-update') === 'true') {
        localStorage.setItem('test-install-update', 'false');
        localStorage.setItem(
          'test-update-installs',
          String(Number(localStorage.getItem('test-update-installs') ?? 0) + 1),
        );
      }
      state.destroyed++;
      localStorage.setItem('test-quit-complete', crypto.randomUUID());
    },
    readWorkspace(): WorkspaceState {
      const existing = localStorage.getItem('test-workspace');
      if (existing) return JSON.parse(existing);
      const sql = 'SELECT current_database(), current_user;\n';
      return {
        version: 1,
        activeProjectId: 'default',
        projects: [
          {
            id: 'default',
            name: 'Default',
            profiles: JSON.parse(localStorage.getItem('test-profiles') ?? '[]'),
            tabs: [{ id: 'default-query', name: 'Query 1', sql, savedSql: sql, path: null }],
            activeTabId: 'default-query',
            history: [],
          },
        ],
      };
    },
    boundWorkspace(): WorkspaceState {
      const workspace = state.readWorkspace();
      state.currentProjectId ??= workspace.activeProjectId;
      const owners = state.readOwners();
      owners[state.windowLabel] = state.currentProjectId;
      localStorage.setItem('test-window-owners', JSON.stringify(owners));
      return { ...workspace, activeProjectId: state.currentProjectId };
    },
    saveStore(workspace: WorkspaceState) {
      localStorage.setItem('test-workspace', JSON.stringify(workspace));
      localStorage.setItem(
        'test-profiles',
        JSON.stringify(
          workspace.projects.find((project) => project.id === state.currentProjectId)?.profiles ??
            [],
        ),
      );
    },
  };
  Object.defineProperty(window, '__fieldworkMock', { value: state });
  Object.defineProperty(window, '__TAURI_EVENT_PLUGIN_INTERNALS__', {
    value: {
      unregisterListener: (event: string, id: number) =>
        state.eventCallbacks.get(event)?.delete(id),
    },
  });
  Object.defineProperty(window, '__fieldworkTest', {
    value: {
      credentialSaves: state.credentialSaves,
      credentialLoads: state.credentialLoads,
      credentialDeletes: state.credentialDeletes,
      setFailCredentials: (value: boolean) => {
        state.failCredentials = value;
      },
      holdCredentialLoads: () => {
        state.holdCredentialLoads = true;
      },
      releaseCredentialLoads: () => {
        state.holdCredentialLoads = false;
        state.credentialWaiters.splice(0).forEach((resolve) => resolve());
      },
      executed: state.executed,
      openedTables: state.openedTables,
      connected: state.connected,
      introspected: state.introspected,
      introspectedObjects: state.introspectedObjects,
      testedConnections: state.testedConnections,
      savedFiles: state.savedFiles,
      copied: state.copied,
      emitEvent: state.emitEvent,
      openedWindows: state.openedWindows,
      getDestroyed: () => state.destroyed,
      holdWorkspaceSaves: () => {
        state.holdSaves = true;
      },
      pendingSaves: () => state.saveWaiters.length,
      releaseWorkspaceSaves: () => {
        state.holdSaves = false;
        state.saveWaiters.splice(0).forEach((resolve) => resolve());
      },
      emitClose: () =>
        state.callbacks.get(state.closeCallback)?.({ event: 'tauri://close-requested', id: 1 }),
      getDisconnects: () => state.disconnects,
      setFailWorkspaceSave: (value: boolean) => {
        state.failWorkspaceSave = value;
      },
      setFailDisconnect: (value: boolean) => {
        state.failDisconnect = value;
      },
      emitMenuAction: (payload: string) =>
        state.callbacks.get(state.menuCallback)?.({ event: 'menu-action', id: 1, payload }),
      setChangedHost: () => {
        state.changedHost = true;
      },
      dataGripCredentialImports: state.dataGripCredentialImports,
      setDataGripCredentialMode: (value: MockFixtureState['dataGripCredentialMode']) => {
        state.dataGripCredentialMode = value;
      },
      setImportPreview: (value: ImportResult | null) => {
        state.importPreview = value;
      },
      setFailProjectWindow: (value: boolean) => {
        state.failProjectWindow = value;
      },
      shutdownCalls: state.shutdownCalls,
      setUpdate: state.setUpdate,
      getUpdateChecks: () => state.updateChecks,
      getUpdateDownloads: () => state.updateDownloads,
      getUpdateInstalls: () => Number(localStorage.getItem('test-update-installs') ?? 0),
      setFailUpdateCheck: (value: boolean) => {
        state.failUpdateCheck = value;
      },
      setFailUpdateDownload: (value: boolean) => {
        state.failUpdateDownload = value;
      },
      holdUpdateDownload: () => {
        state.holdUpdateDownload = true;
      },
      releaseUpdateDownload: () => {
        state.holdUpdateDownload = false;
        state.updateWaiters.splice(0).forEach((resolve) => resolve());
      },
      assistantRequests: state.assistantRequests,
      getAssistantDownloads: () => state.assistantDownloads,
      getAssistantCancels: () => state.assistantCancels,
      setAssistantReady: () => {
        state.assistant.models.forEach((model) => {
          model.ready = true;
          model.present = true;
          model.phase = 'ready';
          model.downloaded = model.bytes;
        });
        state.emitEvent('assistant-status', state.assistant);
      },
      holdAssistant: () => {
        state.holdAssistant = true;
      },
      releaseAssistant: (sql = 'SELECT display_name FROM public.customers;') => {
        state.holdAssistant = false;
        state.assistantPending?.resolve(sql);
      },
      setLateAssistantCancel: (value: boolean) => {
        state.lateAssistantCancel = value;
      },
      setFailAssistantDownload: (value: boolean) => {
        state.failAssistantDownload = value;
      },
      setAssistantValidationError: (error: MockFixtureState['assistantValidationError']) => {
        state.assistantValidationError = error;
      },
      setAssistantTableCount: (count: number) => {
        state.metadata.tables.splice(2);
        for (let index = 2; index < count; index++)
          state.metadata.tables.push({ ...state.metadata.tables[0], name: `context_${index}` });
      },
      aiInlineRequests: state.aiInlineRequests,
      aiChatRequests: state.aiChatRequests,
      setAiInlineText: (text: string) => {
        state.aiInlineText = text;
      },
      holdAiInline: () => {
        state.holdAiInline = true;
      },
      releaseAiInline: (text = state.aiInlineText) => {
        state.holdAiInline = false;
        state.aiInlinePending?.resolve(text);
      },
      getAiInlineCancels: () => state.aiInlineCancels,
      setAiChatResponse: (value: Partial<AiChatResponse>) => {
        state.aiChatResponse = { ...state.aiChatResponse, ...value };
      },
      holdAiChat: () => {
        state.holdAiChat = true;
      },
      releaseAiChat: (value?: Partial<AiChatResponse>) => {
        state.holdAiChat = false;
        if (state.aiChatPending)
          state.aiChatPending.resolve({
            ...state.aiChatResponse,
            validated:
              !!state.aiChatPending.request.connectionId && !state.aiChatResponse.validationError,
            schemaInspected: !!state.aiChatPending.request.connectionId,
            catalogTableCount: state.aiChatPending.request.connectionId
              ? state.metadata.tables.length
              : null,
            contextTables: state.aiChatResponse.contextTables.length
              ? state.aiChatResponse.contextTables
              : state.aiChatPending.request.tables,
            ...value,
          });
      },
      emitAiChatDelta: (text: string, requestId = state.aiChatPending?.id) => {
        if (requestId) state.emitEvent('assistant-chat-delta', { requestId, text });
      },
      setLateAiChatCancel: (value: boolean) => {
        state.lateAiChatCancel = value;
      },
      getAiChatCancels: () => state.aiChatCancels,
      setAiCloudStatus: (value: AiCloudStatus) => {
        state.aiCloud = structuredClone(value);
        localStorage.setItem('test-ai-cloud-config', JSON.stringify(value.config));
      },
      setInstalledAssistantStatus: (value: InstalledAssistantStatus) => {
        localStorage.setItem(state.installedKey, JSON.stringify(value));
        state.emitEvent('installed-assistants-changed', structuredClone(value));
      },
    },
  });
  window.addEventListener('storage', (event) => {
    if (event.key === 'test-quit-request') state.emitEvent('workspace-quit');
    if (event.key === 'test-quit-cancelled') state.emitEvent('workspace-quit-cancelled');
    if (event.key === 'test-quit-complete') state.destroyed++;
    if (event.key?.startsWith('test-quit-ack-')) state.completeShutdown();
    if (event.key === 'test-update-request')
      state.emitEvent('workspace-update', JSON.parse(event.newValue ?? '{}'));
    if (event.key === 'test-update-status') state.emitEvent('update-status', state.readUpdate());
    if (event.key === state.installedKey && event.newValue)
      state.emitEvent('installed-assistants-changed', JSON.parse(event.newValue));
    if (event.key === 'test-workspace') state.emitEvent('projects-changed');
  });
}

const test = base.extend({
  page: async ({ page }, use) => {
    await page.context().addInitScript(installFixtureState);
    await page.context().addInitScript(installAiMockHandler);
    await page.context().addInitScript(installProjectMockHandler);
    await page.context().addInitScript(installTauriMockApi);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
    await use(page);
  },
});

export { expect, test };
