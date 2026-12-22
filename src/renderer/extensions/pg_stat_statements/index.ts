import type { PostgresExtensionPlugin } from '../types';

export const pgStatStatementsExtension: PostgresExtensionPlugin = {
  id: 'pg_stat_statements',
  pgExtensionNames: ['pg_stat_statements'],
  label: 'pg_stat_statements',
  description:
    'Tracks execution statistics for SQL statements. Open Database Monitor → Slow Queries to inspect top queries.',
  capabilities: ['Slow query monitor', 'SQL completion'],
  matchesColumn: () => false,
  completion: {
    priorityFunctions: [
      'pg_stat_statements',
      'pg_stat_statements_reset',
      'pg_stat_statements_info',
    ],
  },
};
