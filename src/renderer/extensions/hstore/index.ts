import { quoteIdentifier } from '../../editor/completionData';
import { lazyNamed } from '../../components/LazyDialog';
import { parseHstore } from './HstoreInspector';
import type { PostgresExtensionPlugin } from '../types';

export function isHstoreType(dataType?: string | null): boolean {
  if (!dataType) return false;
  return (
    dataType
      .trim()
      .toLowerCase()
      .replace(/^[^.]+\./, '') === 'hstore'
  );
}

export const hstoreExtension: PostgresExtensionPlugin = {
  id: 'hstore',
  pgExtensionNames: ['hstore'],
  label: 'hstore',
  description:
    'Inspect PostgreSQL hstore key-value pairs, copy as JSON, and query keys or containment.',
  capabilities: ['Key-value preview', 'Copy as JSON', 'SQL helpers'],
  matchesColumn: ({ column, gridColumn }) => isHstoreType(gridColumn?.dataType ?? column.dataType),
  formatCellSummary(raw) {
    const entries = parseHstore(raw);
    if (!entries.length && raw.trim() !== '') return null;
    const preview = entries
      .slice(0, 2)
      .map((entry) => `${entry.key}=${entry.value ?? 'NULL'}`)
      .join(', ');
    return {
      label: entries.length ? `{${entries.length}} ${preview}` : '{}',
      title: `${entries.length} hstore entr${entries.length === 1 ? 'y' : 'ies'}`,
    };
  },
  copyFormats: [
    {
      id: 'hstore-json',
      label: 'JSON Object',
      format(raw) {
        const entries = parseHstore(raw);
        return JSON.stringify(
          Object.fromEntries(entries.map((entry) => [entry.key, entry.value])),
          null,
          2,
        );
      },
    },
  ],
  InspectorPreview: lazyNamed(() => import('./HstoreInspector'), 'HstoreInspector'),
  columnSqlActions: [
    {
      id: 'has_key',
      label: 'Filter by key (?)',
      buildSql({ schema, table, column }) {
        const relation = [schema, table].map(quoteIdentifier).join('.');
        const field = quoteIdentifier(column);
        return `SELECT *, ${field} -> :key_name AS key_value\nFROM ${relation}\nWHERE ${field} ? :key_name\nLIMIT 100;`;
      },
    },
    {
      id: 'contains',
      label: 'Filter by key-value (@>)',
      buildSql({ schema, table, column }) {
        const relation = [schema, table].map(quoteIdentifier).join('.');
        const field = quoteIdentifier(column);
        return `SELECT *\nFROM ${relation}\nWHERE ${field} @> hstore(:key_name, :key_value)\nLIMIT 100;`;
      },
    },
  ],
  completion: {
    priorityFunctions: [
      'hstore',
      'akeys',
      'avals',
      'skeys',
      'svals',
      'each',
      'exist',
      'hstore_to_jsonb',
    ],
    unqualifiedTypes: ['hstore'],
  },
};
