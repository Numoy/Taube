import type {
  WorkspaceState,
  ConnectionConfig,
  CredentialSecrets,
  ImportResult,
  UpdateStatus,
  AssistantStatus,
} from '../../src/shared/types';
import type {
  AiChatRequest,
  AiChatResponse,
  AiCloudStatus,
  AiInlineRequest,
  AiProvider,
  InstalledAssistantStatus,
} from '../../src/shared/ai';

export type MockCommandHandler = (
  command: string,
  args: Record<string, unknown> | undefined,
  state: MockFixtureState,
) => { handled: true; value: Promise<unknown> | unknown } | { handled: false };

export interface MockFixtureState {
  metadata: {
    schemas: string[];
    searchPath: string[];
    routines: unknown[];
    extensions?: { name: string; schema: string; version: string; comment?: string }[];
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
  const state = (window as unknown as { __taubeMock: MockFixtureState }).__taubeMock;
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
      const handlers =
        (window as unknown as { __TAUBE_MOCK_HANDLERS__?: MockCommandHandler[] })
          .__TAUBE_MOCK_HANDLERS__ ?? [];
      for (const handle of handlers) {
        const reply = handle(command, args, state);
        if (reply.handled) return await reply.value;
      }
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
      if (command === 'transform_postgis_geometries') {
        const geometries = (args?.geometries as string[] | undefined) ?? [];
        return geometries.map(() => null);
      }
      if (command === 'fetch_map_tile')
        return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
      return undefined;
    },
  };
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: internal });
}
