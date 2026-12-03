import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import type { SchemaInfo, ProjectSqlFile } from '../../shared/types';
import { createSqlSymbolResolver, type SqlSymbol } from './sqlNavigation';

export interface SqlUsageDocument {
  id: string;
  name: string;
  sourceId: string | null;
  sql: string;
  metadata: SchemaInfo | null;
  kind?: 'console' | 'file' | 'ddl';
  declarations?: { from: number; to: number }[];
  path?: string;
}
export interface SqlUsageTarget {
  documentId: string;
  sourceId: string | null;
  symbol: SqlSymbol;
}
export interface SqlUsage {
  documentId: string;
  documentName: string;
  sourceId: string | null;
  kind: 'console' | 'file' | 'ddl';
  from: number;
  to: number;
  line: number;
  column: number;
  lineText: string;
  detail: string;
  ambiguous: boolean;
  path?: string;
}
export interface SqlUsageResult {
  usages: SqlUsage[];
  searchedDocuments: number;
  skippedDocuments: number;
  truncated: boolean;
  unsupportedReason?: string;
  warnings: string[];
}
export function sqlUsageIdentity(symbol: SqlSymbol, local = !!symbol.range): string | null {
  if (local && symbol.range)
    return JSON.stringify(['local', symbol.kind, symbol.range.from, symbol.range.to]);
  if (symbol.kind === 'table' && (symbol.tableInfo?.schema ?? symbol.schema))
    return JSON.stringify([
      'table',
      symbol.tableInfo?.schema ?? symbol.schema,
      symbol.tableInfo?.name ?? symbol.name,
    ]);
  if (
    symbol.kind === 'column' &&
    (symbol.tableInfo?.schema ?? symbol.schema) &&
    (symbol.tableInfo?.name ?? symbol.table)
  )
    return JSON.stringify([
      'column',
      symbol.tableInfo?.schema ?? symbol.schema,
      symbol.tableInfo?.name ?? symbol.table,
      symbol.columnInfo?.name ?? symbol.name,
    ]);
  if (symbol.kind === 'routine' && symbol.routineInfo)
    return JSON.stringify([
      'routine',
      symbol.routineInfo.schema,
      symbol.routineInfo.name,
      symbol.routineInfo.arguments,
      symbol.routineInfo.kind ?? 'function',
    ]);
  if (symbol.kind === 'type' && (symbol.typeInfo?.schema ?? symbol.schema))
    return JSON.stringify([
      'type',
      symbol.typeInfo?.schema ?? symbol.schema,
      symbol.typeInfo?.name ?? symbol.name,
    ]);
  return null;
}
export interface SqlUsageLimits {
  maxDocuments?: number;
  maxBytes?: number;
  maxIdentifiers?: number;
  maxUsages?: number;
}
function* searchSqlUsages(
  target: SqlUsageTarget,
  documents: SqlUsageDocument[],
  limits: SqlUsageLimits = {},
): Generator<SqlUsageResult, SqlUsageResult> {
  const result: SqlUsageResult = {
    usages: [],
    searchedDocuments: 0,
    skippedDocuments: 0,
    truncated: false,
    warnings: [],
  };
  const identity = sqlUsageIdentity(target.symbol);
  if (!identity || (!target.symbol.range && target.sourceId === null))
    return {
      ...result,
      unsupportedReason: 'This symbol has no supported local or source-bound catalog identity.',
    };
  let length = 0,
    inspected = 0;
  const seen = new Set<string>();
  for (const document of documents) {
    if (
      seen.has(document.id) ||
      document.sourceId !== target.sourceId ||
      (target.symbol.range && document.id !== target.documentId)
    ) {
      result.skippedDocuments++;
      continue;
    }
    seen.add(document.id);
    if (
      result.searchedDocuments >= (limits.maxDocuments ?? 5100) ||
      length + document.sql.length * 2 > (limits.maxBytes ?? 67_108_864) ||
      inspected >= (limits.maxIdentifiers ?? 250_000)
    ) {
      result.skippedDocuments++;
      result.truncated = true;
      continue;
    }
    length += document.sql.length * 2;
    yield result;
    result.searchedDocuments++;
    const state = EditorState.create({
      doc: document.sql,
      extensions: [sql({ dialect: PostgreSQL })],
    });
    const resolver = createSqlSymbolResolver(state, document.metadata);
    const identifiers = resolver.identifiers();
    if ((ensureSyntaxTree(state, state.doc.length, 0)?.length ?? 0) < state.doc.length) {
      result.truncated = true;
      result.warnings.push(
        `${document.path ?? document.name}: the SQL parser did not finish this document.`,
      );
    }
    for (const token of identifiers) {
      if (inspected++ >= (limits.maxIdentifiers ?? 250_000)) {
        result.truncated = true;
        break;
      }
      if (inspected % 128 === 0) yield result;
      if (
        document.declarations?.some(
          (declaration) => token.from < declaration.to && token.to > declaration.from,
        )
      )
        continue;
      if (
        document.id === target.documentId &&
        target.symbol.range?.from === token.from &&
        target.symbol.range.to === token.to
      )
        continue;
      const symbols = resolver.resolve(token.from, token.to);
      const symbol = symbols.find(
        (symbol) =>
          sqlUsageIdentity(symbol, !!target.symbol.range) === identity &&
          (target.symbol.range ||
            symbol.range?.from !== token.from ||
            symbol.range?.to !== token.to),
      );
      if (!symbol) continue;
      const line = state.doc.lineAt(token.from);
      if (result.usages.length >= (limits.maxUsages ?? 5000)) {
        result.truncated = true;
        result.warnings.push('The reference result limit was reached.');
        return result;
      }
      result.usages.push({
        documentId: document.id,
        documentName: document.name,
        path: document.path,
        sourceId: document.sourceId,
        kind: document.kind ?? 'console',
        from: token.from,
        to: token.to,
        line: line.number,
        column: token.from - line.from + 1,
        lineText: `${token.from - line.from > 80 ? '…' : ''}${line.text.slice(Math.max(0, token.from - line.from - 80), Math.max(0, token.from - line.from - 80) + 240)}${line.text.length > Math.max(0, token.from - line.from - 80) + 240 ? '…' : ''}`,
        detail: symbol.detail ?? symbol.dataType ?? symbol.kind,
        ambiguous: symbols.length > 1,
      });
    }
  }
  return result;
}

export function findSqlUsages(
  target: SqlUsageTarget,
  documents: SqlUsageDocument[],
  limits?: SqlUsageLimits,
): SqlUsageResult {
  const search = searchSqlUsages(target, documents, limits);
  for (;;) {
    const step = search.next();
    if (step.done) return step.value;
  }
}
export async function findSqlUsagesAsync(
  target: SqlUsageTarget,
  documents: SqlUsageDocument[],
  options: SqlUsageLimits & {
    signal?: AbortSignal;
    onProgress?(result: SqlUsageResult): void;
  } = {},
): Promise<SqlUsageResult> {
  const search = searchSqlUsages(target, documents, options);
  let reported = -Infinity;
  for (;;) {
    if (options.signal?.aborted) throw new DOMException('SQL usage search canceled.', 'AbortError');
    const step = search.next();
    if (step.done) return step.value;
    if (Date.now() - reported >= 50) {
      reported = Date.now();
      options.onProgress?.({
        ...step.value,
        usages: [...step.value.usages],
        warnings: [...step.value.warnings],
      });
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}
export function mergeSqlUsageDocuments(
  open: SqlUsageDocument[],
  files: ProjectSqlFile[],
  aliases: Record<string, string>,
  sourceId: string | null,
  metadata: SchemaInfo | null,
): SqlUsageDocument[] {
  const documents: SqlUsageDocument[] = [];
  const paths = new Set<string>();
  for (const document of open) {
    const path = document.path ? (aliases[document.path] ?? document.path) : undefined;
    if (path && paths.has(path)) continue;
    if (path) paths.add(path);
    documents.push({
      ...document,
      path,
      sourceId: document.sourceId ?? (path ? sourceId : null),
      metadata: document.sourceId ? document.metadata : path ? metadata : document.metadata,
    });
  }
  for (const file of files)
    if (!paths.has(file.path)) {
      paths.add(file.path);
      documents.push({
        id: `file:${file.path}`,
        name: file.name,
        path: file.path,
        sourceId,
        sql: file.sql,
        metadata,
        kind: 'file',
      });
    }
  return documents;
}
export function relocateSqlUsage(
  target: SqlUsageTarget,
  previous: SqlUsageDocument,
  usage: SqlUsage,
  currentSql: string,
): SqlUsage | null {
  const current = { ...previous, sql: currentSql };
  const found = findSqlUsages(target, [current]).usages;
  if (previous.sql === currentSql)
    return (
      found.find((candidate) => candidate.from === usage.from && candidate.to === usage.to) ?? null
    );
  const oldState = EditorState.create({ doc: previous.sql });
  const line = oldState.doc.lineAt(usage.from);
  const prior = findSqlUsages(target, [previous]).usages.filter(
    (candidate) =>
      oldState.doc.lineAt(candidate.from).text === line.text && candidate.column === usage.column,
  );
  if (prior.length !== 1) return null;
  const state = EditorState.create({ doc: currentSql });
  const candidates = found.filter(
    (candidate) =>
      state.doc.lineAt(candidate.from).text === line.text && candidate.column === usage.column,
  );
  return candidates.length === 1 ? candidates[0] : null;
}

export function sqlFileTabName(name: string): string {
  return (
    [
      ...name
        .replace(/\.sql$/i, '')
        .replace(/\p{Cc}/gu, ' ')
        .trim(),
    ]
      .slice(0, 120)
      .join('') || 'SQL file'
  );
}
