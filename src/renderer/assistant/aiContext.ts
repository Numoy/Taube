import { EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import type { AiInlineRequest, AiSchemaContext } from '../../shared/ai';
import type { SchemaInfo, TableInfo } from '../../shared/types';
import { analyzeSqlScopes, indexSchema } from '../editor/completionScope';
import { sqlDocumentAnalysis } from '../editor/sqlAnalysis';
import { catalogTableKey, tableDetailsLoaded } from '../explorer/catalogCache';

const encoder = new TextEncoder();
const byteLength = (value: string) => encoder.encode(value).length;
const words = (value: string) => value.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];

function textWindow(value: string, bytes: number, tail = false): string {
  let result = '',
    length = 0;
  const characters = [...value];
  if (tail) characters.reverse();
  for (const character of characters) {
    length += byteLength(character);
    if (length > bytes) break;
    result = tail ? character + result : result + character;
  }
  return result;
}

export function aiSchemaContext(
  text: string,
  schema: SchemaInfo | null,
  connectionId: string | null,
  prompt = '',
  limits = { columns: 160, bytes: 16_000 },
): AiSchemaContext {
  const empty: AiSchemaContext = {
    tables: [],
    foreignKeys: [],
    searchPath: schema?.searchPath ?? [],
    connectionId,
  };
  if (!schema || schema.catalog?.stale) return empty;
  const state = EditorState.create({
    doc: textWindow(text, 48_000),
    extensions: [sql({ dialect: PostgreSQL })],
  });
  const index = indexSchema(schema);
  const referenced = sqlDocumentAnalysis(state).statements.flatMap((statement) =>
    analyzeSqlScopes(state, Math.min(statement.to, statement.from + 1), index).scopes.flatMap(
      (scope) => scope.relations.flatMap((relation) => (relation.table ? [relation.table] : [])),
    ),
  );
  const promptWords = new Set(words(prompt));
  const promptParts = new Set([...promptWords].flatMap((word) => word.split('_')));
  const named = schema.tables.filter((table) => {
    const name = table.name.toLocaleLowerCase();
    const parts = words(name.replaceAll('_', ' '));
    return (
      promptWords.has(name) ||
      (parts.length > 0 &&
        parts.every(
          (part) =>
            promptParts.has(part) ||
            (part.length > 3 && part.endsWith('s') && promptParts.has(part.slice(0, -1))),
        ))
    );
  });
  const candidates = [...referenced, ...named];
  const keys = new Set(candidates.map(catalogTableKey));
  const known = new Map(schema.tables.map((table) => [catalogTableKey(table), table]));
  for (const key of schema.foreignKeys ?? []) {
    const owner = catalogTableKey({ schema: key.schema, name: key.table });
    const target = catalogTableKey({ schema: key.referencedSchema, name: key.referencedTable });
    if (keys.has(owner) || keys.has(target))
      for (const identity of [owner, target]) {
        const table = known.get(identity);
        if (table) candidates.push(table);
      }
  }
  if (!candidates.length)
    candidates.push(
      ...schema.tables
        .filter((table) => schema.searchPath.includes(table.schema))
        .sort(
          (a, b) =>
            schema.searchPath.indexOf(a.schema) - schema.searchPath.indexOf(b.schema) ||
            a.name.localeCompare(b.name),
        ),
    );
  const tables: TableInfo[] = [];
  const added = new Set<string>();
  let columns = 0;
  for (const table of candidates) {
    const key = catalogTableKey(table);
    if (
      added.has(key) ||
      !tableDetailsLoaded(schema, table) ||
      !table.columns.length ||
      columns + table.columns.length > limits.columns ||
      byteLength(JSON.stringify({ ...empty, tables: [...tables, table] })) > limits.bytes
    )
      continue;
    added.add(key);
    tables.push(table);
    columns += table.columns.length;
    if (tables.length === 8) break;
  }
  const context = { ...empty, tables };
  for (const key of schema.foreignKeys ?? []) {
    const owner = known.get(catalogTableKey({ schema: key.schema, name: key.table }));
    const target = known.get(
      catalogTableKey({ schema: key.referencedSchema, name: key.referencedTable }),
    );
    if (
      !owner ||
      !target ||
      !added.has(catalogTableKey(owner)) ||
      !added.has(catalogTableKey(target)) ||
      !key.columns.length ||
      key.columns.length !== key.referencedColumns.length ||
      !key.columns.every((name) => owner.columns.some((column) => column.name === name)) ||
      !key.referencedColumns.every((name) => target.columns.some((column) => column.name === name))
    )
      continue;
    if (
      context.foreignKeys.length === 64 ||
      byteLength(JSON.stringify({ ...context, foreignKeys: [...context.foreignKeys, key] })) >
        limits.bytes
    )
      continue;
    context.foreignKeys.push(key);
  }
  return context;
}

export function aiInlineRequest(
  document: string,
  caret: number,
  schema: SchemaInfo | null,
  connectionId: string | null,
): AiInlineRequest | null {
  if (
    !Number.isSafeInteger(caret) ||
    caret < 0 ||
    caret > document.length ||
    document.length > 100_000 ||
    (caret > 0 &&
      caret < document.length &&
      /[\uD800-\uDBFF]/.test(document[caret - 1]) &&
      /[\uDC00-\uDFFF]/.test(document[caret]))
  )
    return null;
  const prefix = textWindow(document.slice(0, caret), 4_000, true);
  const suffix = textWindow(document.slice(caret), 1_000);
  if (!prefix.trim()) return null;
  const state = EditorState.create({ doc: document, extensions: [sql({ dialect: PostgreSQL })] });
  const statements = sqlDocumentAnalysis(state).statements;
  const current =
    statements.find((statement) => statement.from <= caret && statement.to >= caret) ??
    statements.findLast(
      (statement) => statement.to <= caret && !document.slice(statement.to, caret).trim(),
    );
  const context = current ? document.slice(current.from, Math.min(current.to, caret + 2_000)) : '';
  return {
    ...aiSchemaContext(context, schema, connectionId, '', { columns: 80, bytes: 6_000 }),
    prefix,
    suffix,
  };
}
