import { lazy } from 'react';
import { quoteIdentifier } from '../../editor/completionData';
import type { ExtensionColumnSqlAction, PostgresExtensionPlugin } from '../types';
import { compactNumber, isVectorType, parseEmbedding } from './vector';
import { lazyNamed } from '../../components/LazyDialog';

function nearest(id: string, label: string, operator: string): ExtensionColumnSqlAction {
  return {
    id,
    label,
    buildSql({ schema, table, column, extensionSchema }) {
      const relation = [schema, table].map(quoteIdentifier).join('.');
      const field = 'item.' + quoteIdentifier(column);
      const op = extensionSchema
        ? `OPERATOR(${quoteIdentifier(extensionSchema)}.${operator})`
        : operator;
      const distance = `${field} ${op} :query_vector`;
      return `SELECT item.*, ${distance} AS ${id}\nFROM ${relation} AS item\nWHERE ${field} IS NOT NULL\nORDER BY ${distance}\nLIMIT 20;`;
    },
  };
}

export const pgvectorExtension: PostgresExtensionPlugin = {
  id: 'pgvector',
  pgExtensionNames: ['vector'],
  label: 'pgvector',
  description:
    'Inspect embeddings in the record inspector. Choose Neighbors to compare the displayed rows or use Explorer to search the full table.',
  capabilities: ['Vector preview', 'Nearest neighbors', 'SQL helpers'],
  matchesColumn: ({ column, gridColumn }) => isVectorType(gridColumn?.dataType ?? column.dataType),
  formatCellSummary(raw) {
    const parsed = parseEmbedding(raw);
    if (!parsed) return null;
    return {
      label: `${parsed.dimensions}D · norm ${compactNumber(parsed.norm)}`,
      title: `${parsed.dimensions} dimensions · ${parsed.values.length} nonzero · L2 norm ${compactNumber(parsed.norm)}`,
    };
  },
  InspectorPreview: lazyNamed(() => import('./VectorInspector'), 'VectorInspector'),
  resultViews: [
    {
      id: 'pgvector-neighbors',
      label: 'Neighbors',
      supports: (statement) =>
        statement.columns.some((column, i) =>
          isVectorType(statement.edit?.columns[i]?.dataType ?? column.dataType),
        ),
      Component: lazy(() => import('./VectorNeighbors')),
    },
  ],
  columnSqlActions: [
    nearest('cosine_distance', 'Nearest by cosine distance', '<=>'),
    nearest('l2_distance', 'Nearest by Euclidean distance', '<->'),
    nearest('negative_inner_product', 'Highest inner product', '<#>'),
  ],
  completion: {
    priorityFunctions: [
      'cosine_distance',
      'inner_product',
      'l2_distance',
      'l2_norm',
      'l2_normalize',
      'vector_dims',
      'vector_norm',
    ],
    unqualifiedTypes: ['vector', 'halfvec', 'sparsevec'],
  },
};
