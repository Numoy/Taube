import type { StatementResult } from '../../shared/types';
import type { RecoveredGridEdits } from '../../shared/recovery';
import { gridChanges, type GridDraft } from './gridDrafts';

export function recoverGridEdits(
  result: StatementResult,
  draft: GridDraft,
  sql: string,
): RecoveredGridEdits | null {
  if (!result.edit) return null;
  const changes = gridChanges(draft);
  if (!changes.length) return null;
  const rows = [
    ...new Set(changes.flatMap((change) => (change.kind === 'insert' ? [] : [change.row]))),
  ];
  return {
    id: result.edit.resultId,
    sql,
    schema: result.edit.schema,
    table: result.edit.table,
    columns: result.columns.map((column) => column.name),
    originals: Object.fromEntries(rows.map((row) => [row, result.rows[row]])),
    changes,
  };
}
