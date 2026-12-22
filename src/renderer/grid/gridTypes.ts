import type { MouseEvent } from 'react';
import type {
  GridPageRequest,
  ResultExportProgress,
  ResultExportRequest,
  ResultExportResult,
  SchemaInfo,
  StatementResult,
  TransactionStatus,
} from '../../shared/types';
import type { ExtensionHostContext } from '../extensions/types';
import type { GridDraft, GridValue } from './gridDrafts';
import type { GridSort } from './gridView';

export type EditableStatement = NonNullable<StatementResult['edit']>;
export type StatementColumn = StatementResult['columns'][number];
export type StatementResultPage = NonNullable<StatementResult['page']>;
export type GridCopyFormat =
  'tsv' | 'csv' | 'sql-insert' | 'sql-update' | 'sql-in' | 'markdown' | 'json' | 'ndjson';

export interface EditableGridProps {
  statement: StatementResult;
  sessionId: string;
  sessions: Map<string, GridSession>;
  drafts: Map<string, GridDraft>;
  disabled?: boolean;
  defaultPageSize?: number;
  rowHeight?: number;
  schema?: SchemaInfo | null;
  extensionHost?: ExtensionHostContext;
  onNavigateRelated?(request: import('./relatedRecords').RelatedRecordRequest): Promise<void>;
  hasPendingDrafts?: boolean;
  transaction: TransactionStatus;
  onPageRequest?(request: GridPageRequest): Promise<void>;
  onDraftChange(token: string, draft: GridDraft | null): void;
  onSubmit(draft: GridDraft): Promise<boolean>;
  onCommit(): Promise<boolean>;
  onRollback(): Promise<boolean>;
  onCopyText?(text: string): void | Promise<void>;
  onReadText?(): Promise<string>;
  onExportCsv?(csv: string): void | Promise<void>;
  onExport?(request: ResultExportRequest): Promise<ResultExportResult | null>;
  onCancelExport?(exportId: string): Promise<void>;
  onExportBackground?(): void;
  exportProgress?: ResultExportProgress | null;
  onCellContextMenu?(event: MouseEvent, value: unknown, row: unknown[]): void;
}

export interface CellAddress {
  row: string;
  column: number;
}

export interface CellEditor extends CellAddress {
  initial: GridValue;
}

export interface GridHistory {
  undo: GridDraft[];
  redo: GridDraft[];
}

export interface GridSession {
  statement: StatementResult;
  copyFormat: GridCopyFormat;
  search: string;
  resultPage: number;
  pageSize: number | 'all';
  sort: GridSort[];
  hiddenColumns: Set<number>;
  selectionMode: 'cells' | 'rows' | 'column';
  cellAnchor: CellAddress | null;
  columnSelection: number | null;
  selected: Set<string>;
  cell: CellAddress | null;
  selectionAnchor: string | null;
  viewportKey: string;
  scrollTop: number;
  scrollLeft: number;
  error: string;
  inspectorOpen?: boolean;
  statsOpen?: boolean;
  chartOpen?: boolean;
  activeExtensionView?: string | null;
}

export const draftHistories = new WeakMap<Map<string, GridDraft>, Map<string, GridHistory>>();
