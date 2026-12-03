import type { ForeignKeyInfo, SchemaInfo, TableInfo } from '../../shared/types';
import { tokenWord, type ScopeRelation, type SqlScope } from './completionScope';

export interface JoinCondition {
  label: string;
  insert: string;
  detail: string;
  identity: string;
}
export interface JoinTarget {
  table: TableInfo;
  alias: string;
  condition: string;
  identity: string;
  detail: string;
}
type RenderIdentifier = (identifier: string) => string;
const tableIdentity = (schema: string, name: string) => JSON.stringify([schema, name]);
const occurrence = (relation: ScopeRelation) =>
  JSON.stringify([
    relation.table?.schema,
    relation.table?.name,
    relation.name,
    relation.from,
    relation.alias,
  ]);
function validKey(key: ForeignKeyInfo): boolean {
  return (
    key.columns.length > 0 &&
    key.columns.length === key.referencedColumns.length &&
    key.columns.every(Boolean) &&
    key.referencedColumns.every(Boolean) &&
    new Set(key.columns).size === key.columns.length &&
    new Set(key.referencedColumns).size === key.referencedColumns.length
  );
}
function projectedColumn(relation: ScopeRelation, original: string): string | null {
  const columns = relation.columns.filter((column) => column.originalName === original);
  return columns.length === 1 &&
    relation.columns.filter((column) => column.name === columns[0].name).length === 1
    ? columns[0].name
    : null;
}
function sameTable(relation: ScopeRelation, schema: string, name: string): boolean {
  return relation.table?.schema === schema && relation.table.name === name;
}
function keyCondition(
  key: ForeignKeyInfo,
  first: ScopeRelation,
  second: ScopeRelation,
  render: RenderIdentifier,
): string | null {
  if (
    !validKey(key) ||
    occurrence(first) === occurrence(second) ||
    first.name === second.name ||
    !sameTable(first, key.schema, key.table) ||
    !sameTable(second, key.referencedSchema, key.referencedTable)
  )
    return null;
  const pairs = key.columns.map((column, at) => [
    projectedColumn(first, column),
    projectedColumn(second, key.referencedColumns[at]),
  ]);
  if (pairs.some((pair) => pair.some((column) => column === null))) return null;
  return pairs
    .map(
      ([firstColumn, secondColumn]) =>
        `${render(first.name)}.${render(firstColumn!)} = ${render(second.name)}.${render(secondColumn!)}`,
    )
    .join(' AND ');
}
export function joinConditions(
  metadata: SchemaInfo | null,
  relations: ScopeRelation[],
  joined: ScopeRelation | undefined,
  renderIdentifier: RenderIdentifier,
): JoinCondition[] {
  if (!metadata || !joined?.table) return [];
  const unique = [
    ...new Map([...relations, joined].map((relation) => [occurrence(relation), relation])).values(),
  ];
  const unambiguous = unique.filter(
    (relation) => unique.filter((other) => other.name === relation.name).length === 1,
  );
  if (!unambiguous.some((relation) => occurrence(relation) === occurrence(joined))) return [];
  const candidates = new Map<string, JoinCondition>();
  for (const key of metadata.foreignKeys ?? [])
    for (const first of unambiguous)
      for (const second of unambiguous) {
        if (occurrence(first) !== occurrence(joined) && occurrence(second) !== occurrence(joined))
          continue;
        const condition = keyCondition(key, first, second, renderIdentifier);
        if (!condition) continue;
        const identity = JSON.stringify([
          'foreign-key-condition',
          key.schema,
          key.table,
          key.columns,
          key.referencedSchema,
          key.referencedTable,
          key.referencedColumns,
          occurrence(first),
          occurrence(second),
        ]);
        candidates.set(identity, {
          label: condition,
          insert: condition,
          detail: `${key.schema}.${key.table} → ${key.referencedSchema}.${key.referencedTable} · foreign key`,
          identity,
        });
      }
  return [...candidates.values()];
}
function nextAlias(table: TableInfo, occupied: Set<string>): string {
  const base =
    (
      table.name
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .match(/[a-z]+/g) ?? []
    )
      .map((part) => part[0])
      .join('') || 't';
  let alias = base,
    suffix = 2;
  while (occupied.has(alias)) alias = `${base}${suffix++}`;
  return alias;
}
export function joinTargets(
  metadata: SchemaInfo | null,
  scope: SqlScope | undefined,
  position: number,
  renderIdentifier: RenderIdentifier,
): JoinTarget[] {
  if (!metadata || !scope) return [];
  const join = scope.tokens.findLast(
    (token) => tokenWord(token) === 'join' && token.to <= position,
  );
  if (!join) return [];
  const branch =
    scope.tokens.findLast((token) => token.text === ',' && token.from < join.from)?.to ?? -Infinity;
  const local = scope.relations.filter(
    (relation) => relation.from >= branch && relation.from < join.from,
  );
  const sources = local.filter(
    (relation) =>
      !!relation.table &&
      scope.relations.filter((other) => other.from < join.from && other.name === relation.name)
        .length === 1,
  );
  const occupied = new Set(scope.ctes.keys());
  const nextJoin = scope.tokens.find(
    (token) => token.from > join.from && tokenWord(token) === 'join',
  );
  for (let current: SqlScope | undefined = scope; current; current = current.parent)
    for (const relation of current.relations) {
      if (
        current === scope &&
        relation.from >= join.to &&
        relation.from < (nextJoin?.from ?? Infinity)
      )
        continue;
      occupied.add(relation.name);
    }
  const tables = new Map(
    metadata.tables.map((table) => [tableIdentity(table.schema, table.name), table]),
  );
  const candidates = new Map<string, JoinTarget>();
  for (const key of metadata.foreignKeys ?? []) {
    if (!validKey(key)) continue;
    for (const source of sources) {
      const ends: { schema: string; name: string; referenced: boolean }[] = [];
      if (sameTable(source, key.schema, key.table))
        ends.push({ schema: key.referencedSchema, name: key.referencedTable, referenced: true });
      if (sameTable(source, key.referencedSchema, key.referencedTable))
        ends.push({ schema: key.schema, name: key.table, referenced: false });
      for (const { schema, name, referenced } of ends) {
        const table = tables.get(tableIdentity(schema, name));
        if (!table) continue;
        const alias = nextAlias(table, occupied);
        const target: ScopeRelation = {
          name: alias,
          columns: table.columns.map((column) => ({
            name: column.name,
            originalName: column.name,
            dataType: column.dataType,
          })),
          table,
          from: join.to,
          alias: true,
          kind: 'table',
        };
        const condition = referenced
          ? keyCondition(key, source, target, renderIdentifier)
          : keyCondition(key, target, source, renderIdentifier);
        if (!condition) continue;
        const identity = JSON.stringify([
          'foreign-key-target',
          schema,
          name,
          alias,
          referenced,
          key.schema,
          key.table,
          key.columns,
          key.referencedSchema,
          key.referencedTable,
          key.referencedColumns,
          occurrence(source),
        ]);
        candidates.set(identity, {
          table,
          alias,
          condition,
          identity,
          detail: `${key.schema}.${key.table} → ${key.referencedSchema}.${key.referencedTable} · foreign key`,
        });
      }
    }
  }
  return [...candidates.values()];
}
