import { PostgreSQL, type SQLConfig, type SQLNamespace } from '@codemirror/lang-sql';
import { indexSchema } from './completionScope';
import type { SchemaInfo, TableInfo } from '../../shared/types';

export function quoteIdentifier(value: string): string {
  return '"' + value.replaceAll('"', '""') + '"';
}

function namespaceKey(value: string): string {
  return value.replaceAll('.', '\\.');
}

function tableNamespace(table: TableInfo): SQLNamespace {
  return {
    self: {
      label: table.name,
      type: 'class',
      detail: `${table.schema} / ${table.kind}`,
      apply: quoteIdentifier(table.name),
    },
    children: table.columns.map((column) => ({
      label: column.name,
      type: 'property',
      detail: column.dataType,
      apply: quoteIdentifier(column.name),
    })),
  };
}

export function buildSqlConfig(metadata: SchemaInfo | null): SQLConfig {
  const schema: Record<string, SQLNamespace> = Object.create(null);
  if (metadata) {
    const bySchema = indexSchema(metadata).tablesBySchema;
    for (const name of metadata.schemas) {
      const children: Record<string, SQLNamespace> = Object.create(null);
      for (const table of bySchema.get(name) ?? [])
        children[namespaceKey(table.name)] = tableNamespace(table);
      schema[namespaceKey(name)] = {
        self: { label: name, type: 'namespace', apply: quoteIdentifier(name) },
        children,
      };
    }
    for (const name of metadata.searchPath) {
      for (const table of bySchema.get(name) ?? []) {
        const key = namespaceKey(table.name);
        if (!(key in schema)) schema[key] = tableNamespace(table);
      }
    }
  }
  return { dialect: PostgreSQL, schema, upperCaseKeywords: true };
}

const reservedIdentifiers = new Set(
  'all analyse analyze and any array as asc asymmetric authorization binary both case cast check collate collation column concurrently constraint create cross current_catalog current_date current_role current_schema current_time current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign freeze from full grant group having ilike in initially inner intersect into is isnull join lateral leading left like limit localtime localtimestamp natural not notnull null offset on only or order outer overlaps placing primary references returning right select session_user similar some symmetric table tablesample then to trailing true union unique user using variadic verbose when where window with'.split(
    ' ',
  ),
);

export function identifierSql(name: string): string {
  return /^[a-z_][a-z_0-9$]*$/.test(name) && !reservedIdentifiers.has(name)
    ? name
    : quoteIdentifier(name);
}

export const keywords: Record<string, string[]> = {
  start: [
    'SELECT',
    'WITH',
    'INSERT INTO',
    'UPDATE',
    'DELETE FROM',
    'CALL',
    'EXPLAIN',
    'SHOW',
    'CREATE',
    'ALTER',
    'DROP',
    'GRANT',
    'REVOKE',
    'BEGIN',
    'START TRANSACTION',
    'COMMIT',
    'ROLLBACK',
    'SAVEPOINT',
    'RELEASE SAVEPOINT',
    'SET',
    'RESET',
    'TRUNCATE',
    'VACUUM',
    'ANALYZE',
    'COMMENT',
    'COPY',
    'DO',
    'PREPARE',
    'EXECUTE',
    'DEALLOCATE',
    'REFRESH MATERIALIZED VIEW',
  ],
  select: ['DISTINCT', 'CASE', 'CAST', 'NULL', 'FROM', 'AS'],
  from: ['WHERE', 'JOIN', 'LEFT JOIN', 'INNER JOIN', 'CROSS JOIN', 'GROUP BY', 'ORDER BY', 'LIMIT'],
  join: ['ON', 'USING'],
  on: ['AND', 'OR', 'IS NULL', 'IS NOT NULL', 'EXISTS', 'JOIN', 'WHERE'],
  using: [],
  where: [
    'AND',
    'OR',
    'NOT',
    'IN',
    'EXISTS',
    'IS NULL',
    'IS NOT NULL',
    'BETWEEN',
    'LIKE',
    'ILIKE',
    'GROUP BY',
    'ORDER BY',
    'LIMIT',
  ],
  having: ['AND', 'OR', 'IS NULL', 'ORDER BY'],
  group: ['BY', 'HAVING', 'ORDER BY'],
  order: ['BY', 'ASC', 'DESC', 'NULLS FIRST', 'NULLS LAST', 'LIMIT'],
  limit: ['OFFSET', 'ALL'],
  offset: ['FETCH FIRST'],
  update: ['SET'],
  set: ['DEFAULT', 'NULL', 'WHERE', 'RETURNING'],
  values: ['DEFAULT', 'NULL', 'ON CONFLICT', 'RETURNING'],
  returning: ['NULL', 'AS'],
  into: ['VALUES', 'SELECT', 'DEFAULT VALUES'],
};

export const offlineFunctions = [
  ['count', 'expression', 'bigint'],
  ['sum', 'expression', 'numeric'],
  ['avg', 'expression', 'numeric'],
  ['min', 'expression', 'value type'],
  ['max', 'expression', 'value type'],
  ['lower', 'text', 'text'],
  ['upper', 'text', 'text'],
  ['length', 'text', 'integer'],
  ['now', '', 'timestamp with time zone'],
  ['round', 'numeric', 'numeric'],
  ['abs', 'numeric', 'numeric'],
  ['coalesce', 'value, …', 'value type'],
  ['nullif', 'value1, value2', 'value type'],
  ['substring', 'text, start, count', 'text'],
  ['trim', 'text', 'text'],
];
