import type { GridChange } from './types';

export interface RecoveredGridEdits {
  id: string;
  sql: string;
  schema: string;
  table: string;
  columns: string[];
  originals: Record<number, unknown[]>;
  changes: GridChange[];
}
