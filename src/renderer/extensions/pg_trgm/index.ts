import { quoteIdentifier } from '../../editor/completionData';
import type { PostgresExtensionPlugin } from '../types';

function isTextColumn(dataType?: string | null): boolean {
  if (!dataType) return false;
  const normalized = dataType.trim().toLowerCase();
  return /^(text|character varying|varchar|character|char|citext)\b/.test(normalized);
}

export const pgTrgmExtension: PostgresExtensionPlugin = {
  id: 'pg_trgm',
  pgExtensionNames: ['pg_trgm'],
  label: 'pg_trgm',
  description: 'Fuzzy trigram search helpers and similarity completion for text columns.',
  capabilities: ['Similarity SQL helpers', 'SQL completion'],
  matchesColumn: ({ column, gridColumn, schema }) => {
    const installed = schema?.extensions?.some((ext) => ext.name.toLowerCase() === 'pg_trgm');
    if (!installed) return false;
    return isTextColumn(gridColumn?.dataType ?? column.dataType);
  },
  columnSqlActions: [
    {
      id: 'trgm_similar',
      label: 'Rank by trigram similarity',
      buildSql({ schema, table, column }) {
        const relation = [schema, table].map(quoteIdentifier).join('.');
        const field = quoteIdentifier(column);
        return `SELECT *, similarity(${field}, :search_term) AS sim\nFROM ${relation}\nWHERE ${field} % :search_term\nORDER BY ${field} <-> :search_term\nLIMIT 50;`;
      },
    },
    {
      id: 'trgm_word',
      label: 'Word similarity match',
      buildSql({ schema, table, column }) {
        const relation = [schema, table].map(quoteIdentifier).join('.');
        const field = quoteIdentifier(column);
        return `SELECT *, word_similarity(:search_term, ${field}) AS word_sim\nFROM ${relation}\nWHERE :search_term <% ${field}\nORDER BY word_sim DESC\nLIMIT 50;`;
      },
    },
  ],
  completion: {
    priorityFunctions: [
      'similarity',
      'word_similarity',
      'strict_word_similarity',
      'show_trgm',
      'set_limit',
    ],
  },
};
