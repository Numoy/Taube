import { EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import type { CatalogLoadRequest, SchemaInfo, TableInfo } from '../../shared/types';
import { analyzeSqlScopes, indexSchema } from '../editor/completionScope';
import { sqlDocumentAnalysis } from '../editor/sqlAnalysis';

export const catalogTableKey = (table: Pick<TableInfo, 'schema' | 'name'>) =>
  JSON.stringify([table.schema, table.name]);
export const tableDetailsLoaded = (schema: SchemaInfo, table: Pick<TableInfo, 'schema' | 'name'>) =>
  !schema.catalog ||
  schema.catalog.complete ||
  schema.catalog.loadedTables.includes(catalogTableKey(table));
export const schemaDetailsLoaded = (schema: SchemaInfo, name: string) =>
  !schema.catalog || schema.catalog.complete || schema.catalog.loadedSchemas.includes(name);

export function staleCatalog(schema: SchemaInfo): SchemaInfo {
  return {
    ...schema,
    catalog: {
      complete: schema.catalog?.complete ?? true,
      loadedTables: schema.catalog?.loadedTables ?? [],
      loadedSchemas: schema.catalog?.loadedSchemas ?? [],
      stale: true,
    },
  };
}

export function missingCatalogDetails(
  schema: SchemaInfo,
  tables: Pick<TableInfo, 'schema' | 'name'>[],
  schemas: string[] = [],
): CatalogLoadRequest | null {
  if (!schema.catalog || schema.catalog.complete) return null;
  const missingTables = [
    ...new Map(
      tables
        .filter((table) => !tableDetailsLoaded(schema, table))
        .map((table) => [catalogTableKey(table), { schema: table.schema, name: table.name }]),
    ).values(),
  ].slice(0, 32);
  const missingSchemas = [
    ...new Set(schemas.filter((name) => !schemaDetailsLoaded(schema, name))),
  ].slice(0, 16);
  return missingTables.length || missingSchemas.length
    ? { mode: 'details', tables: missingTables, schemas: missingSchemas }
    : null;
}

export function mergeCatalogDetails(current: SchemaInfo, details: SchemaInfo): SchemaInfo {
  if (!details.catalog || details.catalog.complete) return details;
  const updated = new Set(details.catalog.loadedTables);
  const schemas = new Set(details.catalog.loadedSchemas);
  const replaced = new Map(details.tables.map((table) => [catalogTableKey(table), table]));
  const tables = current.tables
    .filter((table) => !updated.has(catalogTableKey(table)) || replaced.has(catalogTableKey(table)))
    .map((table) => replaced.get(catalogTableKey(table)) ?? table);
  for (const table of details.tables)
    if (!tables.some((existing) => catalogTableKey(existing) === catalogTableKey(table)))
      tables.push(table);
  return {
    ...current,
    tables,
    routines: [
      ...current.routines.filter((routine) => !schemas.has(routine.schema)),
      ...details.routines,
    ],
    types: [
      ...(current.types ?? []).filter((type) => !schemas.has(type.schema)),
      ...(details.types ?? []),
    ],
    foreignKeys: [
      ...(current.foreignKeys ?? []).filter(
        (key) => !updated.has(catalogTableKey({ schema: key.schema, name: key.table })),
      ),
      ...(details.foreignKeys ?? []),
    ],
    extensions: details.extensions?.length ? details.extensions : (current.extensions ?? []),
    sequences: [
      ...(current.sequences ?? []).filter((seq) => !schemas.has(seq.schema)),
      ...(details.sequences ?? []),
    ],
    roles: details.roles?.length ? details.roles : (current.roles ?? []),
    publications: details.publications?.length
      ? details.publications
      : (current.publications ?? []),
    catalog: {
      complete: current.catalog?.complete ?? true,
      loadedTables: [...new Set([...(current.catalog?.loadedTables ?? []), ...updated])],
      loadedSchemas: [...new Set([...(current.catalog?.loadedSchemas ?? []), ...schemas])],
      stale: current.catalog?.stale,
    },
  };
}

export function catalogForSql(text: string, schema: SchemaInfo): CatalogLoadRequest | null {
  if (!schema.catalog || schema.catalog.complete || text.length > 1_000_000) return null;
  const state = EditorState.create({ doc: text, extensions: [sql({ dialect: PostgreSQL })] });
  const index = indexSchema(schema);
  const tables = sqlDocumentAnalysis(state).statements.flatMap((statement) =>
    analyzeSqlScopes(state, Math.min(statement.to, statement.from + 1), index).scopes.flatMap(
      (scope) => scope.relations.flatMap((relation) => (relation.table ? [relation.table] : [])),
    ),
  );
  const extensionSchemas = (schema.extensions ?? []).map((extension) => extension.schema);
  return missingCatalogDetails(schema, tables, [
    ...schema.searchPath,
    'pg_catalog',
    ...extensionSchemas,
  ]);
}

export class CatalogRequestQueue {
  private revision = 0;
  private tasks = new Map<string, Promise<void>>();
  private lanes = new Map<string, Promise<void>>();

  clear() {
    this.revision++;
    this.tasks.clear();
    this.lanes.clear();
  }

  enqueue(
    source: string,
    target: string,
    request: CatalogLoadRequest,
    load: (isCurrent: () => boolean) => Promise<void>,
  ): Promise<void> {
    const lane = JSON.stringify([source, target]);
    const key = JSON.stringify([source, target, request]);
    const pending = this.tasks.get(key);
    if (pending) return pending;
    const revision = this.revision;
    const current = () => revision === this.revision && this.tasks.get(key) === operation;
    const operation = (this.lanes.get(lane) ?? Promise.resolve()).then(async () => {
      if (current()) await load(current);
    });
    const settled = operation
      .catch(() => {})
      .finally(() => {
        if (current()) this.tasks.delete(key);
        if (this.lanes.get(lane) === settled) this.lanes.delete(lane);
      });
    this.tasks.set(key, operation);
    this.lanes.set(lane, settled);
    return operation;
  }
}
