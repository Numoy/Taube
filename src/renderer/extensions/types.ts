import type { ComponentType } from 'react';
import type {
  GridColumn,
  ResultColumn,
  ResultExportRequest,
  SchemaInfo,
  StatementResult,
} from '../../shared/types';
import type { Preferences } from '../components/preferences';

export interface ExtensionHostContext {
  preferences: Preferences;
  updatePreferences?(patch: Partial<Preferences>): void;
  transformGeometries?(geometries: string[], targetSrid: number): Promise<(string | null)[] | null>;
}

export interface ExtensionColumnContext {
  column: ResultColumn;
  gridColumn?: GridColumn;
  schema?: SchemaInfo | null;
  sampleValues?: unknown[];
}

export interface ExtensionCopyFormat {
  id: string;
  label: string;
  format(raw: string): string | null;
}

export interface ExtensionCellEditorProps {
  column: GridColumn;
  value: string;
  host?: ExtensionHostContext;
  onChange(value: string): void;
}

export interface ExtensionCellEditor {
  id: string;
  label: string;
  formatInitialValue?(value: string, column: GridColumn): string;
  normalizeInput?(value: string, column: GridColumn): string;
  validateValue?(value: string, column: GridColumn): string | null;
  Component: ComponentType<ExtensionCellEditorProps>;
}

export interface ExtensionResultViewProps {
  statement: StatementResult;
  rows: unknown[][];
  selectedRowIndex: number | null;
  schema?: SchemaInfo | null;
  host?: ExtensionHostContext;
  onSelectRow(displayIndex: number): void;
  onInspectRow(displayIndex: number): void;
  onCopyText?(text: string): void;
}

export interface ExtensionResultView {
  id: string;
  label: string;
  supports(statement: StatementResult, schema?: SchemaInfo | null): boolean;
  Component: ComponentType<ExtensionResultViewProps>;
}

export interface ExtensionInspectorPreviewProps {
  value: string;
  column: ResultColumn;
  gridColumn?: GridColumn;
  schema?: SchemaInfo | null;
  host?: ExtensionHostContext;
  onCopy?(text: string): void;
}

export interface ExtensionExportFormat {
  id: ResultExportRequest['format'];
  label: string;
  description: string;
  columnSelectorLabel?: string;
  supports(statement: StatementResult, schema?: SchemaInfo | null): boolean;
  matchingColumns(statement: StatementResult, schema?: SchemaInfo | null): number[];
  requestPatch?(columnIndex: number): Partial<ResultExportRequest>;
}

export interface ExtensionColumnSqlContext {
  extensionSchema?: string;
  schema: string;
  table: string;
  column: string;
  dataType?: string | null;
  tableKind?: string;
}

export interface ExtensionColumnSqlAction {
  id: string;
  label: string;
  buildSql(context: ExtensionColumnSqlContext): string;
}

export interface ExtensionSettingsProps {
  host: ExtensionHostContext;
}

export interface ExtensionCompletionProfile {
  priorityFunctions?: string[];
  demotePrefixes?: string[];
  typeAliases?: Record<string, string>;
  unqualifiedTypes?: string[];
}

export interface PostgresExtensionPlugin {
  id: string;
  pgExtensionNames: string[];
  label: string;
  description: string;
  capabilities?: string[];
  matchesColumn(context: ExtensionColumnContext): boolean;
  matchesGridColumn?(column: GridColumn, schema?: SchemaInfo | null): boolean;
  formatCellSummary?(
    raw: string,
    context: ExtensionColumnContext,
  ): { label: string; title?: string } | null;
  copyFormats?: ExtensionCopyFormat[];
  cellEditor?: ExtensionCellEditor;
  InspectorPreview?: ComponentType<ExtensionInspectorPreviewProps>;
  resultViews?: ExtensionResultView[];
  exportFormats?: ExtensionExportFormat[];
  columnSqlActions?: ExtensionColumnSqlAction[];
  SettingsSection?: ComponentType<ExtensionSettingsProps>;
  completion?: ExtensionCompletionProfile;
}
