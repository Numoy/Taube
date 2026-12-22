import { lazy } from 'react';
import { quoteIdentifier } from '../../editor/completionData';
import type { PostgresExtensionPlugin } from '../types';

function isTimestampColumn(dataType?: string | null): boolean {
  if (!dataType) return false;
  return /\b(timestamp|timestamptz|date)\b/i.test(dataType);
}

export const timescaledbExtension: PostgresExtensionPlugin = {
  id: 'timescaledb',
  pgExtensionNames: ['timescaledb'],
  label: 'TimescaleDB',
  description: 'Time-series view, time_bucket aggregations, and hypertable SQL helpers.',
  capabilities: ['Time-series view', 'time_bucket helpers', 'SQL completion'],
  matchesColumn: ({ column, gridColumn, schema }) => {
    const installed = schema?.extensions?.some((ext) => ext.name.toLowerCase() === 'timescaledb');
    if (!installed) return false;
    return isTimestampColumn(gridColumn?.dataType ?? column.dataType);
  },
  resultViews: [
    {
      id: 'timescaledb-series',
      label: 'Time Series',
      supports: (statement, schema) =>
        !!schema?.extensions?.some((ext) => ext.name.toLowerCase() === 'timescaledb') &&
        statement.columns.some((column, i) =>
          isTimestampColumn(statement.edit?.columns[i]?.dataType ?? column.dataType),
        ),
      Component: lazy(() => import('./TimescaleView')),
    },
  ],
  columnSqlActions: [
    {
      id: 'time_bucket_hour',
      label: 'Bucket by hour (time_bucket)',
      buildSql({ schema, table, column }) {
        const relation = [schema, table].map(quoteIdentifier).join('.');
        const field = quoteIdentifier(column);
        return `SELECT time_bucket('1 hour', ${field}) AS bucket,\n       count(*) AS rows\nFROM ${relation}\nWHERE ${field} >= now() - interval '7 days'\nGROUP BY 1\nORDER BY 1 DESC\nLIMIT 200;`;
      },
    },
    {
      id: 'hypertable_chunks',
      label: 'Inspect hypertable chunks',
      buildSql({ schema, table }) {
        return `SELECT chunk_schema, chunk_name, range_start, range_end, is_compressed\nFROM timescaledb_information.chunks\nWHERE hypertable_schema = '${schema.replace(/'/g, "''")}'\n  AND hypertable_name = '${table.replace(/'/g, "''")}'\nORDER BY range_start DESC\nLIMIT 100;`;
      },
    },
  ],
  completion: {
    priorityFunctions: [
      'time_bucket',
      'time_bucket_gapfill',
      'first',
      'last',
      'locf',
      'interpolate',
      'create_hypertable',
      'hypertable_size',
      'show_chunks',
    ],
  },
};
