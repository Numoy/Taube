import type {
  WorkspaceState,
  ProjectWorkspace,
  ConnectionConfig,
  CredentialSecrets,
  ImportResult,
  UpdateStatus,
  AssistantStatus,
} from '../../src/shared/types';
import type {
  AiChatRequest,
  AiChatResponse,
  AiCloudConfig,
  AiCloudStatus,
  AiInlineRequest,
  AiProvider,
  InstalledAssistantStatus,
} from '../../src/shared/ai';

export interface MockFixtureState {
  metadata: {
    schemas: string[];
    searchPath: string[];
    routines: unknown[];
    tables: {
      schema: string;
      name: string;
      kind: string;
      columns: { name: string; dataType: string; primaryKey: boolean; nullable: boolean }[];
    }[];
  };
  executed: string[];
  openedTables: { schema: string; table: string }[];
  connected: Record<string, unknown>[];
  introspected: Record<string, unknown>[];
  introspectedObjects: Record<string, unknown>[];
  testedConnections: Record<string, unknown>[];
  credentialSaves: { profileId: string; config: ConnectionConfig; secrets: CredentialSecrets }[];
  credentialLoads: string[];
  credentialDeletes: string[];
  dataGripCredentialImports: string[][];
  dataGripCredentialMode: 'missing' | 'database' | 'all' | 'denied' | 'unresolved';
  importPreview: ImportResult | null;
  failCredentials: boolean;
  holdCredentialLoads: boolean;
  credentialWaiters: (() => void)[];
  changedHost: boolean;
  failWorkspaceSave: boolean;
  failProjectWindow: boolean;
  failDisconnect: boolean;
  disconnects: number;
  destroyed: number;
  holdSaves: boolean;
  saveWaiters: (() => void)[];
  callbacks: Map<number, (event: unknown) => void>;
  nextCallback: number;
  menuCallback: number;
  closeCallback: number;
  eventCallbacks: Map<string, Set<number>>;
  openedWindows: string[];
  currentProjectId: string | null;
  windowLabel: string;
  updateChecks: number;
  updateDownloads: number;
  failUpdateCheck: boolean;
  failUpdateDownload: boolean;
  holdUpdateDownload: boolean;
  updateWaiters: (() => void)[];
  shutdownCalls: { command: string; args?: Record<string, unknown> }[];
  assistant: AssistantStatus;
  assistantRequests: Record<string, unknown>[];
  assistantDownloads: number;
  assistantCancels: number;
  holdAssistant: boolean;
  lateAssistantCancel: boolean;
  failAssistantDownload: boolean;
  assistantValidationError: { message: string; code: string } | null;
  assistantPending: {
    id: string;
    resolve(sql: string): void;
    reject(message: string): void;
  } | null;
  aiInlineRequests: { requestId: string; provider: AiProvider; request: AiInlineRequest }[];
  aiChatRequests: { requestId: string; provider: AiProvider; request: AiChatRequest }[];
  aiInlineText: string;
  holdAiInline: boolean;
  aiInlineCancels: number;
  aiInlinePending: {
    id: string;
    resolve(text: string): void;
    reject(message: string): void;
  } | null;
  holdAiChat: boolean;
  aiChatCancels: number;
  lateAiChatCancel: boolean;
  aiChatPending: {
    id: string;
    request: AiChatRequest;
    resolve(value: AiChatResponse): void;
    reject(message: string): void;
  } | null;
  aiChatResponse: AiChatResponse;
  installedKey: string;
  aiCloud: AiCloudStatus;
  savedFiles: Record<string, unknown>[];
  copied: string[];
  matchingSecrets(
    saved: { config: ConnectionConfig; secrets: CredentialSecrets } | undefined,
    config: ConnectionConfig,
  ): CredentialSecrets;
  emitEvent(event: string, payload?: unknown): void;
  readUpdate(): UpdateStatus;
  setUpdate(change: Partial<UpdateStatus>): UpdateStatus;
  readInstalledAssistants(): InstalledAssistantStatus;
  readOwners(): Record<string, string>;
  completeShutdown(): void;
  readWorkspace(): WorkspaceState;
  boundWorkspace(): WorkspaceState;
  saveStore(workspace: WorkspaceState): void;
}

export function installTauriMockApi() {
  const state = (window as unknown as { __fieldworkMock: MockFixtureState }).__fieldworkMock;
  let rejectRunning: ((error: unknown) => void) | null = null;
  const internal = {
    metadata: {
      currentWindow: { label: state.windowLabel },
      currentWebview: { label: state.windowLabel },
    },
    transformCallback: (callback: (event: unknown) => void) => {
      const id = state.nextCallback++;
      state.callbacks.set(id, callback);
      return id;
    },
    unregisterCallback: (id: number) => state.callbacks.delete(id),
    invoke: async (command: string, args?: Record<string, unknown>) => {
      if (command === 'assistant_status') return structuredClone(state.assistant);
      if (command === 'cancel_assistant') {
        if (state.aiInlinePending?.id === args?.requestId) {
          state.aiInlineCancels++;
          state.aiInlinePending?.reject('Operation canceled.');
          return undefined;
        }
        if (state.aiChatPending?.id === args?.requestId) {
          state.aiChatCancels++;
          if (!state.lateAiChatCancel) state.aiChatPending?.reject('Operation canceled.');
          return undefined;
        }
        state.assistantCancels++;
        if (
          state.assistantPending &&
          state.assistantPending.id === args?.requestId &&
          !state.lateAssistantCancel
        )
          state.assistantPending.reject('Operation canceled.');
        return undefined;
      }
      if (command === 'installed_assistant_status') return state.readInstalledAssistants();
      if (command === 'configure_installed_assistant')
        return navigator.locks.request(state.installedKey, () => {
          const installedAssistants = state.readInstalledAssistants();
          if (args?.expectedRevision !== installedAssistants.revision)
            throw 'Assistant settings changed in another window.';
          const grant = installedAssistants.providers.find((item) => item.id === args?.provider);
          if (!grant || typeof args?.approved !== 'boolean') throw 'Invalid provider or grant.';
          if (grant.approved === args.approved) return installedAssistants;
          grant.approved = args.approved;
          grant.revision = ++installedAssistants.revision;
          localStorage.setItem(state.installedKey, JSON.stringify(installedAssistants));
          state.emitEvent('installed-assistants-changed', structuredClone(installedAssistants));
          return installedAssistants;
        });
      if (command === 'ai_cloud_status') return structuredClone(state.aiCloud);
      if (command === 'configure_ai_cloud') {
        const config = args?.config as AiCloudConfig;
        if (config.enabled && !config.approvedForSqlSchema)
          throw {
            code: 'AI_CLOUD_CONSENT',
            message: 'Approve sending SQL and schema before enabling cloud AI.',
          };
        if (args?.expectedRevision !== state.aiCloud.revision)
          throw {
            message:
              'Cloud settings changed in another window. Reload the saved settings before saving your changes.',
          };
        const sameSessionTarget =
          config.baseUrl === state.aiCloud.config.baseUrl && !state.aiCloud.config.secretSource;
        const sessionKeyPresent =
          !config.secretSource &&
          (typeof args.sessionApiKey === 'string'
            ? args.sessionApiKey.length > 0
            : sameSessionTarget && state.aiCloud.sessionKeyPresent);
        state.aiCloud = {
          config: structuredClone(config),
          sessionKeyPresent,
          revision: state.aiCloud.revision + 1,
        };
        localStorage.setItem('test-ai-cloud-config', JSON.stringify(config));
        return structuredClone(state.aiCloud);
      }
      if (command === 'ai_inline') {
        state.aiInlineRequests.push(
          structuredClone(
            args as { requestId: string; provider: AiProvider; request: AiInlineRequest },
          ),
        );
        try {
          const text = state.holdAiInline
            ? await new Promise<string>((resolve, reject) => {
                state.aiInlinePending = { id: String(args?.requestId), resolve, reject };
              })
            : state.aiInlineText;
          return { text, elapsedMs: 10, skipped: !text };
        } finally {
          state.aiInlinePending = null;
        }
      }
      if (command === 'ai_chat') {
        state.aiChatRequests.push(
          structuredClone(
            args as { requestId: string; provider: AiProvider; request: AiChatRequest },
          ),
        );
        try {
          return state.holdAiChat
            ? await new Promise<AiChatResponse>((resolve, reject) => {
                state.aiChatPending = {
                  id: String(args?.requestId),
                  request: args?.request as AiChatRequest,
                  resolve,
                  reject,
                };
              })
            : structuredClone({
                ...state.aiChatResponse,
                validated:
                  !!(args?.request as AiChatRequest).connectionId &&
                  !state.aiChatResponse.validationError,
                contextTables: state.aiChatResponse.contextTables.length
                  ? state.aiChatResponse.contextTables
                  : (args?.request as AiChatRequest).tables,
                schemaInspected: !!(args?.request as AiChatRequest).connectionId,
                catalogTableCount: (args?.request as AiChatRequest).connectionId
                  ? state.metadata.tables.length
                  : null,
              });
        } finally {
          state.aiChatPending = null;
        }
      }
      if (command === 'remove_assistant_model') {
        const model = state.assistant.models.find((model) => model.id === args?.modelId)!;
        model.ready = false;
        model.present = false;
        model.phase = 'missing';
        model.downloaded = 0;
        state.emitEvent('assistant-status', state.assistant);
        return undefined;
      }
      if (command === 'download_assistant_model' || command === 'generate_query') {
        const model = state.assistant.models.find((model) => model.id === args?.modelId)!;
        state.assistant.busy = true;
        if (command === 'download_assistant_model') {
          state.assistantDownloads++;
          model.phase = 'downloading';
          model.downloaded = model.bytes / 2;
          state.emitEvent('assistant-status', state.assistant);
        } else {
          if (!model.ready) throw 'Download the model first.';
          state.assistantRequests.push(structuredClone(args ?? {}));
        }
        try {
          const sql = state.holdAssistant
            ? await new Promise<string>((resolve, reject) => {
                state.assistantPending = { id: String(args?.requestId), resolve, reject };
              })
            : 'SELECT display_name FROM public.customers;';
          if (command === 'generate_query') {
            if (state.assistantValidationError) throw state.assistantValidationError;
            return {
              sql,
              modelId: model.id,
              elapsedMs: 24,
              validated: !!(args?.request as { connectionId?: string | null }).connectionId,
              contextTables: (
                args?.request as {
                  automatic: boolean;
                  tables: unknown[];
                  connectionId: string | null;
                }
              ).automatic
                ? (args?.request as { connectionId: string | null }).connectionId
                  ? state.metadata.tables.slice(0, 2)
                  : []
                : (args?.request as { tables: unknown[] }).tables,
            };
          }
          if (state.failAssistantDownload)
            throw 'The downloaded model failed checksum verification.';
          model.ready = true;
          model.present = true;
          model.phase = 'ready';
          model.downloaded = model.bytes;
          return undefined;
        } catch (error) {
          if (command === 'download_assistant_model') {
            model.phase = 'error';
            model.ready = false;
          }
          throw error;
        } finally {
          state.assistantPending = null;
          state.assistant.busy = false;
          state.emitEvent('assistant-status', state.assistant);
        }
      }
      if (command === 'quit_ready') state.shutdownCalls.push({ command, args });
      if (command === 'password_manager_status')
        return {
          onepasswordAvailable: true,
          onepasswordVersion: '2.33.0',
          message: '1Password CLI is installed. Authorize its desktop prompt when connecting.',
          onepasswordAgentSocket:
            '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock',
          onepasswordAgentAvailable: true,
        };
      if (command === 'browse_onepassword') {
        const request = args?.request as {
          account: string;
          vaultId: string | null;
          itemId: string | null;
        };
        if (request.account === 'denied')
          throw {
            code: 'CREDENTIAL_PROVIDER',
            message: '1Password authorization was canceled. No saved-password fallback was used.',
          };
        return request.itemId
          ? {
              kind: 'fields',
              choices: [
                {
                  id: 'password',
                  label: 'Database password',
                  reference: 'op://ownedvault/owneditem/password',
                },
              ],
            }
          : request.vaultId
            ? {
                kind: 'items',
                choices: [{ id: 'owneditem', label: 'Owned database', reference: null }],
              }
            : {
                kind: 'vaults',
                choices: [{ id: 'ownedvault', label: 'Owned vault', reference: null }],
              };
      }
      if (command === 'update_status') return state.readUpdate();
      if (command === 'check_updates') {
        state.updateChecks++;
        if (!state.readUpdate().enabled) return state.readUpdate();
        if (['ready', 'preparing', 'installing'].includes(state.readUpdate().phase))
          return state.readUpdate();
        if (state.failUpdateCheck) {
          state.setUpdate({
            phase: 'error',
            error: 'Could not check for updates. Try again later.',
          });
          throw 'Could not check for updates. Try again later.';
        }
        return state.setUpdate({
          phase: state.readUpdate().availableVersion ? 'available' : 'current',
          error: null,
        });
      }
      if (command === 'download_update') {
        state.updateDownloads++;
        state.setUpdate({ phase: 'downloading', downloaded: 0, total: 10485760, error: null });
        if (state.holdUpdateDownload)
          await new Promise<void>((resolve) => state.updateWaiters.push(resolve));
        if (state.failUpdateDownload) {
          state.setUpdate({
            phase: 'error',
            error: 'The update signature could not be verified.',
          });
          throw 'The update signature could not be verified.';
        }
        return state.setUpdate({ phase: 'ready', downloaded: 10485760 });
      }
      if (command === 'install_update') {
        if (state.readUpdate().phase !== 'ready') throw 'Download the update first.';
        state.setUpdate({ phase: 'preparing', error: null });
        localStorage.setItem('test-install-update', 'true');
        localStorage.setItem('test-quit-acks', '{}');
        const request = { requestId: state.readUpdate().revision };
        localStorage.setItem('test-shutdown-id', String(request.requestId));
        localStorage.setItem('test-update-request', JSON.stringify(request));
        state.emitEvent('workspace-update', request);
        return undefined;
      }
      if (command === 'plugin:event|listen') {
        const event = String(args?.event);
        const ids = state.eventCallbacks.get(event) ?? new Set<number>();
        ids.add(Number(args?.handler));
        state.eventCallbacks.set(event, ids);
        if (args?.event === 'menu-action') state.menuCallback = Number(args?.handler);
        if (args?.event === 'tauri://close-requested') state.closeCallback = Number(args?.handler);
        return Number(args?.handler);
      }
      if (command === 'plugin:event|unlisten') return undefined;
      if (command === 'plugin:window|destroy') {
        state.destroyed++;
        const owners = state.readOwners();
        delete owners[state.windowLabel];
        localStorage.setItem('test-window-owners', JSON.stringify(owners));
        return undefined;
      }
      if (command === 'open_sql_file')
        return { path: '/fixture/loaded.sql', name: 'loaded.sql', sql: 'SELECT 7;\n' };
      if (command === 'save_sql_file') {
        state.savedFiles.push(args ?? {});
        return {
          path: args?.path ?? '/fixture/saved.sql',
          name: args?.path ? 'loaded.sql' : 'saved.sql',
        };
      }
      if (command === 'manage_grid_results') {
        if ((args?.retain as unknown[] | undefined)?.length)
          throw { message: 'This result session has expired.', code: 'GRID_STALE' };
        return undefined;
      }
      if (command === 'refresh_grid_result')
        throw { message: 'This result session has expired.', code: 'GRID_STALE' };
      if (command === 'describe_grid_result' || command === 'restore_grid_result')
        throw {
          message: 'This result requires running its original query again after restart.',
          code: 'GRID_UNSAFE',
        };
      if (command === 'copy_text') {
        state.copied.push(String(args?.text));
        return undefined;
      }
      if (command === 'read_text') return state.copied.at(-1) ?? '';
      if (
        [
          'load_completion_learning',
          'record_completion_selection',
          'configure_completion_learning',
        ].includes(command)
      ) {
        const completion = JSON.parse(
          localStorage.getItem('test-completion-learning') ??
            '{"version":1,"revision":0,"enabled":true,"contexts":[],"seen":[]}',
        );
        if (
          command === 'record_completion_selection' &&
          completion.enabled &&
          !completion.seen.includes(args?.selectionId)
        ) {
          const position = completion.contexts.findIndex(
            (value: { scope: string; context: string }) =>
              value.scope === args?.scope && value.context === args?.context,
          );
          const bucket =
            position >= 0
              ? completion.contexts.splice(position, 1)[0]
              : {
                  scope: args?.scope,
                  context: args?.context,
                  sequence: 0,
                  recent: [],
                  values: [],
                };
          bucket.sequence++;
          bucket.recent = [...bucket.recent, args?.candidate].slice(-7);
          bucket.values = [
            ...bucket.values.filter(
              (value: { candidate: string; lastUsed: number }) =>
                value.candidate !== args?.candidate && bucket.sequence - value.lastUsed < 10000,
            ),
            { candidate: args?.candidate, lastUsed: bucket.sequence },
          ].slice(-64);
          completion.contexts = [...completion.contexts, bucket].slice(-256);
          completion.seen = [...completion.seen, args?.selectionId].slice(-64);
          completion.revision++;
        }
        if (command === 'configure_completion_learning') {
          if (args?.enabled !== null) completion.enabled = args?.enabled;
          if (args?.reset) {
            completion.contexts = [];
            completion.seen = [];
          }
          completion.revision++;
        }
        if (command !== 'load_completion_learning') {
          localStorage.setItem('test-completion-learning', JSON.stringify(completion));
          state.emitEvent('completion-learning-changed', completion);
        }
        return completion;
      }
      if (
        ['project_sql_files', 'add_project_sql_folder', 'remove_project_sql_folder'].includes(
          command,
        )
      )
        return {
          projectId: state.currentProjectId,
          roots: [],
          files: [],
          aliases: {},
          warnings: [],
          truncated: false,
        };
      if (command === 'read_project_sql_file')
        throw { message: 'SQL file is not in a configured project folder.' };
      if (command === 'load_workspace') return state.boundWorkspace();
      if (command === 'save_workspace') {
        if (state.failWorkspaceSave) throw 'Disk is full';
        if (state.holdSaves) await new Promise<void>((resolve) => state.saveWaiters.push(resolve));
        const incoming = args?.workspace as WorkspaceState;
        const workspace = state.readWorkspace();
        const project = incoming.projects.find((item) => item.id === incoming.activeProjectId);
        if (!project) throw 'No active project was supplied.';
        if (project.id !== state.currentProjectId)
          throw 'This project belongs to a different window.';
        const current = workspace.projects.find((item) => item.id === state.currentProjectId)!;
        const clean = JSON.parse(JSON.stringify(project)) as ProjectWorkspace;
        clean.name = current.name;
        for (const profile of clean.profiles) {
          profile.config.password = '';
          if (profile.config.ssh) {
            profile.config.ssh.password = '';
            profile.config.ssh.passphrase = '';
          }
        }
        workspace.projects = workspace.projects.map((item) =>
          item.id === clean.id ? clean : item,
        );
        state.saveStore(workspace);
        return state.boundWorkspace();
      }
      if (command === 'create_project') {
        if (state.failDisconnect && !args?.separateWindow) throw 'Disconnect failed';
        const workspace = state.readWorkspace();
        const project = args?.project as ProjectWorkspace;
        workspace.projects.push(project);
        if (!args?.separateWindow) {
          state.disconnects++;
          state.currentProjectId = project.id;
          workspace.activeProjectId = project.id;
        }
        state.saveStore(workspace);
        if (args?.separateWindow && !state.failProjectWindow) {
          state.openedWindows.push(project.id);
          const owners = state.readOwners();
          owners[`project-${project.id}`] = project.id;
          localStorage.setItem('test-window-owners', JSON.stringify(owners));
        }
        return {
          workspace: state.boundWorkspace(),
          windowWarning:
            args?.separateWindow && state.failProjectWindow
              ? 'The project window could not be opened: window service unavailable.'
              : null,
        };
      }
      if (command === 'open_project_window') {
        if (state.failProjectWindow)
          throw 'The project window could not be opened: window service unavailable.';
        state.openedWindows.push(String(args?.id));
        const owners = state.readOwners();
        if (!Object.values(owners).includes(String(args?.id))) {
          owners[`project-${args?.id}`] = String(args?.id);
          localStorage.setItem('test-window-owners', JSON.stringify(owners));
        }
        return state.boundWorkspace();
      }
      if (command === 'switch_project') {
        const id = String(args?.id);
        if (
          Object.entries(state.readOwners()).some(
            ([label, project]) => label !== state.windowLabel && project === id,
          )
        ) {
          state.openedWindows.push(id);
          return null;
        }
        if (state.failDisconnect) throw 'Disconnect failed';
        state.disconnects++;
        const workspace = state.readWorkspace();
        state.currentProjectId = id;
        workspace.activeProjectId = id;
        state.saveStore(workspace);
        return state.boundWorkspace();
      }
      if (command === 'rename_project') {
        const workspace = state.readWorkspace();
        workspace.projects.find((project) => project.id === state.currentProjectId)!.name = String(
          args?.name,
        );
        state.saveStore(workspace);
        return state.boundWorkspace();
      }
      if (command === 'remove_project') {
        const workspace = state.readWorkspace();
        workspace.projects = workspace.projects.filter(
          (project) => project.id !== state.currentProjectId,
        );
        const next = workspace.projects.find(
          (project) => !Object.values(state.readOwners()).includes(project.id),
        );
        workspace.activeProjectId = next?.id ?? workspace.projects[0].id;
        state.saveStore(workspace);
        if (!next) return null;
        state.currentProjectId = next.id;
        return state.boundWorkspace();
      }
      if (command === 'request_quit') {
        localStorage.setItem('test-shutdown-id', crypto.randomUUID());
        localStorage.setItem('test-quit-request', crypto.randomUUID());
        state.emitEvent('workspace-quit');
        return undefined;
      }
      if (command === 'quit_ready') {
        const request = localStorage.getItem('test-shutdown-id');
        if (!request || (args?.requestId !== undefined && String(args.requestId) !== request))
          return undefined;
        if (!args?.saved) {
          localStorage.removeItem('test-shutdown-id');
          if (localStorage.getItem('test-install-update') === 'true') {
            localStorage.setItem('test-install-update', 'false');
            state.setUpdate({
              phase: 'ready',
              error:
                'Installation canceled. Finish open operations and transactions before trying again.',
            });
          }
          localStorage.setItem('test-quit-cancelled', crypto.randomUUID());
          state.emitEvent('workspace-quit-cancelled');
          return undefined;
        }
        localStorage.setItem(`test-quit-ack-${state.windowLabel}`, request);
        state.completeShutdown();
        return undefined;
      }
      if (['load_credentials', 'save_credentials', 'delete_credentials'].includes(command)) {
        if (state.failCredentials)
          throw {
            message:
              'macOS Keychain is locked or access was denied. Unlock your login keychain and retry.',
            code: 'KEYCHAIN_ACCESS_FAILED',
          };
        const id = String(args?.profileId);
        const key = `${state.currentProjectId}:${id}`;
        const store = JSON.parse(sessionStorage.getItem('test-keychain') ?? '{}') as Record<
          string,
          { config: ConnectionConfig; secrets: CredentialSecrets }
        >;
        if (command === 'delete_credentials') {
          state.credentialDeletes.push(id);
          delete store[key];
          sessionStorage.setItem('test-keychain', JSON.stringify(store));
          return undefined;
        }
        const config = args?.config as ConnectionConfig;
        if (command === 'save_credentials') {
          const secrets = { ...(args?.secrets as CredentialSecrets) };
          const previous = state.matchingSecrets(store[key], config);
          if (config.credentialSources?.databasePassword) secrets.password = previous.password;
          if (config.credentialSources?.sshPassword) secrets.sshPassword = previous.sshPassword;
          if (config.credentialSources?.sshPassphrase)
            secrets.sshPassphrase = previous.sshPassphrase;
          store[key] = { config, secrets };
          state.credentialSaves.push({ profileId: id, config, secrets });
          sessionStorage.setItem('test-keychain', JSON.stringify(store));
          return undefined;
        }
        state.credentialLoads.push(id);
        if (state.holdCredentialLoads)
          await new Promise<void>((resolve) => state.credentialWaiters.push(resolve));
        const secrets = state.matchingSecrets(store[key], config);
        if (config.credentialSources?.databasePassword) secrets.password = '';
        if (config.credentialSources?.sshPassword) secrets.sshPassword = '';
        if (config.credentialSources?.sshPassphrase) secrets.sshPassphrase = '';
        return secrets;
      }
      if (command === 'import_datagrip_credentials') {
        const ids = args?.profileIds as string[];
        state.dataGripCredentialImports.push(ids);
        if (state.dataGripCredentialMode === 'denied')
          throw {
            message: 'macOS Keychain access was denied. Allow access and retry.',
            code: 'DATAGRIP_KEYCHAIN_ACCESS_DENIED',
          };
        const profiles = state
          .readWorkspace()
          .projects.find((project) => project.id === state.currentProjectId)!.profiles;
        const store = JSON.parse(sessionStorage.getItem('test-keychain') ?? '{}') as Record<
          string,
          { config: ConnectionConfig; secrets: CredentialSecrets }
        >;
        const statuses = ids.map((id) => {
          const source = profiles.find((profile) => profile.id === id)!;
          const key = `${state.currentProjectId}:${id}`;
          const secrets = state.matchingSecrets(store[key], source.config);
          const databasePassword =
            state.dataGripCredentialMode === 'database' || state.dataGripCredentialMode === 'all';
          const sshPassword =
            state.dataGripCredentialMode === 'all' &&
            source.config.ssh?.enabled &&
            source.config.ssh.auth === 'password';
          const sshPassphrase =
            state.dataGripCredentialMode === 'all' &&
            source.config.ssh?.enabled &&
            source.config.ssh.auth === 'key';
          if (databasePassword) secrets.password = 'owned migrated database password';
          if (sshPassword) secrets.sshPassword = 'owned migrated SSH password';
          if (sshPassphrase) secrets.sshPassphrase = 'owned migrated SSH passphrase';
          if (databasePassword || sshPassword || sshPassphrase)
            store[key] = { config: source.config, secrets };
          return {
            profileId: id,
            name: source.config.name,
            databasePassword,
            sshPassword: !!sshPassword,
            sshPassphrase: !!sshPassphrase,
            warnings:
              state.dataGripCredentialMode === 'unresolved'
                ? [
                    'The original DataGrip source could not be matched by ID and connection settings. No credentials were copied; existing BirdSQL passwords were retained.',
                  ]
                : state.dataGripCredentialMode === 'missing'
                  ? [
                      'No matching saved DataGrip passwords were found. Existing BirdSQL passwords were retained.',
                    ]
                  : state.dataGripCredentialMode === 'database' && source.config.ssh?.enabled
                    ? ['No matching saved SSH credential was found.']
                    : [],
          };
        });
        sessionStorage.setItem('test-keychain', JSON.stringify(store));
        return statuses;
      }
      if (command === 'load_profiles')
        return JSON.parse(localStorage.getItem('test-profiles') ?? '[]');
      if (command === 'save_profiles') {
        const profiles = (
          args?.profiles as {
            config: { password: string; ssh?: { password: string; passphrase: string } | null };
          }[]
        ).map((profile) => ({
          ...profile,
          config: {
            ...profile.config,
            password: '',
            ssh: profile.config.ssh
              ? { ...profile.config.ssh, password: '', passphrase: '' }
              : null,
          },
        }));
        localStorage.setItem('test-profiles', JSON.stringify(profiles));
        return profiles;
      }
      if (command === 'choose_ssh_key') return '/fixture/id_ed25519';
      if (command === 'discover_datagrip')
        return [{ path: '/fixture/.idea/dataSources.xml', label: 'DataGrip project', count: 1 }];
      if (
        (command === 'import_datagrip_xml' || command === 'import_datagrip_file') &&
        state.importPreview
      )
        return state.importPreview;
      if (command === 'import_datagrip_xml' || command === 'import_datagrip_file')
        return {
          sources: [
            {
              id: 'datagrip:fixture',
              config: {
                name: 'Imported PostgreSQL',
                host: 'localhost',
                port: 5432,
                database: 'postgres',
                user: 'postgres',
                password: '',
                tls: 'prefer',
                searchPath: 'public',
                ssh:
                  String(args?.xml).includes('ssh-properties') &&
                  !String(args?.xml).includes('<enabled>false</enabled>')
                    ? {
                        enabled: true,
                        host: 'bastion.example.test',
                        port: 22,
                        user: 'tunnel_user',
                        auth: 'key',
                        privateKey: '/fixture/imported_key',
                        password: '',
                        passphrase: '',
                        knownHostsPath: null,
                        hostKeyFingerprint: null,
                      }
                    : null,
              },
              sourcePath: '/fixture/.idea/dataSources.xml',
              sourceId: 'fixture',
              sshImportState: String(args?.xml).includes('<enabled>false</enabled>')
                ? 'disabled'
                : String(args?.xml).includes('ssh-properties')
                  ? 'configured'
                  : 'missing',
              warnings: [],
              requiresPassword: true,
            },
          ],
          warnings: [],
        };
      if (command === 'connect_database' || command === 'test_database_connection') {
        const config = args?.config as Record<string, unknown>;
        if (command === 'test_database_connection') state.testedConnections.push(config);
        else state.connected.push(config);
        const ssh = config.ssh as { enabled: boolean; hostKeyFingerprint: string | null } | null;
        if (ssh?.enabled && state.changedHost)
          throw {
            message: 'SSH server key changed. Connection blocked.',
            code: 'SSH_HOST_KEY_CHANGED',
          };
        if (ssh?.enabled && !ssh.hostKeyFingerprint)
          throw {
            message: 'The SSH server key is not yet trusted.',
            code: 'SSH_HOST_KEY_UNKNOWN',
            detail: 'SHA256:Zml4dHVyZWhvc3RrZXk',
          };
        if (config.user === 'bad')
          throw { message: 'password authentication failed for user "bad"', code: '28P01' };
        return {
          sessionId: String(state.connected.length),
          name: config.name || 'postgres',
          database: 'postgres',
          user: config.user,
          serverVersion: '17.0',
          host: config.host,
          port: config.port,
        };
      }
      if (command === 'introspect_source') {
        state.introspected.push(args?.config as Record<string, unknown>);
        return state.metadata;
      }
      if (command === 'introspect_table') {
        state.introspectedObjects.push(args ?? {});
        return (
          state.metadata.tables.find(
            (table) => table.schema === args?.schema && table.name === args?.table,
          ) ?? null
        );
      }
      if (command === 'get_schema') return state.metadata;
      if (command === 'execute_query' || command === 'open_table') {
        const sql =
          command === 'open_table'
            ? `SELECT * FROM "${String(args?.schema)}"."${String(args?.table)}";`
            : String(args?.sql);
        if (command === 'open_table')
          state.openedTables.push({ schema: String(args?.schema), table: String(args?.table) });
        state.executed.push(sql);
        if (sql.includes('pg_sleep'))
          return new Promise((_resolve, reject) => {
            rejectRunning = reject;
          });
        if (sql.includes('invalid'))
          throw { message: 'syntax error at or near "invalid"', code: '42601', position: 8 };
        return {
          statements: [
            {
              command: 'Statement',
              columns: [
                { name: 'id', dataTypeId: 0 },
                { name: 'display_name', dataTypeId: 0 },
                { name: 'email', dataTypeId: 0 },
              ],
              rows: [
                ['1', 'Ada Lovelace', 'ada@example.test'],
                ['2', 'Grace Hopper', null],
              ],
              rowCount: 2,
              truncated: false,
            },
          ],
          durationMs: 12.6,
          notices: [],
        };
      }
      if (command === 'cancel_query') {
        rejectRunning?.({ message: 'canceling statement due to user request', code: '57014' });
        return true;
      }
      if (command === 'database_session_statuses') return [];
      if (command === 'disconnect_database') {
        if (state.failDisconnect) throw 'Disconnect failed';
        state.disconnects++;
        return undefined;
      }
      if (command === 'export_csv') return true;
      return undefined;
    },
  };
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: internal });
}
