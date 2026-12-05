import { useEffect } from 'react';
import { emptyGridDraft, gridDraftCount, type GridDraft } from './gridDrafts';
import { draftHistories, type EditableStatement, type GridHistory } from './gridTypes';

interface GridDraftHistoryInput {
  drafts: Map<string, GridDraft>;
  editable: EditableStatement | undefined;
  locked: boolean;
  pending: number;
  onDraftChange(token: string, draft: GridDraft | null): void;
  refresh(): void;
}

export function useGridDraftHistory({
  drafts,
  editable,
  locked,
  pending,
  onDraftChange,
  refresh,
}: GridDraftHistoryInput) {
  useEffect(() => {
    const histories = draftHistories.get(drafts);
    if (!histories) return;
    for (const token of histories.keys())
      if (!drafts.has(token) && token !== editable?.token) histories.delete(token);
  }, [drafts, editable?.token, pending]);

  function history(): GridHistory | null {
    if (!editable) return null;
    let histories = draftHistories.get(drafts);
    if (!histories) {
      histories = new Map();
      draftHistories.set(drafts, histories);
    }
    let value = histories.get(editable.token);
    if (!value) {
      value = { undo: [], redo: [] };
      histories.set(editable.token, value);
    }
    return value;
  }

  function recordEditUndo(previous: GridDraft) {
    if (!editable) return;
    const current = drafts.get(editable.token) ?? emptyGridDraft();
    if (JSON.stringify(previous) === JSON.stringify(current)) return;
    const edits = history()!;
    edits.undo.push(previous);
    if (edits.undo.length > 100) edits.undo.shift();
    edits.redo = [];
  }

  function changeDraft(next: GridDraft, record = true) {
    if (!editable) return;
    const previous = drafts.get(editable.token) ?? emptyGridDraft();
    if (record && JSON.stringify(previous) !== JSON.stringify(next)) {
      const edits = history()!;
      edits.undo.push(previous);
      if (edits.undo.length > 100) edits.undo.shift();
      edits.redo = [];
    }
    const value = gridDraftCount(next) ? next : null;
    if (value) drafts.set(editable.token, value);
    else drafts.delete(editable.token);
    onDraftChange(editable.token, value);
    refresh();
  }

  function undoRedo(redo: boolean) {
    if (locked || !editable) return;
    const edits = history()!;
    const next = (redo ? edits.redo : edits.undo).pop();
    if (!next) return;
    (redo ? edits.undo : edits.redo).push(drafts.get(editable.token) ?? emptyGridDraft());
    changeDraft(next, false);
  }

  return {
    history,
    recordEditUndo,
    changeDraft,
    undoRedo,
  };
}
