export interface ProjectSnippet {
  id: string;
  name: string;
  sql: string;
  description?: string;
  tags?: string[];
}

export interface BulkImportFilePreview {
  path: string;
  name: string;
  bytes: number;
  suggestedFormat: 'csv' | 'tsv' | 'ndjson';
  headers: string[];
  sampleLines: string[];
}

export interface BulkImportOptions {
  path: string;
  schema: string;
  table: string;
  format: 'csv' | 'tsv' | 'ndjson';
  delimiter: string;
  hasHeader: boolean;
  nullString: string;
  columns: string[];
  dryRun: boolean;
}

export interface BulkImportResult {
  rows: number;
  bytes: number;
  durationMs: number;
  rolledBack: boolean;
}

export interface LockEntry {
  pid: number;
  blockedBy: number[];
  user: string;
  database: string;
  relation: string;
  mode: string;
  lockType: string;
  granted: boolean;
  waitSeconds: number;
  query: string;
}

export interface SlowQueryEntry {
  queryId: string;
  query: string;
  calls: number;
  totalTimeMs: number;
  meanTimeMs: number;
  rows: number;
  sharedHitRatio: number | null;
}

export interface TableStorageEntry {
  schema: string;
  name: string;
  totalBytes: number;
  tableBytes: number;
  indexBytes: number;
  liveTuples: number;
  deadTuples: number;
  deadRatio: number;
}

export interface UnusedIndexEntry {
  schema: string;
  table: string;
  index: string;
  sizeBytes: number;
  scans: number;
}

export interface OperationProgressEntry {
  kind: string;
  pid: number;
  database: string;
  relation: string;
  phase: string;
  percent: number | null;
}

export interface DatabaseHealthSnapshot {
  locks: LockEntry[];
  slowQueries: SlowQueryEntry[];
  slowQueriesAvailable: boolean;
  slowQueriesNote: string | null;
  storage: TableStorageEntry[];
  unusedIndexes: UnusedIndexEntry[];
  cacheHitRatio: number | null;
  progress: OperationProgressEntry[];
}

export interface PgChannelNotification {
  channel: string;
  payload: string;
  pid: number;
  receivedAt: string;
}

export interface LocalPostgresDiscovery {
  label: string;
  source: 'postgres-app' | 'homebrew' | 'pgpass' | 'pg-service' | 'socket';
  host: string;
  port: number;
  database: string;
  user: string;
}

export type ExternalClientFormat = 'tableplus' | 'dbeaver' | 'pgadmin' | 'pgpass' | 'pgservice';
