import type { WorkspaceState, ProjectWorkspace, ConnectionConfig, CredentialSecrets, ImportResult, UpdateStatus, AssistantStatus } from '../../src/shared/types';
import type { AiChatRequest, AiChatResponse, AiCloudConfig, AiCloudStatus, AiInlineRequest, AiProvider, InstalledAssistantStatus } from '../../src/shared/ai';
import type { Page } from '@playwright/test';
import { expect, test as base } from './coverage';

export async function editorText(page: Page, text: string, position = text.length) {
  await page.getByRole('textbox', { name: 'SQL editor' }).click();
  await page.keyboard.press('Meta+A');
  await page.keyboard.insertText(text);
  for (let index = text.length; index > position; index--) await page.keyboard.press('ArrowLeft');
}
export async function chooseExplorerEntry(page: Page, name: 'Database Explorer' | 'Query History' | 'Data Sources…') {
  const picker = page.getByRole('button', { name: 'Choose explorer view', exact: true });
  if (!await picker.isVisible()) await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await picker.click();
  await page.getByRole('menu', { name: 'Choose explorer view', exact: true })
    .getByRole(name === 'Data Sources…' ? 'menuitem' : 'menuitemcheckbox', { name, exact: true }).click();
}
export async function chooseRightPane(page: Page, name: 'AI chat' | 'Files' | 'Structure') {
  await page.getByRole('button', { name: 'Choose right pane', exact: true }).click();
  await page.getByRole('menu', { name: 'Choose right pane', exact: true }).getByRole('menuitemcheckbox', { name, exact: true }).click();
}
export async function connect(page: Page, name = 'Verification workspace', environment?: NonNullable<ConnectionConfig['environment']>) {
  const chat = await page.getByRole('region', { name: 'AI chat', exact: true }).boundingBox();
  if (chat && (page.viewportSize()?.width ?? 1380) < chat.width + 650) await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  else if (!await page.getByRole('button', { name: 'Connect database', exact: true }).isVisible()) await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await page.getByRole('button', { name: 'Connect database' }).click();
  await page.getByLabel('Connection name', { exact: true }).fill(name);
  if (environment) await page.getByLabel('Connection environment', { exact: true }).selectOption(environment);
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

const test = base.extend({ page: async ({ page }, use) => {
  await page.context().addInitScript(() => {
    if (localStorage.getItem('test-enable-getting-started') !== 'true') localStorage.setItem('birdsql-getting-started', '1');
    const metadata = {
      schemas: ['public'], searchPath: ['public'], routines: [],
      tables: [
        { schema: 'public', name: 'customers', kind: 'table', columns: [{ name: 'id', dataType: 'integer', primaryKey: true, nullable: false }, { name: 'display_name', dataType: 'text', primaryKey: false, nullable: false }, { name: 'email', dataType: 'text', primaryKey: false, nullable: true }] },
        { schema: 'public', name: 'orders', kind: 'table', columns: [{ name: 'id', dataType: 'integer', primaryKey: true, nullable: false }, { name: 'customer_id', dataType: 'integer', primaryKey: false, nullable: false }, { name: 'total', dataType: 'numeric', primaryKey: false, nullable: false }] },
      ],
    };
    const executed: string[] = [];
    const openedTables: { schema: string; table: string }[] = [];
    const connected: Record<string, unknown>[] = [];
    const introspected: Record<string, unknown>[] = [];
    const introspectedObjects: Record<string, unknown>[] = [];
    const testedConnections: Record<string, unknown>[] = [];
    const credentialSaves: { profileId: string; config: ConnectionConfig; secrets: CredentialSecrets }[] = [];
    const credentialLoads: string[] = [];
    const credentialDeletes: string[] = [];
    const dataGripCredentialImports: string[][] = [];
    let dataGripCredentialMode: 'missing' | 'database' | 'all' | 'denied' | 'unresolved' = 'missing';
    let importPreview: ImportResult | null = null;
    let failCredentials = false;
    let holdCredentialLoads = false;
    const credentialWaiters: (() => void)[] = [];
    let changedHost = false;
    let failWorkspaceSave = false;
    let failProjectWindow = false;
    let failDisconnect = false;
    let disconnects = 0;
    let destroyed = 0;
    let holdSaves = false;
    const saveWaiters: (() => void)[] = [];
    const callbacks = new Map<number, (event: unknown) => void>();
    let nextCallback = 1;
    let menuCallback = 0;
    let closeCallback = 0;
    const eventCallbacks = new Map<string, Set<number>>();
    const openedWindows: string[] = [];
    let currentProjectId = new URLSearchParams(location.search).get('project');
    function matchingSecrets(saved: { config: ConnectionConfig; secrets: CredentialSecrets } | undefined, config: ConnectionConfig): CredentialSecrets {
      const routing = (value: ConnectionConfig) => value.ssh?.enabled ? [value.ssh.host, value.ssh.port, value.ssh.user] : null;
      const dbTarget = (value: ConnectionConfig) => JSON.stringify([value.host, value.port, value.database, value.user, routing(value)]);
      const sshTarget = (value: ConnectionConfig) => value.ssh?.enabled ? JSON.stringify([routing(value), value.ssh.auth, value.ssh.privateKey]) : null;
      return { password: saved && dbTarget(saved.config) === dbTarget(config) ? saved.secrets.password : '', sshPassword: saved && sshTarget(saved.config) === sshTarget(config) ? saved.secrets.sshPassword : '', sshPassphrase: saved && sshTarget(saved.config) === sshTarget(config) ? saved.secrets.sshPassphrase : '' };
    }
    const windowLabel = currentProjectId ? `project-${currentProjectId}` : 'main';
    function emitEvent(event: string, payload: unknown = null) { for (const id of eventCallbacks.get(event) ?? []) callbacks.get(id)?.({ event, id, payload }); }
    function readUpdate(): UpdateStatus { return JSON.parse(localStorage.getItem('test-update-status') ?? '{"revision":0,"phase":"idle","currentVersion":"0.1.0","availableVersion":null,"notes":null,"downloaded":0,"total":null,"error":null,"enabled":false}'); }
    function setUpdate(change: Partial<UpdateStatus>) { const status = { ...readUpdate(), ...change, revision: readUpdate().revision + 1 }; localStorage.setItem('test-update-status', JSON.stringify(status)); emitEvent('update-status', status); return status; }
    let updateChecks = 0;
    let updateDownloads = 0;
    let failUpdateCheck = false;
    let failUpdateDownload = false;
    let holdUpdateDownload = false;
    const updateWaiters: (() => void)[] = [];
    const shutdownCalls: { command: string; args?: Record<string, unknown> }[] = [];
    const assistant: AssistantStatus = { memoryGB: 32, busy: false, models: [
      { id: 'qwen-coder-compact', label: 'Qwen2.5-Coder 1.5B · Compact', memoryGB: 8, bytes: 1117320768, present: false, ready: false, phase: 'missing', downloaded: 0, error: null },
      { id: 'qwen-coder-7b', label: 'Qwen2.5-Coder 7B · Higher quality', memoryGB: 16, bytes: 4683073536, present: false, ready: false, phase: 'missing', downloaded: 0, error: null },
    ] };
    const assistantRequests: Record<string, unknown>[] = [];
    let assistantDownloads = 0;
    let assistantCancels = 0;
    let holdAssistant = false;
    let lateAssistantCancel = false;
    let failAssistantDownload = false;
    let assistantValidationError: { message: string; code: string } | null = null;
    let assistantPending: { id: string; resolve(sql: string): void; reject(message: string): void } | null = null;
    const aiInlineRequests: { requestId: string; provider: AiProvider; request: AiInlineRequest }[] = [];
    const aiChatRequests: { requestId: string; provider: AiProvider; request: AiChatRequest }[] = [];
    let aiInlineText = '';
    let holdAiInline = false;
    let aiInlineCancels = 0;
    let aiInlinePending: { id: string; resolve(text: string): void; reject(message: string): void } | null = null;
    let holdAiChat = false;
    let aiChatCancels = 0;
    let lateAiChatCancel = false;
    let aiChatPending: { id: string; request: AiChatRequest; resolve(value: AiChatResponse): void; reject(message: string): void } | null = null;
    let aiChatResponse: AiChatResponse = { text: 'This query selects the customer display names.', sql: 'SELECT display_name FROM public.customers;', validated: false, validationError: null, elapsedMs: 32, contextTables: [], schemaInspected: false, catalogTableCount: null };
    const installedKey = 'test-installed-assistants';
    const defaultAssistants: InstalledAssistantStatus = {
      revision: 0,
      providers: [
        { id: 'codex', revision: 0, installed: true, approved: false },
        { id: 'gemini', revision: 0, installed: true, approved: false },
        { id: 'claude', revision: 0, installed: true, approved: false },
      ],
    };
    function readInstalledAssistants(): InstalledAssistantStatus {
      const saved = localStorage.getItem(installedKey);
      return saved ? JSON.parse(saved) : structuredClone(defaultAssistants);
    }
    let aiCloud: AiCloudStatus = { config: JSON.parse(localStorage.getItem('test-ai-cloud-config') ?? '{"enabled":false,"baseUrl":"https://api.openai.com/v1","model":"","inlineModel":"","approvedForSqlSchema":false,"secretSource":null}'), sessionKeyPresent: false, revision: 0 };
    Object.defineProperty(window, '__TAURI_EVENT_PLUGIN_INTERNALS__', { value: { unregisterListener: (event: string, id: number) => eventCallbacks.get(event)?.delete(id) } });
    const savedFiles: Record<string, unknown>[] = [];
    const copied: string[] = [];
    Object.defineProperty(window, '__fieldworkTest', { value: { credentialSaves, credentialLoads, credentialDeletes, setFailCredentials: (value: boolean) => { failCredentials = value; }, holdCredentialLoads: () => { holdCredentialLoads = true; }, releaseCredentialLoads: () => { holdCredentialLoads = false; credentialWaiters.splice(0).forEach(resolve => resolve()); }, executed, openedTables, connected, introspected, introspectedObjects, testedConnections, savedFiles, copied, emitEvent, openedWindows, getDestroyed: () => destroyed, holdWorkspaceSaves: () => { holdSaves = true; }, pendingSaves: () => saveWaiters.length, releaseWorkspaceSaves: () => { holdSaves = false; saveWaiters.splice(0).forEach(resolve => resolve()); }, emitClose: () => callbacks.get(closeCallback)?.({ event: 'tauri://close-requested', id: 1 }), getDisconnects: () => disconnects, setFailWorkspaceSave: (value: boolean) => { failWorkspaceSave = value; }, setFailDisconnect: (value: boolean) => { failDisconnect = value; }, emitMenuAction: (payload: string) => callbacks.get(menuCallback)?.({ event: 'menu-action', id: 1, payload }), setChangedHost: () => { changedHost = true; } } });
    Object.assign((window as unknown as { __fieldworkTest: object }).__fieldworkTest, { dataGripCredentialImports, setDataGripCredentialMode: (value: typeof dataGripCredentialMode) => { dataGripCredentialMode = value; }, setImportPreview: (value: ImportResult | null) => { importPreview = value; } });
    Object.assign((window as unknown as { __fieldworkTest: object }).__fieldworkTest, { setFailProjectWindow: (value: boolean) => { failProjectWindow = value; } });
    Object.assign((window as unknown as { __fieldworkTest: object }).__fieldworkTest, { shutdownCalls, setUpdate, getUpdateChecks: () => updateChecks, getUpdateDownloads: () => updateDownloads, getUpdateInstalls: () => Number(localStorage.getItem('test-update-installs') ?? 0), setFailUpdateCheck: (value: boolean) => { failUpdateCheck = value; }, setFailUpdateDownload: (value: boolean) => { failUpdateDownload = value; }, holdUpdateDownload: () => { holdUpdateDownload = true; }, releaseUpdateDownload: () => { holdUpdateDownload = false; updateWaiters.splice(0).forEach(resolve => resolve()); } });
    Object.assign((window as unknown as { __fieldworkTest: object }).__fieldworkTest, { assistantRequests, getAssistantDownloads: () => assistantDownloads, getAssistantCancels: () => assistantCancels, setAssistantReady: () => { assistant.models.forEach(model => { model.ready = true; model.present = true; model.phase = 'ready'; model.downloaded = model.bytes; }); emitEvent('assistant-status', assistant); }, holdAssistant: () => { holdAssistant = true; }, releaseAssistant: (sql = 'SELECT display_name FROM public.customers;') => { holdAssistant = false; assistantPending?.resolve(sql); }, setLateAssistantCancel: (value: boolean) => { lateAssistantCancel = value; }, setFailAssistantDownload: (value: boolean) => { failAssistantDownload = value; } });
    Object.assign((window as unknown as { __fieldworkTest: object }).__fieldworkTest, {
      setAssistantValidationError: (error: typeof assistantValidationError) => { assistantValidationError = error; },
      setAssistantTableCount: (count: number) => { metadata.tables.splice(2); for (let index = 2; index < count; index++) metadata.tables.push({ ...metadata.tables[0], name: `context_${index}` }); },
    });
    Object.assign((window as unknown as { __fieldworkTest: object }).__fieldworkTest, {
      aiInlineRequests, aiChatRequests,
      setAiInlineText: (text: string) => { aiInlineText = text; },
      holdAiInline: () => { holdAiInline = true; },
      releaseAiInline: (text = aiInlineText) => { holdAiInline = false; aiInlinePending?.resolve(text); },
      getAiInlineCancels: () => aiInlineCancels,
      setAiChatResponse: (value: Partial<AiChatResponse>) => { aiChatResponse = { ...aiChatResponse, ...value }; },
      holdAiChat: () => { holdAiChat = true; },
      releaseAiChat: (value?: Partial<AiChatResponse>) => { holdAiChat = false; if (aiChatPending) aiChatPending.resolve({ ...aiChatResponse, validated: !!aiChatPending.request.connectionId && !aiChatResponse.validationError, schemaInspected: !!aiChatPending.request.connectionId, catalogTableCount: aiChatPending.request.connectionId ? metadata.tables.length : null, contextTables: aiChatResponse.contextTables.length ? aiChatResponse.contextTables : aiChatPending.request.tables, ...value }); },
      emitAiChatDelta: (text: string, requestId = aiChatPending?.id) => { if (requestId) emitEvent('assistant-chat-delta', { requestId, text }); },
      setLateAiChatCancel: (value: boolean) => { lateAiChatCancel = value; },
      getAiChatCancels: () => aiChatCancels,
      setAiCloudStatus: (value: AiCloudStatus) => { aiCloud = structuredClone(value); localStorage.setItem('test-ai-cloud-config', JSON.stringify(value.config)); },
    });
    function readOwners(): Record<string, string> { return JSON.parse(localStorage.getItem('test-window-owners') ?? '{}'); }
    function completeShutdown() {
      const request = localStorage.getItem('test-shutdown-id');
      if (windowLabel !== 'main' || !request || !Object.keys(readOwners()).every(label => localStorage.getItem(`test-quit-ack-${label}`) === request)) return;
      localStorage.removeItem('test-shutdown-id');
      if (localStorage.getItem('test-install-update') === 'true') { localStorage.setItem('test-install-update', 'false'); localStorage.setItem('test-update-installs', String(Number(localStorage.getItem('test-update-installs') ?? 0) + 1)); }
      destroyed++; localStorage.setItem('test-quit-complete', crypto.randomUUID());
    }
    function readWorkspace(): WorkspaceState {
      const existing = localStorage.getItem('test-workspace');
      if (existing) return JSON.parse(existing);
      const sql = 'SELECT current_database(), current_user;\n';
      return { version: 1, activeProjectId: 'default', projects: [{ id: 'default', name: 'Default', profiles: JSON.parse(localStorage.getItem('test-profiles') ?? '[]'), tabs: [{ id: 'default-query', name: 'Query 1', sql, savedSql: sql, path: null }], activeTabId: 'default-query', history: [] }] };
    }
    function boundWorkspace(): WorkspaceState {
      const workspace = readWorkspace(); currentProjectId ??= workspace.activeProjectId;
      const owners = readOwners(); owners[windowLabel] = currentProjectId; localStorage.setItem('test-window-owners', JSON.stringify(owners));
      return { ...workspace, activeProjectId: currentProjectId };
    }
    function saveStore(workspace: WorkspaceState) {
      localStorage.setItem('test-workspace', JSON.stringify(workspace));
      localStorage.setItem('test-profiles', JSON.stringify(workspace.projects.find(project => project.id === currentProjectId)?.profiles ?? []));
    }
    window.addEventListener('storage', event => {
      if (event.key === 'test-quit-request') emitEvent('workspace-quit');
      if (event.key === 'test-quit-cancelled') emitEvent('workspace-quit-cancelled');
      if (event.key === 'test-quit-complete') destroyed++;
      if (event.key?.startsWith('test-quit-ack-')) completeShutdown();
      if (event.key === 'test-update-request') emitEvent('workspace-update', JSON.parse(event.newValue ?? '{}'));
      if (event.key === 'test-update-status') emitEvent('update-status', readUpdate());
      if (event.key === installedKey && event.newValue) emitEvent('installed-assistants-changed', JSON.parse(event.newValue));
      if (event.key === 'test-workspace') emitEvent('projects-changed');
    });
    let rejectRunning: ((error: unknown) => void) | null = null;
    const internal = {
      metadata: { currentWindow: { label: windowLabel }, currentWebview: { label: windowLabel } },
      transformCallback: (callback: (event: unknown) => void) => { const id = nextCallback++; callbacks.set(id, callback); return id; },
      unregisterCallback: (id: number) => callbacks.delete(id),
      invoke: async (command: string, args?: Record<string, unknown>) => {
        if (command === 'assistant_status') return structuredClone(assistant);
        if (command === 'cancel_assistant') {
          if (aiInlinePending?.id === args?.requestId) { aiInlineCancels++; aiInlinePending?.reject('Operation canceled.'); return undefined; }
          if (aiChatPending?.id === args?.requestId) { aiChatCancels++; if (!lateAiChatCancel) aiChatPending?.reject('Operation canceled.'); return undefined; }
          assistantCancels++; if (assistantPending && assistantPending.id === args?.requestId && !lateAssistantCancel) assistantPending.reject('Operation canceled.'); return undefined;
        }
        if (command === 'installed_assistant_status') return readInstalledAssistants();
        if (command === 'configure_installed_assistant') return navigator.locks.request(installedKey, () => {
          const installedAssistants = readInstalledAssistants();
          if (args?.expectedRevision !== installedAssistants.revision) throw 'Assistant settings changed in another window.';
          const grant = installedAssistants.providers.find(item => item.id === args?.provider);
          if (!grant || typeof args?.approved !== 'boolean') throw 'Invalid provider or grant.';
          if (grant.approved === args.approved) return installedAssistants;
          grant.approved = args.approved;
          grant.revision = ++installedAssistants.revision;
          localStorage.setItem(installedKey, JSON.stringify(installedAssistants));
          emitEvent('installed-assistants-changed', structuredClone(installedAssistants));
          return installedAssistants;
        });
        if (command === 'ai_cloud_status') return structuredClone(aiCloud);
        if (command === 'configure_ai_cloud') {
          const config = args?.config as AiCloudConfig;
          if (config.enabled && !config.approvedForSqlSchema) throw { code: 'AI_CLOUD_CONSENT', message: 'Approve sending SQL and schema before enabling cloud AI.' };
          if (args?.expectedRevision !== aiCloud.revision) throw { message: 'Cloud settings changed in another window. Reload the saved settings before saving your changes.' };
          const sameSessionTarget = config.baseUrl === aiCloud.config.baseUrl && !aiCloud.config.secretSource;
          const sessionKeyPresent = !config.secretSource && (typeof args.sessionApiKey === 'string' ? args.sessionApiKey.length > 0 : sameSessionTarget && aiCloud.sessionKeyPresent);
          aiCloud = { config: structuredClone(config), sessionKeyPresent, revision: aiCloud.revision + 1 };
          localStorage.setItem('test-ai-cloud-config', JSON.stringify(config));
          return structuredClone(aiCloud);
        }
        if (command === 'ai_inline') {
          aiInlineRequests.push(structuredClone(args as { requestId: string; provider: AiProvider; request: AiInlineRequest }));
          try {
            const text = holdAiInline ? await new Promise<string>((resolve, reject) => { aiInlinePending = { id: String(args?.requestId), resolve, reject }; }) : aiInlineText;
            return { text, elapsedMs: 10, skipped: !text };
          } finally { aiInlinePending = null; }
        }
        if (command === 'ai_chat') {
          aiChatRequests.push(structuredClone(args as { requestId: string; provider: AiProvider; request: AiChatRequest }));
          try {
            return holdAiChat ? await new Promise<AiChatResponse>((resolve, reject) => { aiChatPending = { id: String(args?.requestId), request: args?.request as AiChatRequest, resolve, reject }; }) : structuredClone({ ...aiChatResponse, validated: !!(args?.request as AiChatRequest).connectionId && !aiChatResponse.validationError, contextTables: aiChatResponse.contextTables.length ? aiChatResponse.contextTables : (args?.request as AiChatRequest).tables, schemaInspected: !!(args?.request as AiChatRequest).connectionId, catalogTableCount: (args?.request as AiChatRequest).connectionId ? metadata.tables.length : null });
          } finally { aiChatPending = null; }
        }
        if (command === 'remove_assistant_model') { const model = assistant.models.find(model => model.id === args?.modelId)!; model.ready = false; model.present = false; model.phase = 'missing'; model.downloaded = 0; emitEvent('assistant-status', assistant); return undefined; }
        if (command === 'download_assistant_model' || command === 'generate_query') {
          const model = assistant.models.find(model => model.id === args?.modelId)!;
          assistant.busy = true;
          if (command === 'download_assistant_model') { assistantDownloads++; model.phase = 'downloading'; model.downloaded = model.bytes / 2; emitEvent('assistant-status', assistant); }
          else { if (!model.ready) throw 'Download the model first.'; assistantRequests.push(structuredClone(args ?? {})); }
          try {
            const sql = holdAssistant ? await new Promise<string>((resolve, reject) => { assistantPending = { id: String(args?.requestId), resolve, reject }; }) : 'SELECT display_name FROM public.customers;';
            if (command === 'generate_query') {
              if (assistantValidationError) throw assistantValidationError;
              return { sql, modelId: model.id, elapsedMs: 24, validated: !!(args?.request as { connectionId?: string | null }).connectionId, contextTables: (args?.request as { automatic: boolean; tables: unknown[]; connectionId: string | null }).automatic ? ((args?.request as { connectionId: string | null }).connectionId ? metadata.tables.slice(0, 2) : []) : (args?.request as { tables: unknown[] }).tables };
            }
            if (failAssistantDownload) throw 'The downloaded model failed checksum verification.';
            model.ready = true; model.present = true; model.phase = 'ready'; model.downloaded = model.bytes;
            return undefined;
          } catch (error) { if (command === 'download_assistant_model') { model.phase = 'error'; model.ready = false; } throw error; }
          finally { assistantPending = null; assistant.busy = false; emitEvent('assistant-status', assistant); }
        }
        if (command === 'quit_ready') shutdownCalls.push({ command, args });
        if (command === 'password_manager_status') return { onepasswordAvailable: true, onepasswordVersion: '2.33.0', message: '1Password CLI is installed. Authorize its desktop prompt when connecting.', onepasswordAgentSocket: '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock', onepasswordAgentAvailable: true };
        if (command === 'browse_onepassword') {
          const request = args?.request as { account: string; vaultId: string | null; itemId: string | null };
          if (request.account === 'denied') throw { code: 'CREDENTIAL_PROVIDER', message: '1Password authorization was canceled. No saved-password fallback was used.' };
          return request.itemId ? { kind: 'fields', choices: [{ id: 'password', label: 'Database password', reference: 'op://ownedvault/owneditem/password' }] } : request.vaultId ? { kind: 'items', choices: [{ id: 'owneditem', label: 'Owned database', reference: null }] } : { kind: 'vaults', choices: [{ id: 'ownedvault', label: 'Owned vault', reference: null }] };
        }
        if (command === 'update_status') return readUpdate();
        if (command === 'check_updates') {
          updateChecks++;
          if (!readUpdate().enabled) return readUpdate();
          if (['ready', 'preparing', 'installing'].includes(readUpdate().phase)) return readUpdate();
          if (failUpdateCheck) { setUpdate({ phase: 'error', error: 'Could not check for updates. Try again later.' }); throw 'Could not check for updates. Try again later.'; }
          return setUpdate({ phase: readUpdate().availableVersion ? 'available' : 'current', error: null });
        }
        if (command === 'download_update') {
          updateDownloads++;
          setUpdate({ phase: 'downloading', downloaded: 0, total: 10485760, error: null });
          if (holdUpdateDownload) await new Promise<void>(resolve => updateWaiters.push(resolve));
          if (failUpdateDownload) { setUpdate({ phase: 'error', error: 'The update signature could not be verified.' }); throw 'The update signature could not be verified.'; }
          return setUpdate({ phase: 'ready', downloaded: 10485760 });
        }
        if (command === 'install_update') {
          if (readUpdate().phase !== 'ready') throw 'Download the update first.';
          setUpdate({ phase: 'preparing', error: null });
          localStorage.setItem('test-install-update', 'true');
          localStorage.setItem('test-quit-acks', '{}');
          const request = { requestId: readUpdate().revision };
          localStorage.setItem('test-shutdown-id', String(request.requestId));
          localStorage.setItem('test-update-request', JSON.stringify(request)); emitEvent('workspace-update', request);
          return undefined;
        }
        if (command === 'plugin:event|listen') { const event = String(args?.event); const ids = eventCallbacks.get(event) ?? new Set<number>(); ids.add(Number(args?.handler)); eventCallbacks.set(event, ids); if (args?.event === 'menu-action') menuCallback = Number(args?.handler); if (args?.event === 'tauri://close-requested') closeCallback = Number(args?.handler); return Number(args?.handler); }
        if (command === 'plugin:event|unlisten') return undefined;
        if (command === 'plugin:window|destroy') { destroyed++; const owners = readOwners(); delete owners[windowLabel]; localStorage.setItem('test-window-owners', JSON.stringify(owners)); return undefined; }
        if (command === 'open_sql_file') return { path: '/fixture/loaded.sql', name: 'loaded.sql', sql: 'SELECT 7;\n' };
        if (command === 'save_sql_file') { savedFiles.push(args ?? {}); return { path: args?.path ?? '/fixture/saved.sql', name: args?.path ? 'loaded.sql' : 'saved.sql' }; }
        if (command === 'manage_grid_results') { if ((args?.retain as unknown[] | undefined)?.length) throw { message: 'This result session has expired.', code: 'GRID_STALE' }; return undefined; }
        if (command === 'refresh_grid_result') throw { message: 'This result session has expired.', code: 'GRID_STALE' };
        if (command === 'describe_grid_result' || command === 'restore_grid_result') throw { message: 'This result requires running its original query again after restart.', code: 'GRID_UNSAFE' };
        if (command === 'copy_text') { copied.push(String(args?.text)); return undefined; }
        if (command === 'read_text') return copied.at(-1) ?? '';
        if (['load_completion_learning', 'record_completion_selection', 'configure_completion_learning'].includes(command)) {
          const state = JSON.parse(localStorage.getItem('test-completion-learning') ?? '{"version":1,"revision":0,"enabled":true,"contexts":[],"seen":[]}');
          if (command === 'record_completion_selection' && state.enabled && !state.seen.includes(args?.selectionId)) {
            const position = state.contexts.findIndex((value: { scope: string; context: string }) => value.scope === args?.scope && value.context === args?.context);
            const bucket = position >= 0 ? state.contexts.splice(position, 1)[0] : { scope: args?.scope, context: args?.context, sequence: 0, recent: [], values: [] };
            bucket.sequence++; bucket.recent = [...bucket.recent, args?.candidate].slice(-7);
            bucket.values = [...bucket.values.filter((value: { candidate: string; lastUsed: number }) => value.candidate !== args?.candidate && bucket.sequence - value.lastUsed < 10000), { candidate: args?.candidate, lastUsed: bucket.sequence }].slice(-64);
            state.contexts = [...state.contexts, bucket].slice(-256); state.seen = [...state.seen, args?.selectionId].slice(-64); state.revision++;
          }
          if (command === 'configure_completion_learning') {
            if (args?.enabled !== null) state.enabled = args?.enabled;
            if (args?.reset) { state.contexts = []; state.seen = []; }
            state.revision++;
          }
          if (command !== 'load_completion_learning') { localStorage.setItem('test-completion-learning', JSON.stringify(state)); emitEvent('completion-learning-changed', state); }
          return state;
        }
        if (['project_sql_files', 'add_project_sql_folder', 'remove_project_sql_folder'].includes(command)) return { projectId: currentProjectId, roots: [], files: [], aliases: {}, warnings: [], truncated: false };
        if (command === 'read_project_sql_file') throw { message: 'SQL file is not in a configured project folder.' };
        if (command === 'load_workspace') return boundWorkspace();
        if (command === 'save_workspace') {
          if (failWorkspaceSave) throw 'Disk is full';
          if (holdSaves) await new Promise<void>(resolve => saveWaiters.push(resolve));
          const incoming = args?.workspace as WorkspaceState;
          const workspace = readWorkspace();
          const project = incoming.projects.find(project => project.id === incoming.activeProjectId);
          if (!project) throw 'No active project was supplied.';
          if (project.id !== currentProjectId) throw 'This project belongs to a different window.';
          const current = workspace.projects.find(project => project.id === currentProjectId)!;
          const clean = JSON.parse(JSON.stringify(project)) as ProjectWorkspace;
          clean.name = current.name;
          for (const profile of clean.profiles) {
            profile.config.password = '';
            if (profile.config.ssh) { profile.config.ssh.password = ''; profile.config.ssh.passphrase = ''; }
          }
          workspace.projects = workspace.projects.map(project => project.id === clean.id ? clean : project);
          saveStore(workspace);
          return boundWorkspace();
        }
        if (command === 'create_project') {
          if (failDisconnect && !args?.separateWindow) throw 'Disconnect failed';
          const workspace = readWorkspace();
          const project = args?.project as ProjectWorkspace;
          workspace.projects.push(project);
          if (!args?.separateWindow) { disconnects++; currentProjectId = project.id; workspace.activeProjectId = project.id; }
          saveStore(workspace);
          if (args?.separateWindow && !failProjectWindow) { openedWindows.push(project.id); const owners = readOwners(); owners[`project-${project.id}`] = project.id; localStorage.setItem('test-window-owners', JSON.stringify(owners)); }
          return { workspace: boundWorkspace(), windowWarning: args?.separateWindow && failProjectWindow ? 'The project window could not be opened: window service unavailable.' : null };
        }
        if (command === 'open_project_window') {
          if (failProjectWindow) throw 'The project window could not be opened: window service unavailable.';
          openedWindows.push(String(args?.id));
          const owners = readOwners();
          if (!Object.values(owners).includes(String(args?.id))) { owners[`project-${args?.id}`] = String(args?.id); localStorage.setItem('test-window-owners', JSON.stringify(owners)); }
          return boundWorkspace();
        }
        if (command === 'switch_project') {
          const id = String(args?.id);
          if (Object.entries(readOwners()).some(([label, project]) => label !== windowLabel && project === id)) { openedWindows.push(id); return null; }
          if (failDisconnect) throw 'Disconnect failed';
          disconnects++;
          const workspace = readWorkspace(); currentProjectId = id; workspace.activeProjectId = id; saveStore(workspace); return boundWorkspace();
        }
        if (command === 'rename_project') {
          const workspace = readWorkspace(); workspace.projects.find(project => project.id === currentProjectId)!.name = String(args?.name); saveStore(workspace); return boundWorkspace();
        }
        if (command === 'remove_project') {
          const workspace = readWorkspace(); workspace.projects = workspace.projects.filter(project => project.id !== currentProjectId);
          const next = workspace.projects.find(project => !Object.values(readOwners()).includes(project.id));
          workspace.activeProjectId = next?.id ?? workspace.projects[0].id; saveStore(workspace);
          if (!next) return null;
          currentProjectId = next.id; return boundWorkspace();
        }
        if (command === 'request_quit') {
          localStorage.setItem('test-shutdown-id', crypto.randomUUID()); localStorage.setItem('test-quit-request', crypto.randomUUID()); emitEvent('workspace-quit'); return undefined;
        }
        if (command === 'quit_ready') {
          const request = localStorage.getItem('test-shutdown-id');
          if (!request || (args?.requestId !== undefined && String(args.requestId) !== request)) return undefined;
          if (!args?.saved) { localStorage.removeItem('test-shutdown-id'); if (localStorage.getItem('test-install-update') === 'true') { localStorage.setItem('test-install-update', 'false'); setUpdate({ phase: 'ready', error: 'Installation canceled. Finish open operations and transactions before trying again.' }); } localStorage.setItem('test-quit-cancelled', crypto.randomUUID()); emitEvent('workspace-quit-cancelled'); return undefined; }
          localStorage.setItem(`test-quit-ack-${windowLabel}`, request);
          completeShutdown();
          return undefined;
        }
        if (['load_credentials', 'save_credentials', 'delete_credentials'].includes(command)) {
          if (failCredentials) throw { message: 'macOS Keychain is locked or access was denied. Unlock your login keychain and retry.', code: 'KEYCHAIN_ACCESS_FAILED' };
          const id = String(args?.profileId);
          const key = `${currentProjectId}:${id}`;
          const store = JSON.parse(sessionStorage.getItem('test-keychain') ?? '{}') as Record<string, { config: ConnectionConfig; secrets: CredentialSecrets }>;
          if (command === 'delete_credentials') { credentialDeletes.push(id); delete store[key]; sessionStorage.setItem('test-keychain', JSON.stringify(store)); return undefined; }
          const config = args?.config as ConnectionConfig;
          if (command === 'save_credentials') { const secrets = { ...args?.secrets as CredentialSecrets }; const previous = matchingSecrets(store[key], config); if (config.credentialSources?.databasePassword) secrets.password = previous.password; if (config.credentialSources?.sshPassword) secrets.sshPassword = previous.sshPassword; if (config.credentialSources?.sshPassphrase) secrets.sshPassphrase = previous.sshPassphrase; store[key] = { config, secrets }; credentialSaves.push({ profileId: id, config, secrets }); sessionStorage.setItem('test-keychain', JSON.stringify(store)); return undefined; }
          credentialLoads.push(id);
          if (holdCredentialLoads) await new Promise<void>(resolve => credentialWaiters.push(resolve));
          const secrets = matchingSecrets(store[key], config);
          if (config.credentialSources?.databasePassword) secrets.password = '';
          if (config.credentialSources?.sshPassword) secrets.sshPassword = '';
          if (config.credentialSources?.sshPassphrase) secrets.sshPassphrase = '';
          return secrets;
        }
        if (command === 'import_datagrip_credentials') {
          const ids = args?.profileIds as string[];
          dataGripCredentialImports.push(ids);
          if (dataGripCredentialMode === 'denied') throw { message: 'macOS Keychain access was denied. Allow access and retry.', code: 'DATAGRIP_KEYCHAIN_ACCESS_DENIED' };
          const profiles = readWorkspace().projects.find(project => project.id === currentProjectId)!.profiles;
          const store = JSON.parse(sessionStorage.getItem('test-keychain') ?? '{}') as Record<string, { config: ConnectionConfig; secrets: CredentialSecrets }>;
          const statuses = ids.map(id => {
            const source = profiles.find(profile => profile.id === id)!;
            const key = `${currentProjectId}:${id}`;
            const secrets = matchingSecrets(store[key], source.config);
            const databasePassword = dataGripCredentialMode === 'database' || dataGripCredentialMode === 'all';
            const sshPassword = dataGripCredentialMode === 'all' && source.config.ssh?.enabled && source.config.ssh.auth === 'password';
            const sshPassphrase = dataGripCredentialMode === 'all' && source.config.ssh?.enabled && source.config.ssh.auth === 'key';
            if (databasePassword) secrets.password = 'owned migrated database password';
            if (sshPassword) secrets.sshPassword = 'owned migrated SSH password';
            if (sshPassphrase) secrets.sshPassphrase = 'owned migrated SSH passphrase';
            if (databasePassword || sshPassword || sshPassphrase) store[key] = { config: source.config, secrets };
            return { profileId: id, name: source.config.name, databasePassword, sshPassword: !!sshPassword, sshPassphrase: !!sshPassphrase, warnings: dataGripCredentialMode === 'unresolved' ? ['The original DataGrip source could not be matched by ID and connection settings. No credentials were copied; existing BirdSQL passwords were retained.'] : dataGripCredentialMode === 'missing' ? ['No matching saved DataGrip passwords were found. Existing BirdSQL passwords were retained.'] : dataGripCredentialMode === 'database' && source.config.ssh?.enabled ? ['No matching saved SSH credential was found.'] : [] };
          });
          sessionStorage.setItem('test-keychain', JSON.stringify(store));
          return statuses;
        }
        if (command === 'load_profiles') return JSON.parse(localStorage.getItem('test-profiles') ?? '[]');
        if (command === 'save_profiles') {
          const profiles = (args?.profiles as { config: { password: string; ssh?: { password: string; passphrase: string } | null } }[]).map(profile => ({ ...profile, config: { ...profile.config, password: '', ssh: profile.config.ssh ? { ...profile.config.ssh, password: '', passphrase: '' } : null } }));
          localStorage.setItem('test-profiles', JSON.stringify(profiles));
          return profiles;
        }
        if (command === 'choose_ssh_key') return '/fixture/id_ed25519';
        if (command === 'discover_datagrip') return [{ path: '/fixture/.idea/dataSources.xml', label: 'DataGrip project', count: 1 }];
        if ((command === 'import_datagrip_xml' || command === 'import_datagrip_file') && importPreview) return importPreview;
        if (command === 'import_datagrip_xml' || command === 'import_datagrip_file') return { sources: [{ id: 'datagrip:fixture', config: { name: 'Imported PostgreSQL', host: 'localhost', port: 5432, database: 'postgres', user: 'postgres', password: '', tls: 'prefer', searchPath: 'public', ssh: String(args?.xml).includes('ssh-properties') && !String(args?.xml).includes('<enabled>false</enabled>') ? { enabled: true, host: 'bastion.example.test', port: 22, user: 'tunnel_user', auth: 'key', privateKey: '/fixture/imported_key', password: '', passphrase: '', knownHostsPath: null, hostKeyFingerprint: null } : null }, sourcePath: '/fixture/.idea/dataSources.xml', sourceId: 'fixture', sshImportState: String(args?.xml).includes('<enabled>false</enabled>') ? 'disabled' : String(args?.xml).includes('ssh-properties') ? 'configured' : 'missing', warnings: [], requiresPassword: true }], warnings: [] };
        if (command === 'connect_database' || command === 'test_database_connection') {
          const config = args?.config as Record<string, unknown>;
          if (command === 'test_database_connection') testedConnections.push(config);
          else connected.push(config);
          const ssh = config.ssh as { enabled: boolean; hostKeyFingerprint: string | null } | null;
          if (ssh?.enabled && changedHost) throw { message: 'SSH server key changed. Connection blocked.', code: 'SSH_HOST_KEY_CHANGED' };
          if (ssh?.enabled && !ssh.hostKeyFingerprint) throw { message: 'The SSH server key is not yet trusted.', code: 'SSH_HOST_KEY_UNKNOWN', detail: 'SHA256:Zml4dHVyZWhvc3RrZXk' };
          if (config.user === 'bad') throw { message: 'password authentication failed for user "bad"', code: '28P01' };
          return { sessionId: String(connected.length), name: config.name || 'postgres', database: 'postgres', user: config.user, serverVersion: '17.0', host: config.host, port: config.port };
        }
        if (command === 'introspect_source') { introspected.push(args?.config as Record<string, unknown>); return metadata; }
        if (command === 'introspect_table') { introspectedObjects.push(args ?? {}); return metadata.tables.find(table => table.schema === args?.schema && table.name === args?.table) ?? null; }
        if (command === 'get_schema') return metadata;
        if (command === 'execute_query' || command === 'open_table') {
          const sql = command === 'open_table' ? `SELECT * FROM "${String(args?.schema)}"."${String(args?.table)}";` : String(args?.sql);
          if (command === 'open_table') openedTables.push({ schema: String(args?.schema), table: String(args?.table) });
          executed.push(sql);
          if (sql.includes('pg_sleep')) return new Promise((_resolve, reject) => { rejectRunning = reject; });
          if (sql.includes('invalid')) throw { message: 'syntax error at or near "invalid"', code: '42601', position: 8 };
          return { statements: [{ command: 'Statement', columns: [{ name: 'id', dataTypeId: 0 }, { name: 'display_name', dataTypeId: 0 }, { name: 'email', dataTypeId: 0 }], rows: [['1', 'Ada Lovelace', 'ada@example.test'], ['2', 'Grace Hopper', null]], rowCount: 2, truncated: false }], durationMs: 12.6, notices: [] };
        }
        if (command === 'cancel_query') { rejectRunning?.({ message: 'canceling statement due to user request', code: '57014' }); return true; }
        if (command === 'database_session_statuses') return [];
        if (command === 'disconnect_database') { if (failDisconnect) throw 'Disconnect failed'; disconnects++; return undefined; }
        if (command === 'export_csv') return true;
        return undefined;
      },
    };
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: internal });
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await use(page);
} });

export { expect, test };
