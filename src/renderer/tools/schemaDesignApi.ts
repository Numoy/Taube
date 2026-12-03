import { invoke } from '@tauri-apps/api/core';
import type { AppError, ConnectionConfig, Reply } from '../../shared/types';
import type { SchemaSnapshot } from '../../shared/schemaDesign';

export async function loadSchemaStructure(
  config: ConnectionConfig,
  schema: string,
): Promise<Reply<SchemaSnapshot>> {
  try {
    return {
      ok: true,
      value: await invoke<SchemaSnapshot>('schema_structure', { config, schema }),
    };
  } catch (error) {
    return {
      ok: false,
      error:
        typeof error === 'object' && error !== null && 'message' in error
          ? (error as AppError)
          : { message: typeof error === 'string' ? error : 'Could not load the schema structure.' },
    };
  }
}
