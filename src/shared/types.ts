import type { RecoveredGridEdits } from './recovery';
export type {
  BulkImportFilePreview,
  BulkImportOptions,
  BulkImportResult,
  DatabaseHealthSnapshot,
  ExternalClientFormat,
  LocalPostgresDiscovery,
  LockEntry,
  OperationProgressEntry,
  PgChannelNotification,
  ProjectSnippet,
  SlowQueryEntry,
  TableStorageEntry,
  UnusedIndexEntry,
} from './tools';

export type TlsMode = 'disable' | 'prefer' | 'verify' | 'verifyca' | 'require';
export type ChannelBindingMode = 'disable' | 'prefer' | 'require';
export type SecretSource =
  | { provider: 'onepassword'; reference: string; account: string }
  | { provider: 'environment'; variable: string }
  | { provider: 'command'; program: string; args: string[] };
export interface CredentialSources {
  databasePassword?: SecretSource | null;
  sshPassword?: SecretSource | null;
  sshPassphrase?: SecretSource | null;
}
export interface PasswordManagerStatus {
  onepasswordAvailable: boolean;
  onepasswordVersion: string | null;
  message: string;
  onepasswordAgentSocket: string;
  onepasswordAgentAvailable: boolean;
}
export interface SecretChoice {
  id: string;
  label: string;
  reference: string | null;
}
export interface SecretBrowseResult {
  kind: 'vaults' | 'items' | 'fields';
  choices: SecretChoice[];
}
export type SshAuthMode = 'agent' | 'key' | 'password';
export interface SshConfig {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  auth: SshAuthMode;
  privateKey: string | null;
  agentSocketPath?: string | null;
  password: string;
  passphrase: string;
  knownHostsPath: string | null;
  hostKeyFingerprint: string | null;
}
export interface ConnectionConfig {
  environment?: 'development' | 'staging' | 'production' | null;
  readOnly?: boolean;
  mcpAccess?: boolean;
  credentialSources?: CredentialSources | null;
  name: string;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  tls: TlsMode;
  channelBinding?: ChannelBindingMode | null;
  searchPath?: string | null;
  sslRootCert?: string | null;
  sslClientCert?: string | null;
  sslClientKey?: string | null;
  ssh?: SshConfig | null;
}
export interface CredentialSecrets {
  password: string;
  sshPassword: string;
  sshPassphrase: string;
}
export interface DataGripCredentialImportStatus {
  profileId: string;
  name: string;
  databasePassword: boolean;
  sshPassword: boolean;
  sshPassphrase: boolean;
  warnings: string[];
}
export interface ConnectionInfo {
  readOnly?: boolean;
  sessionId: string;
  name: string;
  database: string;
  user: string;
  serverVersion: string;
  host: string;
  port: number;
}
export interface ColumnInfo {
  name: string;
  dataType: string;
  nullable: boolean;
  primaryKey: boolean;
  comment?: string;
  enumValues?: string[];
  enumValuesTruncated?: boolean;
}
export interface TableIndexInfo {
  name: string;
  unique: boolean;
  primary: boolean;
  method: string;
  columns: string[];
  definition: string;
}
export interface TableConstraintInfo {
  name: string;
  kind: string;
  definition: string;
}
export interface TableTriggerInfo {
  name: string;
  timing: string;
  events: string[];
  functionName: string;
  enabled: boolean;
}
export interface TablePolicyInfo {
  name: string;
  command: string;
  permissive: boolean;
  roles: string[];
  usingExpr?: string | null;
  checkExpr?: string | null;
}
export interface SequenceInfo {
  schema: string;
  name: string;
  dataType: string;
}
export interface RoleInfo {
  name: string;
  superuser: boolean;
  canLogin: boolean;
  canCreateDb: boolean;
}
export interface PublicationInfo {
  name: string;
  allTables: boolean;
}
export interface TableInfo {
  schema: string;
  name: string;
  kind: 'table' | 'view' | 'materialized view' | 'foreign table' | 'partitioned table';
  columns: ColumnInfo[];
  comment?: string;
  uniqueKeys?: string[][];
  uniqueKeysTruncated?: boolean;
  indexes?: TableIndexInfo[];
  constraints?: TableConstraintInfo[];
  triggers?: TableTriggerInfo[];
  policies?: TablePolicyInfo[];
  partitions?: string[];
  rowEstimate?: number | null;
  totalBytes?: number | null;
}
export interface RoutineInfo {
  schema: string;
  name: string;
  arguments: string;
  returnType: string;
  kind?: 'function' | 'procedure' | 'aggregate' | 'window';
}
export interface ForeignKeyInfo {
  schema: string;
  table: string;
  columns: string[];
  referencedSchema: string;
  referencedTable: string;
  referencedColumns: string[];
}
export interface DatabaseTypeInfo {
  schema: string;
  name: string;
  kind: string;
  values: string[];
}
export interface DatabaseExtensionInfo {
  name: string;
  schema: string;
  version: string;
  comment?: string;
}
export type CatalogLoadRequest =
  | { mode: 'summary' }
  | { mode: 'full' }
  | { mode: 'details'; tables: { schema: string; name: string }[]; schemas: string[] };
export interface CatalogState {
  complete: boolean;
  loadedTables: string[];
  loadedSchemas: string[];
  stale?: boolean;
}
export interface SchemaInfo {
  catalog?: CatalogState;
  schemas: string[];
  searchPath: string[];
  tables: TableInfo[];
  routines: RoutineInfo[];
  foreignKeys?: ForeignKeyInfo[];
  types?: DatabaseTypeInfo[];
  extensions?: DatabaseExtensionInfo[];
  sequences?: SequenceInfo[];
  roles?: RoleInfo[];
  publications?: PublicationInfo[];
}
export interface ResultColumn {
  name: string;
  dataTypeId: number;
  dataType?: string;
}
export interface GridColumn {
  name: string;
  nullable: boolean;
  hasDefault: boolean;
  generated: boolean;
  primaryKey: boolean;
  dataType?: string;
  arrayDelimiter?: string;
  enumValues?: string[];
}
export interface GridDescriptor {
  readOnly?: boolean;
  token: string;
  resultId: string;
  schema: string;
  table: string;
  columns: GridColumn[];
}
export type GridValue = { kind: 'value'; value: string } | { kind: 'null' } | { kind: 'default' };
export type GridChange =
  | { kind: 'update'; row: number; values: { column: number; value: GridValue }[] }
  | { kind: 'delete'; row: number }
  | { kind: 'insert'; values: { column: number; value: GridValue }[] };
export interface TransactionStatus {
  state: 'idle' | 'transaction' | 'failed';
  gridPending: boolean;
  connectionLost?: boolean;
}
export interface StatementResult {
  detached?: boolean;
  command: string;
  columns: ResultColumn[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  edit?: GridDescriptor | null;
  readOnlyReason?: string | null;
  page?: GridPage | null;
  pagingUnavailableReason?: string | null;
  exportToken?: string | null;
  exportUnavailableReason?: string | null;
}
export interface GridSort {
  column: number;
  direction: 'asc' | 'desc';
}
export type GridFilterOperator =
  'eq' | 'neq' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'between' | 'isNull' | 'isNotNull';
export interface GridFilter {
  column: number;
  operator: GridFilterOperator;
  value?: string;
  upper?: string;
}
export interface GridRestoreFilter extends Omit<GridFilter, 'column'> {
  column: string;
}
export interface ResultExportRequest {
  exportId: string;
  format: 'csv' | 'json' | 'geojson' | 'ndjson' | 'sql' | 'markdown' | 'xlsx';
  scope: 'selected' | 'loaded' | 'all';
  token?: string;
  columns?: string[];
  rows?: unknown[][];
  geometryColumn?: number;
  tableName?: string;
}
export interface ResultExportProgress {
  exportId: string;
  rows: number;
  bytes: number;
}
export interface ResultExportResult {
  path: string;
  rows: number;
  bytes: number;
}
export interface GridPage {
  token: string;
  offset: number;
  limit: number;
  totalRows: number;
  hasNext: boolean;
  sort: GridSort[];
  filters?: GridFilter[];
}
export interface GridPageRequest {
  offset: number;
  limit: number;
  sort: GridSort[];
  filters?: GridFilter[];
}
export interface GridRestoreSort {
  column: string;
  direction: 'asc' | 'desc';
}
export interface GridRestoreSpec {
  sql: string;
  boundSql: string;
  searchPath: string;
  offset: number;
  limit: number;
  sort: GridRestoreSort[];
  filters?: GridRestoreFilter[];
}
export interface PinnedResultRecipe {
  id: string;
  sourceId: string | null;
  sourceTarget: string | null;
  schemaName: string | null;
  title?: string | null;
  caption: string;
  restoreReason?: string | null;
  spec: GridRestoreSpec | null;
  sql: string;
  originalSql?: string | null;
}
export interface QueryResult {
  statements: StatementResult[];
  durationMs: number;
  notices: string[];
}
export interface AppError {
  message: string;
  code?: string;
  detail?: string;
  hint?: string;
  position?: number;
}
export type Reply<T> = { ok: true; value: T } | { ok: false; error: AppError };
export interface SqlFile {
  path: string;
  name: string;
  sql: string;
}
export interface SavedSqlFile {
  path: string;
  name: string;
}
export interface EditorViewState {
  ranges: { anchor: number; head: number }[];
  mainIndex: number;
  scrollTop: number;
  scrollLeft: number;
}
export interface ProjectTab {
  databaseSessionId?: string | null;
  id: string;
  name: string;
  sql: string;
  savedSql: string;
  path: string | null;
  dataSourceId?: string | null;
  schemaName?: string | null;
  pinned?: boolean;
  pinnedResultRecipes?: PinnedResultRecipe[];
  selectedPinnedResultId?: string | null;
  editorView?: EditorViewState;
  transactionInterrupted?: boolean;
  recoveredEdits?: RecoveredGridEdits[];
}
export interface ProjectHistoryEntry {
  sql: string;
  time: string;
  duration: number;
  sourceName?: string;
  database?: string;
  rowCount?: number;
  failed?: boolean;
  starred?: boolean;
}
export interface ProjectSchemaCache {
  target: string;
  schema: SchemaInfo;
}
export interface ProjectWorkspace {
  id: string;
  name: string;
  profiles: ImportedSource[];
  tabs: ProjectTab[];
  activeTabId: string;
  history: ProjectHistoryEntry[];
  snippets?: import('./tools').ProjectSnippet[];
  sidebarWidth?: number;
  schemaCache?: Record<string, ProjectSchemaCache>;
}
export interface PortableProject {
  format: 'taube-project';
  version: 1;
  project: ProjectWorkspace;
  preferences: Record<string, unknown>;
}
export interface WorkspaceState {
  version: 1;
  activeProjectId: string;
  projects: ProjectWorkspace[];
}
export interface ProjectCreation {
  workspace: WorkspaceState;
  windowWarning: string | null;
}
export interface ProjectWindowWarning {
  projectId: string;
  message: string;
}
export interface CompletionSelectionContext {
  scope: string;
  context: string;
  sequence: number;
  recent: string[];
  values: { candidate: string; lastUsed: number }[];
}
export interface CompletionLearningState {
  version: number;
  revision: number;
  enabled: boolean;
  contexts: CompletionSelectionContext[];
  seen: string[];
}
export interface ObjectDefinitionTarget {
  kind: 'table' | 'column' | 'routine' | 'type';
  schema: string;
  name: string;
  table?: string;
  arguments?: string;
  routineKind?: 'function' | 'procedure' | 'aggregate' | 'window';
}
export interface ObjectDefinitionDeclaration {
  target: ObjectDefinitionTarget;
  from: number;
  to: number;
}
export interface ObjectDefinition {
  target: ObjectDefinitionTarget;
  title: string;
  sql: string;
  origin: 'server' | 'catalog';
  range?: { from: number; to: number };
  declarations: ObjectDefinitionDeclaration[];
  warnings: string[];
}
export interface ObjectUsage {
  target: ObjectDefinitionTarget;
  label: string;
  kind: string;
  description: string;
}
export interface ObjectUsages {
  target: ObjectDefinitionTarget;
  entries: ObjectUsage[];
  warnings: string[];
}
export interface ProjectSqlFile {
  path: string;
  name: string;
  sql: string;
}
export interface ProjectSqlFiles {
  projectId: string;
  roots: string[];
  files: ProjectSqlFile[];
  aliases: Record<string, string>;
  warnings: string[];
  truncated: boolean;
}
export interface ProjectSqlFileRead extends ProjectSqlFile {
  projectId: string;
}
export interface UpdateStatus {
  revision: number;
  phase:
    | 'idle'
    | 'checking'
    | 'current'
    | 'available'
    | 'downloading'
    | 'ready'
    | 'preparing'
    | 'installing'
    | 'error';
  currentVersion: string;
  availableVersion: string | null;
  notes: string | null;
  downloaded: number;
  total: number | null;
  error: string | null;
  enabled: boolean;
}
export interface LocalModelStatus {
  id: string;
  label: string;
  memoryGB: number;
  bytes: number;
  present: boolean;
  ready: boolean;
  phase: 'missing' | 'downloading' | 'verifying' | 'ready' | 'error';
  downloaded: number;
  error: string | null;
}
export interface AssistantStatus {
  models: LocalModelStatus[];
  busy: boolean;
  memoryGB: number;
}
export type AssistantMode = 'generate' | 'explain' | 'fix' | 'modify';
export interface QueryAssistantRequest {
  automatic: boolean;
  prompt: string;
  tables: TableInfo[];
  foreignKeys: ForeignKeyInfo[];
  currentSql: string | null;
  connectionId: string | null;
  searchPath: string[];
  mode?: AssistantMode;
  errorContext?: string | null;
}
export interface QuerySuggestion {
  sql: string;
  modelId: string;
  elapsedMs: number;
  validated: boolean;
  contextTables: TableInfo[];
  mode?: AssistantMode;
  explanation?: string | null;
}
export interface TaubeApi {
  supportDiagnostics(): Promise<Reply<import('./diagnostics').SupportDiagnostics>>;
  exportSupportDiagnostics(): Promise<Reply<boolean>>;
  aiInline(
    requestId: string,
    provider: import('./ai').AiInlineProvider,
    request: import('./ai').AiInlineRequest,
  ): Promise<Reply<import('./ai').AiInlineResponse>>;
  aiChat(
    requestId: string,
    provider: import('./ai').AiProvider,
    request: import('./ai').AiChatRequest,
  ): Promise<Reply<import('./ai').AiChatResponse>>;
  installedAssistantStatus(): Promise<Reply<import('./ai').InstalledAssistantStatus>>;
  configureInstalledAssistant(
    provider: import('./ai').InstalledAssistantId,
    approved: boolean,
    expectedRevision: number,
  ): Promise<Reply<import('./ai').InstalledAssistantStatus>>;
  aiCloudStatus(): Promise<Reply<import('./ai').AiCloudStatus>>;
  configureAiCloud(
    config: import('./ai').AiCloudConfig,
    sessionApiKey: string | null,
    expectedRevision: number,
  ): Promise<Reply<import('./ai').AiCloudStatus>>;
  onAiChatDelta(listener: (event: import('./ai').AiChatDelta) => void): Promise<() => void>;
  openConnectionHelp(provider: string): Promise<Reply<void>>;
  openPasswordManagerHelp(topic: 'cli' | 'ssh'): Promise<Reply<void>>;
  passwordManagerStatus(includeAgent?: boolean): Promise<Reply<PasswordManagerStatus>>;
  browseOnepassword(request: {
    account: string;
    vaultId: string | null;
    itemId: string | null;
  }): Promise<Reply<SecretBrowseResult>>;
  assistantStatus(): Promise<Reply<AssistantStatus>>;
  downloadAssistantModel(requestId: string, modelId: string): Promise<Reply<void>>;
  removeAssistantModel(requestId: string, modelId: string): Promise<Reply<void>>;
  cancelAssistant(requestId: string): Promise<Reply<void>>;
  generateQuery(
    requestId: string,
    modelId: string,
    request: QueryAssistantRequest,
  ): Promise<Reply<QuerySuggestion>>;
  projectSqlFiles(openPaths?: string[]): Promise<Reply<ProjectSqlFiles>>;
  addProjectSqlFolder(): Promise<Reply<ProjectSqlFiles>>;
  removeProjectSqlFolder(path: string): Promise<Reply<ProjectSqlFiles>>;
  readProjectSqlFile(path: string): Promise<Reply<ProjectSqlFileRead>>;
  loadCompletionLearning(): Promise<Reply<CompletionLearningState>>;
  recordCompletionSelection(
    scope: string,
    context: string,
    candidate: string,
    selectionId: string,
  ): Promise<Reply<CompletionLearningState>>;
  configureCompletionLearning(
    enabled: boolean | null,
    reset: boolean,
  ): Promise<Reply<CompletionLearningState>>;
  openSqlFile(): Promise<Reply<SqlFile | null>>;
  saveSqlFile(
    path: string | null,
    sql: string,
    baseline: Pick<SqlFile, 'path' | 'sql'> | null,
  ): Promise<Reply<SavedSqlFile | null>>;
  copyText(text: string): Promise<Reply<void>>;
  readText(): Promise<Reply<string>>;
  connect(config: ConnectionConfig): Promise<Reply<ConnectionInfo>>;
  testConnection(config: ConnectionConfig): Promise<Reply<ConnectionInfo>>;
  disconnect(): Promise<Reply<void>>;
  schema(request?: CatalogLoadRequest): Promise<Reply<SchemaInfo>>;
  setSearchPath(searchPath: string | null): Promise<Reply<string[]>>;
  introspectSource(
    config: ConnectionConfig,
    request?: CatalogLoadRequest,
  ): Promise<Reply<SchemaInfo>>;
  objectDefinition(
    config: ConnectionConfig,
    target: ObjectDefinitionTarget,
  ): Promise<Reply<ObjectDefinition>>;
  objectUsages(
    config: ConnectionConfig,
    target: ObjectDefinitionTarget,
  ): Promise<Reply<ObjectUsages>>;
  introspectTable(
    config: ConnectionConfig,
    schema: string,
    table: string,
  ): Promise<Reply<TableInfo | null>>;
  execute(sql: string, cancelId?: string): Promise<Reply<QueryResult>>;
  openTable(schema: string, table: string, cancelId?: string): Promise<Reply<QueryResult>>;
  gridPage(
    token: string,
    offset: number,
    limit: number,
    sort: GridSort[],
    filters?: GridFilter[],
  ): Promise<Reply<QueryResult>>;
  refreshGridResult(resultId: string): Promise<Reply<QueryResult>>;
  describeGridResult(resultId: string): Promise<Reply<GridRestoreSpec>>;
  restoreGridResult(spec: GridRestoreSpec): Promise<Reply<QueryResult>>;
  manageGridResults(retain: string[], release: string[]): Promise<Reply<void>>;
  submitGrid(token: string, changes: GridChange[]): Promise<Reply<QueryResult>>;
  transactionStatus(): Promise<Reply<TransactionStatus>>;
  finishTransaction(commit: boolean): Promise<Reply<TransactionStatus>>;
  cancel(cancelId?: string, disconnect?: boolean): Promise<Reply<boolean>>;
  transformPostgisGeometries(
    connectionId: string,
    geometries: string[],
    targetSrid: number,
  ): Promise<Reply<(string | null)[]>>;
  fetchMapTile(provider: string, z: number, x: number, y: number): Promise<Reply<string>>;
  chooseSshKey(): Promise<Reply<string | null>>;
  backupDatabase(
    requestId: string,
    config: ConnectionConfig,
    options: BackupOptions,
  ): Promise<Reply<DdlExportResult | null>>;
  serverActivity(config: ConnectionConfig): Promise<Reply<ServerActivity>>;
  signalServerBackend(
    config: ConnectionConfig,
    signal: BackendSignal,
  ): Promise<Reply<ServerActivity>>;
  databaseHealth(
    config: ConnectionConfig,
  ): Promise<Reply<import('./tools').DatabaseHealthSnapshot>>;
  startChannelListener(config: ConnectionConfig, channel: string): Promise<Reply<string[]>>;
  stopChannelListener(channel: string | null): Promise<Reply<string[]>>;
  sendChannelNotification(
    config: ConnectionConfig,
    channel: string,
    payload: string,
  ): Promise<Reply<void>>;
  onChannelNotification(
    listener: (event: import('./tools').PgChannelNotification) => void,
  ): Promise<() => void>;
  chooseBackupFile(): Promise<Reply<BackupFile | null>>;
  chooseBackupDirectory(): Promise<Reply<BackupFile | null>>;
  listBackupContents(file: BackupFile, toolPath: string | null): Promise<Reply<BackupEntry[]>>;
  restoreDatabase(
    requestId: string,
    config: ConnectionConfig,
    options: RestoreOptions,
  ): Promise<Reply<RestoreResult>>;
  cancelDatabaseTool(requestId: string): Promise<Reply<boolean>>;
  exportDdl(
    config: ConnectionConfig,
    options: DdlExportOptions,
  ): Promise<Reply<DdlExportResult | null>>;
  exportResult(request: ResultExportRequest): Promise<Reply<ResultExportResult | null>>;
  cancelResultExport(exportId: string): Promise<Reply<boolean>>;
  chooseBulkImportFile(): Promise<Reply<import('./tools').BulkImportFilePreview | null>>;
  bulkImportTable(
    config: ConnectionConfig,
    options: import('./tools').BulkImportOptions,
  ): Promise<Reply<import('./tools').BulkImportResult>>;
  exportCsv(csv: string): Promise<Reply<boolean>>;
  loadCredentials(profileId: string, config: ConnectionConfig): Promise<Reply<CredentialSecrets>>;
  saveCredentials(
    profileId: string,
    config: ConnectionConfig,
    secrets: CredentialSecrets,
  ): Promise<Reply<void>>;
  deleteCredentials(profileId: string): Promise<Reply<void>>;
  importDataGripCredentials(profileIds: string[]): Promise<Reply<DataGripCredentialImportStatus[]>>;
  loadProfiles(): Promise<Reply<ImportedSource[]>>;
  saveProfiles(profiles: ImportedSource[]): Promise<Reply<ImportedSource[]>>;
  loadWorkspace(): Promise<Reply<WorkspaceState>>;
  saveWorkspace(workspace: WorkspaceState): Promise<Reply<WorkspaceState>>;
  openProjectWindow(id: string): Promise<Reply<WorkspaceState>>;
  switchProject(id: string): Promise<Reply<WorkspaceState | null>>;
  createProject(
    project: ProjectWorkspace,
    separateWindow: boolean,
  ): Promise<Reply<ProjectCreation>>;
  exportProjectPackage(packageValue: PortableProject): Promise<Reply<boolean>>;
  importProjectPackage(): Promise<Reply<PortableProject | null>>;
  renameProject(name: string): Promise<Reply<WorkspaceState>>;
  removeProject(): Promise<Reply<WorkspaceState | null>>;
  requestQuit(): Promise<Reply<void>>;
  quitReady(saved: boolean, requestId?: number): Promise<Reply<void>>;
  updateStatus(): Promise<Reply<UpdateStatus>>;
  checkUpdates(automatic?: boolean): Promise<Reply<UpdateStatus>>;
  downloadUpdate(): Promise<Reply<UpdateStatus>>;
  installUpdate(): Promise<Reply<void>>;
  discoverDataGrip(): Promise<Reply<ConfigurationCandidate[]>>;
  discoverLocalPostgres(): Promise<Reply<import('./tools').LocalPostgresDiscovery[]>>;
  importClientFile(
    format: import('./tools').ExternalClientFormat,
  ): Promise<Reply<ImportResult | null>>;
  importClientText(
    format: import('./tools').ExternalClientFormat,
    content: string,
  ): Promise<Reply<ImportResult>>;
  importDataGripFile(path?: string): Promise<Reply<ImportResult | null>>;
  importDataGripXml(xml: string): Promise<Reply<ImportResult>>;
}

export interface ImportedSource {
  id: string;
  sshImportState?: 'configured' | 'disabled' | 'missing' | 'unresolved';
  sshCredentialReference?: { id: string; host: string; port: string } | null;
  config: ConnectionConfig;
  sourcePath: string | null;
  sourceId: string | null;
  warnings: string[];
  requiresPassword: boolean;
}
export interface ImportResult {
  sources: ImportedSource[];
  warnings: string[];
}
export interface ConfigurationCandidate {
  path: string;
  label: string;
  count: number;
}

export type DdlScope =
  | { kind: 'database' }
  | { kind: 'schema'; schema: string }
  | { kind: 'table'; schema: string; table: string };
export interface DdlExportOptions {
  scope: DdlScope;
  includeOwner: boolean;
  includePrivileges: boolean;
  pgDumpPath: string | null;
}
export interface DdlExportResult {
  path: string;
  bytes: number;
  warnings: string;
}

export interface ServerBackend {
  pid: number;
  user: string;
  database: string;
  application: string;
  client: string;
  state: string;
  wait: string;
  stateSeconds: number;
  transactionSeconds: number | null;
  blockedBy: number[];
  query: string;
}
export interface ServerActivity {
  signalled: boolean | null;
  backends: ServerBackend[];
}
export interface BackendSignal {
  pid: number;
  terminate: boolean;
}
export type BackupContent = 'all' | 'schema' | 'data';
export type BackupFormat = 'plain' | 'custom' | 'tar' | 'directory';
export interface BackupOptions extends DdlExportOptions {
  content: BackupContent;
  format: BackupFormat;
  jobs?: number | null;
  globals?: boolean;
}
export interface BackupFile {
  path: string;
  format: BackupFormat;
  bytes: number;
}
export interface RestoreOptions {
  file: BackupFile;
  content: BackupContent;
  clean: boolean;
  includeOwner: boolean;
  includePrivileges: boolean;
  toolPath: string | null;
  jobs?: number | null;
  selected?: number[] | null;
}
export interface BackupEntry {
  id: number;
  label: string;
}
export interface RestoreResult {
  warnings: string;
}
