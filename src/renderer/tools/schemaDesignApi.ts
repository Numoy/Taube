import { invoke } from '@tauri-apps/api/core';
import type { AppError, ConnectionConfig, Reply, StatementResult } from '../../shared/types';
import type { SchemaSnapshot } from '../../shared/schemaDesign';

export async function loadSchemaStructure(
  config: ConnectionConfig,
  schema: string,
): Promise<Reply<SchemaSnapshot>> {
  return loadComparison<SchemaSnapshot>('schema_structure', { config, schema });
}

export function loadTableRows(config: ConnectionConfig, schema: string, table: string) {
  return loadComparison<StatementResult>('table_comparison_rows', { config, schema, table });
}

async function loadComparison<T>(
  command: string,
  args: Record<string, unknown>,
): Promise<Reply<T>> {
  try {
    return {
      ok: true,
      value: await invoke<T>(command, args),
    };
  } catch (error) {
    return {
      ok: false,
      error:
        typeof error === 'object' && error !== null && 'message' in error
          ? (error as AppError)
          : {
              message:
                typeof error === 'string' ? error : 'Could not load the selected database objects.',
            },
    };
  }
}
