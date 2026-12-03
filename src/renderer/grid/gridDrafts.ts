import { displayValue } from './results';
import type { GridChange, GridValue } from '../../shared/types';
export type { GridValue } from '../../shared/types';

export interface GridInsertedRow {
  id: string;
  cells: GridValue[];
}
export interface GridDraft {
  updated: Record<number, Record<number, GridValue>>;
  deleted: number[];
  inserted: GridInsertedRow[];
  nextId: number;
}
export interface GridDisplayRow {
  id: string;
  sourceIndex: number | null;
  inserted: GridInsertedRow | null;
  deleted: boolean;
}

export function emptyGridDraft(): GridDraft {
  return { updated: {}, deleted: [], inserted: [], nextId: 1 };
}

export function gridDraftCount(draft: GridDraft): number {
  const updated = Object.keys(draft.updated).length;
  const deletedWithoutUpdate = draft.deleted.filter(
    (index) => !Object.hasOwn(draft.updated, index),
  ).length;
  return updated + deletedWithoutUpdate + draft.inserted.length;
}

export function pendingGridRows(
  drafts: ReadonlyMap<string, GridDraft>,
  exceptToken?: string,
): number {
  let rows = 0;
  for (const [token, draft] of drafts) {
    if (token !== exceptToken) rows += gridDraftCount(draft);
  }
  return rows;
}

export function gridValueText(value: GridValue): string {
  return value.kind === 'value' ? value.value : value.kind.toUpperCase();
}

export function originalGridValue(value: unknown): GridValue {
  return value == null ? { kind: 'null' } : { kind: 'value', value: displayValue(value) };
}

export function gridCellValue(
  draft: GridDraft,
  row: GridDisplayRow,
  column: number,
  rows: unknown[][],
): GridValue {
  if (row.inserted) return row.inserted.cells[column];
  return (
    draft.updated[row.sourceIndex!]?.[column] ?? originalGridValue(rows[row.sourceIndex!][column])
  );
}

export function recordGridCellChange(
  changes: Record<number, GridValue>,
  column: number,
  value: GridValue,
  originalValue: unknown,
) {
  const original = originalGridValue(originalValue);
  if (
    value.kind === original.kind &&
    (value.kind !== 'value' || original.kind !== 'value' || value.value === original.value)
  )
    delete changes[column];
  else changes[column] = value;
}

export function setGridCell(
  draft: GridDraft,
  row: GridDisplayRow,
  column: number,
  value: GridValue,
  rows: unknown[][],
): GridDraft {
  if (row.deleted) return draft;
  if (row.inserted)
    return {
      ...draft,
      inserted: draft.inserted.map((item) =>
        item.id === row.id
          ? { ...item, cells: item.cells.map((cell, index) => (index === column ? value : cell)) }
          : item,
      ),
    };
  const index = row.sourceIndex!;
  const updated = { ...draft.updated };
  const changes = { ...updated[index] };
  recordGridCellChange(changes, column, value, rows[index][column]);
  if (Object.keys(changes).length) updated[index] = changes;
  else delete updated[index];
  return { ...draft, updated };
}

export function addGridRow(draft: GridDraft, columns: number): GridDraft {
  return {
    ...draft,
    nextId: draft.nextId + 1,
    inserted: [
      ...draft.inserted,
      {
        id: `new-${draft.nextId}`,
        cells: Array.from({ length: columns }, () => ({ kind: 'default' as const })),
      },
    ],
  };
}

export function deleteGridRows(draft: GridDraft, ids: Set<string>): GridDraft {
  const deleted = new Set(draft.deleted);
  for (const id of ids) if (id.startsWith('row-')) deleted.add(Number(id.slice(4)));
  return {
    ...draft,
    deleted: [...deleted].sort((left, right) => left - right),
    inserted: draft.inserted.filter((row) => !ids.has(row.id)),
  };
}

export function revertGridRows(draft: GridDraft, ids: Set<string>): GridDraft {
  const updated = { ...draft.updated };
  for (const id of ids) if (id.startsWith('row-')) delete updated[Number(id.slice(4))];
  return {
    ...draft,
    updated,
    deleted: draft.deleted.filter((index) => !ids.has(`row-${index}`)),
    inserted: draft.inserted.filter((row) => !ids.has(row.id)),
  };
}

export function gridDisplayRows(rows: unknown[][], draft: GridDraft): GridDisplayRow[] {
  return [
    ...rows.map((_, sourceIndex) => ({
      id: `row-${sourceIndex}`,
      sourceIndex,
      inserted: null,
      deleted: draft.deleted.includes(sourceIndex),
    })),
    ...draft.inserted.map((inserted) => ({
      id: inserted.id,
      sourceIndex: null,
      inserted,
      deleted: false,
    })),
  ];
}

export function gridChanges(draft: GridDraft): GridChange[] {
  const changes: GridChange[] = draft.deleted.map((row) => ({ kind: 'delete', row }));
  for (const [index, columns] of Object.entries(draft.updated)) {
    const row = Number(index);
    if (!draft.deleted.includes(row))
      changes.push({
        kind: 'update',
        row,
        values: Object.entries(columns).map(([column, value]) => ({
          column: Number(column),
          value,
        })),
      });
  }
  for (const row of draft.inserted)
    changes.push({
      kind: 'insert',
      values: row.cells.flatMap((value, column) =>
        value.kind === 'default' ? [] : [{ column, value }],
      ),
    });
  return changes;
}
