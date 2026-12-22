import { quoteIdentifier } from '../../editor/completionData';
import { lazyNamed } from '../../components/LazyDialog';
import type { PostgresExtensionPlugin } from '../types';

export function isLtreeType(dataType?: string | null): boolean {
  if (!dataType) return false;
  const normalized = dataType
    .trim()
    .toLowerCase()
    .replace(/^[^.]+\./, '');
  return normalized === 'ltree' || normalized === 'lquery' || normalized === 'ltxtquery';
}

export const ltreeExtension: PostgresExtensionPlugin = {
  id: 'ltree',
  pgExtensionNames: ['ltree'],
  label: 'ltree',
  description: 'Inspect hierarchical label paths and prepare ancestor or descendant SQL queries.',
  capabilities: ['Path preview', 'SQL helpers', 'SQL completion'],
  matchesColumn: ({ column, gridColumn }) => isLtreeType(gridColumn?.dataType ?? column.dataType),
  formatCellSummary(raw) {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parts = trimmed.split('.');
    return {
      label:
        parts.length > 3
          ? `${parts[0]} › … › ${parts[parts.length - 1]} (${parts.length})`
          : parts.join(' › '),
      title: `${parts.length} level${parts.length === 1 ? '' : 's'}: ${trimmed}`,
    };
  },
  InspectorPreview: lazyNamed(() => import('./LtreeInspector'), 'LtreeInspector'),
  columnSqlActions: [
    {
      id: 'descendants',
      label: 'Find descendants (<@)',
      buildSql({ schema, table, column }) {
        const relation = [schema, table].map(quoteIdentifier).join('.');
        const field = quoteIdentifier(column);
        return `SELECT *\nFROM ${relation}\nWHERE ${field} <@ :parent_path::ltree\nORDER BY ${field}\nLIMIT 100;`;
      },
    },
    {
      id: 'ancestors',
      label: 'Find ancestors (@>)',
      buildSql({ schema, table, column }) {
        const relation = [schema, table].map(quoteIdentifier).join('.');
        const field = quoteIdentifier(column);
        return `SELECT *\nFROM ${relation}\nWHERE ${field} @> :child_path::ltree\nORDER BY nlevel(${field});`;
      },
    },
    {
      id: 'lquery_match',
      label: 'Match lquery pattern (~)',
      buildSql({ schema, table, column }) {
        const relation = [schema, table].map(quoteIdentifier).join('.');
        const field = quoteIdentifier(column);
        return `SELECT *\nFROM ${relation}\nWHERE ${field} ~ :pattern::lquery\nLIMIT 100;`;
      },
    },
  ],
  completion: {
    priorityFunctions: [
      'nlevel',
      'subltree',
      'subpath',
      'lca',
      'index',
      'text2ltree',
      'ltree2text',
    ],
    unqualifiedTypes: ['ltree', 'lquery', 'ltxtquery'],
  },
};
