import type { ForeignKeyInfo, SecretSource, TableInfo } from './types';

export type InstalledAssistantId = 'codex' | 'gemini' | 'claude';
export type AiProviderChoice = 'local' | 'cloud' | InstalledAssistantId;
export type AiInlineProvider = { kind: 'local'; modelId: string } | { kind: 'cloud' };
export type AiProvider =
  AiInlineProvider | { kind: 'installed'; provider: InstalledAssistantId; revision: number };
export interface InstalledAssistantStatus {
  revision: number;
  providers: {
    id: InstalledAssistantId;
    revision: number;
    installed: boolean;
    approved: boolean;
    authenticated?: boolean | null;
    authDetail?: string | null;
    binaryPath?: string | null;
  }[];
}
export interface AiSchemaContext {
  tables: TableInfo[];
  foreignKeys: ForeignKeyInfo[];
  searchPath: string[];
  connectionId: string | null;
}
export interface AiInlineRequest extends AiSchemaContext {
  prefix: string;
  suffix: string;
}
export interface AiInlineResponse {
  text: string;
  elapsedMs: number;
  skipped: boolean;
}
export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}
export interface AiChatRequest extends AiSchemaContext {
  messages: AiChatMessage[];
  previousRelations?: Pick<TableInfo, 'schema' | 'name'>[];
  pinnedRelations?: Pick<TableInfo, 'schema' | 'name'>[];
  currentSql: string;
  selectedSql: boolean;
  errorContext: string | null;
  planContext: string | null;
}
export interface AiChatResponse {
  text: string;
  sql: string | null;
  validated: boolean;
  validationError: string | null;
  elapsedMs: number;
  contextTables: TableInfo[];
  schemaInspected: boolean;
  catalogTableCount: number | null;
}
export type AiChatPhase =
  'schema' | 'discover' | 'inspect' | 'generate' | 'review' | 'validate' | 'repair';
export interface AiChatDelta {
  requestId: string;
  text: string;
  phase?: AiChatPhase;
}
export interface AiCloudConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  inlineModel: string;
  approvedForSqlSchema: boolean;
  secretSource: SecretSource | null;
}
export interface AiCloudStatus {
  config: AiCloudConfig;
  sessionKeyPresent: boolean;
  revision: number;
}
