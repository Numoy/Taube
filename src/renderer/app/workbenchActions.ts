import type { AssistantMode } from '../../shared/types';
import type { AssistantTarget } from '../assistant/assistantTarget';
import type { ExecutionRequest } from './useQueryActions';
import type {
  AppError,
  ConnectionConfig,
  SchemaInfo,
  TableInfo,
  ImportedSource,
  TransactionStatus,
  Reply,
} from '../../shared/types';
import type { WorkspaceTab as Tab } from './workspaceTab';

export const defaultConnection: ConnectionConfig = {
  name: '',
  host: 'localhost',
  port: 5432,
  database: 'postgres',
  user: 'postgres',
  password: '',
  tls: 'prefer',
};
export type AiWorkspaceTarget = {
  target: AssistantTarget;
  projectId: string;
  sourceId: string | null;
  sourceIdentity: string | null;
  schemaName: string | null;
};
export type AssistantContext = {
  mode: AssistantMode;
  target: AssistantTarget | null;
  errorContext: string | null;
  generation: number;
  projectId: string;
  sourceId: string | null;
  sourceIdentity: string | null;
  schemaName: string | null;
  schema: SchemaInfo | null;
  sql: string;
  sourceName: string;
  connectionId: string | null;
};
export type SourceRequest = {
  sourceId: string;
  kind: 'introspect' | 'connect' | 'assistant' | 'object' | 'definition' | 'usages';
  table?: TableInfo;
};
export const idleTransaction: TransactionStatus = { state: 'idle', gridPending: false };

export interface WorkbenchActionHandlers {
  reviewSourceSettings: (source: ImportedSource, request?: SourceRequest) => void;
  navigationFailure: (
    error: AppError,
    source: ImportedSource,
    kind: SourceRequest['kind'],
    table?: TableInfo,
  ) => void;
  showActivity: () => void;
  runExecution: (request: ExecutionRequest) => Promise<void>;
  openPlanTab: (
    sql: string,
    sourceId: string | null,
    schemaName: string | null,
    analyze: boolean,
  ) => string | undefined;
  selectTab: (id: string, preserveSelection?: boolean, focusTab?: boolean) => void;
  refreshSchema: (id?: string | null, complete?: boolean) => Promise<void>;
  connect: (
    nextConfig: ConnectionConfig,
    id: string | null,
    preserveRows?: boolean,
  ) => Promise<boolean>;
  gridResultIds: (items: Tab[], executingId?: string, owner?: string) => string[];
  syncTransaction: () => Promise<Reply<TransactionStatus>>;
}

export function formatDatabaseError(error: AppError) {
  return [error.message, error.code ? `(${error.code})` : null, error.detail, error.hint]
    .filter(Boolean)
    .join(' ');
}
