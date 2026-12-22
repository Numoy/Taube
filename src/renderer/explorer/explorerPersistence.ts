import type { ImportedSource, SchemaInfo, TableInfo } from '../../shared/types';
import { quoteIdentifier } from '../editor/completion';
import { parseExplorerTreeState } from './explorerTree';

export interface ExplorerReveal {
  requestId: number;
  sourceId: string;
  schema: string;
  table?: string;
  column?: string;
  routine?: { name: string; arguments: string };
  type?: string;
}

export interface ExplorerSourceItem {
  id: string;
  key: string;
  name: string;
  database: string;
  active: boolean;
  profile?: ImportedSource;
}

export type TreeRow = {
  key: string;
  parent?: string;
  depth: number;
  label: string;
  kind:
    | 'server'
    | 'source'
    | 'database'
    | 'schema'
    | 'folder'
    | 'table'
    | 'column'
    | 'index'
    | 'constraint'
    | 'trigger'
    | 'policy'
    | 'partition'
    | 'sequence'
    | 'role'
    | 'publication'
    | 'routine'
    | 'type'
    | 'extension';
  sourceId?: string;
  schema?: string;
  loading?: boolean;
  expanded?: boolean;
  count?: string;
  detail?: string;
  nativeBadge?: string;
  tooltip?: string;
  dataType?: string;
  primaryKey?: boolean;
  active?: boolean;
  grouped?: boolean;
  table?: TableInfo;
  profile?: ImportedSource;
  toggle?(): void;
  activate?(): void;
};

export type ExplorerMenu = {
  x: number;
  y: number;
  kind: 'object' | 'source' | 'view' | 'header' | 'new';
  table?: TableInfo;
  profile?: ImportedSource;
  source?: boolean;
  sourceId?: string;
  objectKind?: TreeRow['kind'];
  objectLabel?: string;
  dataType?: string;
  schema?: string;
  reference?: string;
  renameId?: string;
};

export type ExplorerView = {
  groups: boolean;
  columnTypes: boolean;
  toolbar: boolean;
  servers: boolean;
};

export function schemaNames(info: SchemaInfo): string[] {
  return [
    ...new Set([
      ...info.schemas,
      ...info.tables.map((table) => table.schema),
      ...info.routines.map((routine) => routine.schema),
      ...(info.types?.map((type) => type.schema) ?? []),
    ]),
  ];
}

export function tableKey(sourceId: string, schema: string, name: string) {
  return `${sourceId}:table:${encodeURIComponent(JSON.stringify([schema, name]))}`;
}

export function columnKey(sourceId: string, schema: string, table: string, name: string) {
  return `${sourceId}:column:${encodeURIComponent(JSON.stringify([schema, table, name]))}`;
}

export function routineKey(sourceId: string, schema: string, name: string, arguments_: string) {
  return `${sourceId}:routine:${JSON.stringify([schema, name, arguments_])}`;
}

export function typeKey(sourceId: string, schema: string, name: string) {
  return `${sourceId}:type:${JSON.stringify([schema, name])}`;
}

export function extensionKey(sourceId: string, name: string) {
  return `${sourceId}:extension:${JSON.stringify(name)}`;
}

export function tableObjectKey(
  sourceId: string,
  kind: 'index' | 'constraint' | 'trigger' | 'policy' | 'partition',
  schema: string,
  table: string,
  name: string,
) {
  return `${sourceId}:${kind}:${JSON.stringify([schema, table, name])}`;
}

export function sequenceKey(sourceId: string, schema: string, name: string) {
  return `${sourceId}:sequence:${JSON.stringify([schema, name])}`;
}

export function roleKey(sourceId: string, name: string) {
  return `${sourceId}:role:${JSON.stringify(name)}`;
}

export function publicationKey(sourceId: string, name: string) {
  return `${sourceId}:publication:${JSON.stringify(name)}`;
}

export function treeStorageKey(projectId: string) {
  return `taube.explorer.tree.v1:${projectId}`;
}

export function readTree(projectId?: string) {
  try {
    return parseExplorerTreeState(
      projectId ? localStorage.getItem(treeStorageKey(projectId)) : null,
    );
  } catch {
    return parseExplorerTreeState(null);
  }
}

export function viewStorageKey(projectId: string) {
  return `taube.explorer.view.v1:${projectId}`;
}

export function readView(projectId?: string): ExplorerView {
  const fallback = { groups: true, columnTypes: true, toolbar: true, servers: true };
  if (!projectId) return fallback;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(viewStorageKey(projectId)) ?? 'null');
    if (!value || typeof value !== 'object') return fallback;
    const candidate = value as Partial<ExplorerView>;
    return {
      groups: typeof candidate.groups === 'boolean' ? candidate.groups : true,
      columnTypes: typeof candidate.columnTypes === 'boolean' ? candidate.columnTypes : true,
      toolbar: typeof candidate.toolbar === 'boolean' ? candidate.toolbar : true,
      servers: typeof candidate.servers === 'boolean' ? candidate.servers : true,
    };
  } catch {
    return fallback;
  }
}

export function rowReference(row: TreeRow) {
  if (row.kind === 'source' || row.kind === 'server') return row.label;
  if (row.kind === 'column' && row.table)
    return `${quoteIdentifier(row.table.schema)}.${quoteIdentifier(row.table.name)}.${quoteIdentifier(row.label)}`;
  if (row.table) return `${quoteIdentifier(row.table.schema)}.${quoteIdentifier(row.table.name)}`;
  if ((row.kind === 'routine' || row.kind === 'type' || row.kind === 'sequence') && row.schema)
    return `${quoteIdentifier(row.schema)}.${quoteIdentifier(row.label)}`;
  return quoteIdentifier(row.kind === 'folder' ? (row.schema ?? row.label) : row.label);
}
