import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AiChatDelta } from '../shared/ai';
import type { AppError, Reply, TransactionStatus } from '../shared/types';
import type { DatabaseSessionApi, ProjectApi } from './app/databaseSessionApi';
async function command<T>(name: string, args?: Record<string, unknown>): Promise<Reply<T>> {
  try {
    return { ok: true, value: await invoke<T>(name, args) };
  } catch (error) {
    const parsed: AppError =
      typeof error === 'object' && error !== null && 'message' in error
        ? (error as AppError)
        : { message: typeof error === 'string' ? error : 'The database operation failed.' };
    return { ok: false, error: parsed };
  }
}
export const api: ProjectApi = {
  supportDiagnostics: () => command('support_diagnostics'),
  exportSupportDiagnostics: () => command('export_support_diagnostics'),
  aiInline: (requestId, provider, request) =>
    command('ai_inline', { requestId, provider, request }),
  aiChat: (requestId, provider, request) => command('ai_chat', { requestId, provider, request }),
  installedAssistantStatus: () => command('installed_assistant_status'),
  configureInstalledAssistant: (provider, approved, expectedRevision) =>
    command('configure_installed_assistant', { provider, approved, expectedRevision }),
  aiCloudStatus: () => command('ai_cloud_status'),
  configureAiCloud: (config, sessionApiKey, expectedRevision) =>
    command('configure_ai_cloud', { config, sessionApiKey, expectedRevision }),
  onAiChatDelta: (listener) =>
    listen<AiChatDelta>('assistant-chat-delta', (event) => listener(event.payload)),
  openConnectionHelp: (provider) => command('open_connection_help', { provider }),
  openPasswordManagerHelp: (topic) => command('open_password_manager_help', { topic }),
  passwordManagerStatus: (includeAgent = false) =>
    command('password_manager_status', { includeAgent }),
  browseOnepassword: (request) => command('browse_onepassword', { request }),
  assistantStatus: () => command('assistant_status'),
  downloadAssistantModel: (requestId, modelId) =>
    command('download_assistant_model', { requestId, modelId }),
  removeAssistantModel: (requestId, modelId) =>
    command('remove_assistant_model', { requestId, modelId }),
  cancelAssistant: (requestId) => command('cancel_assistant', { requestId }),
  generateQuery: (requestId, modelId, request) =>
    command('generate_query', { requestId, modelId, request }),
  projectSqlFiles: (openPaths = []) => command('project_sql_files', { openPaths }),
  addProjectSqlFolder: () => command('add_project_sql_folder'),
  removeProjectSqlFolder: (path) => command('remove_project_sql_folder', { path }),
  readProjectSqlFile: (path) => command('read_project_sql_file', { path }),
  loadCompletionLearning: () => command('load_completion_learning'),
  recordCompletionSelection: (scope, context, candidate, selectionId) =>
    command('record_completion_selection', { scope, context, candidate, selectionId }),
  configureCompletionLearning: (enabled, reset) =>
    command('configure_completion_learning', { enabled, reset }),
  openSqlFile: () => command('open_sql_file'),
  saveSqlFile: (path, sql, baseline) => command('save_sql_file', { path, sql, baseline }),
  copyText: (text) => command('copy_text', { text }),
  readText: () => command('read_text'),
  testConnection: (config) => command('test_database_connection', { config }),
  introspectSource: (config, request) => command('introspect_source', { config, request }),
  objectDefinition: (config, target) => command('get_object_definition', { config, target }),
  objectUsages: (config, target) => command('get_object_usages', { config, target }),
  introspectTable: (config, schema, table) =>
    command('introspect_table', { config, schema, table }),
  chooseSshKey: () => command('choose_ssh_key'),
  backupDatabase: (requestId, config, options) =>
    command('backup_database', { requestId, config, options }),
  serverActivity: (config) => command('server_activity', { config }),
  signalServerBackend: (config, signal) => command('signal_server_backend', { config, signal }),
  databaseHealth: (config) => command('database_health', { config }),
  startChannelListener: (config, channel) => command('start_channel_listener', { config, channel }),
  stopChannelListener: (channel) => command('stop_channel_listener', { channel }),
  sendChannelNotification: (config, channel, payload) =>
    command('send_channel_notification', { config, channel, payload }),
  onChannelNotification: (listener) =>
    listen<import('../shared/tools').PgChannelNotification>('pg-channel-notification', (event) =>
      listener(event.payload),
    ),
  chooseBackupFile: () => command('choose_backup_file'),
  chooseBackupDirectory: () => command('choose_backup_directory'),
  listBackupContents: (file, toolPath) => command('list_backup_contents', { file, toolPath }),
  cancelDatabaseTool: (requestId) => command('cancel_database_tool', { requestId }),
  exportDdl: (config, options) => command('export_ddl', { config, options }),
  chooseBulkImportFile: () => command('choose_bulk_import_file'),
  bulkImportTable: (config, options) => command('bulk_import_table', { config, options }),
  exportCsv: (csv) => command('export_csv', { csv }),
  loadCredentials: (profileId, config) => command('load_credentials', { profileId, config }),
  saveCredentials: (profileId, config, secrets) =>
    command('save_credentials', { profileId, config, secrets }),
  deleteCredentials: (profileId) => command('delete_credentials', { profileId }),
  importDataGripCredentials: (profileIds) => command('import_datagrip_credentials', { profileIds }),
  loadProfiles: () => command('load_profiles'),
  saveProfiles: (profiles) => command('save_profiles', { profiles }),
  loadWorkspace: () => command('load_workspace'),
  saveWorkspace: (workspace) => command('save_workspace', { workspace }),
  openProjectWindow: (id) => command('open_project_window', { id }),
  switchProject: (id) => command('switch_project', { id }),
  createProject: (project, separateWindow) =>
    command('create_project', { project, separateWindow }),
  exportProjectPackage: (packageValue) =>
    command('export_project_package', { package: packageValue }),
  importProjectPackage: () => command('import_project_package'),
  renameProject: (name) => command('rename_project', { name }),
  removeProject: () => command('remove_project'),
  requestQuit: () => command('request_quit'),
  quitReady: (saved, requestId) => command('quit_ready', { saved, requestId }),
  updateStatus: () => command('update_status'),
  checkUpdates: (automatic = false) => command('check_updates', { automatic }),
  downloadUpdate: () => command('download_update'),
  installUpdate: () => command('install_update'),
  discoverDataGrip: () => command('discover_datagrip'),
  discoverLocalPostgres: () => command('discover_local_postgres'),
  importClientFile: (format) => command('import_client_file', { format }),
  importClientText: (format, content) => command('import_client_text', { format, content }),
  importDataGripFile: (path) => command('import_datagrip_file', { path: path ?? null }),
  importDataGripXml: (xml) => command('import_datagrip_xml', { xml }),
  fetchMapTile: (provider, z, x, y) => command('fetch_map_tile', { provider, z, x, y }),
};

export function sessionApi(sessionId: string | null): DatabaseSessionApi {
  return {
    connect: (config) => command('connect_database', { config, sessionId }),
    disconnect: () => command('disconnect_database', { sessionId }),
    schema: (request) => command('get_schema', { request, sessionId }),
    setSearchPath: (searchPath) => command('set_search_path', { searchPath, sessionId }),
    execute: (sql, cancelId) => command('execute_query', { sql, sessionId, cancelId }),
    openTable: (schema, table, cancelId) =>
      command('open_table', { schema, table, sessionId, cancelId }),
    gridPage: (token, offset, limit, sort, filters) =>
      command('grid_page', { token, offset, limit, sort, filters, sessionId }),
    refreshGridResult: (resultId) => command('refresh_grid_result', { resultId, sessionId }),
    describeGridResult: (resultId) => command('describe_grid_result', { resultId, sessionId }),
    restoreGridResult: (spec) => command('restore_grid_result', { spec, sessionId }),
    manageGridResults: (retain, release) =>
      command('manage_grid_results', { retain, release, sessionId }),
    submitGrid: (token, changes) => command('submit_grid', { token, changes, sessionId }),
    transactionStatus: () => command('transaction_status', { sessionId }),
    finishTransaction: (commit) => command('finish_transaction', { commit, sessionId }),
    cancel: (cancelId, disconnect) => command('cancel_query', { sessionId, cancelId, disconnect }),
    transformPostgisGeometries: (connectionId, geometries, targetSrid) =>
      command('transform_postgis_geometries', { connectionId, geometries, targetSrid, sessionId }),
    restoreDatabase: (requestId, config, options) =>
      command('restore_database', { requestId, config, options, sessionId }),
    exportResult: (request) => command('export_result', { request, sessionId }),
    cancelResultExport: (exportId) => command('cancel_result_export', { exportId, sessionId }),
  };
}

export const closeDatabaseSession = (sessionId: string) =>
  command<void>('close_database_session', { sessionId });
export const databaseSessionStatuses = () =>
  command<{ sessionId: string | null; transaction: TransactionStatus | null; error?: AppError }[]>(
    'database_session_statuses',
  );
