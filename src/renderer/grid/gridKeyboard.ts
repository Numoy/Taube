import type { Dispatch, KeyboardEvent, MutableRefObject, SetStateAction } from 'react';
import type { GridDisplayRow, GridValue } from './gridDrafts';
import type { CellAddress, CellEditor } from './gridTypes';

interface GridKeyboardContext {
  modalOpen: boolean;
  searchInput: HTMLInputElement | null;
  viewedValue: string | null;
  cell: CellAddress | null;
  inspectorOpen: boolean;
  locked: boolean | undefined;
  pending: number;
  hasPendingDrafts?: boolean;
  transactionState: string;
  selectionMode: 'cells' | 'rows' | 'column';
  editor: CellEditor | null;
  selectedRow: GridDisplayRow | null | undefined;
  visibleColumns: number[];
  rows: GridDisplayRow[];
  viewportHeight: number;
  rowHeight: number;
  cells: Map<string, HTMLTableCellElement>;
  selectionAnchorRef: MutableRefObject<string | null>;
  closeViewedValue(): void;
  focusAddress(address: CellAddress): void;
  openInspector(): void;
  closeInspector(): void;
  onAction(kind: 'submit' | 'commit' | 'rollback'): void;
  addRow(): void;
  revertSelection(): void;
  undoRedo(redo: boolean): void;
  changeSelectedCells(value: GridValue): void;
  cloneRows(): void;
  setContext(menu: { x: number; y: number } | null): void;
  finishEditor(cancel?: boolean): boolean | undefined;
  moveCell(
    horizontal: number,
    vertical: number,
    editing?: boolean,
    extend?: boolean,
    wrap?: boolean,
  ): void;
  selectAllCells(): void;
  selectCells(address: CellAddress, extend?: boolean): void;
  startEdit(row: GridDisplayRow, column: number): void;
  setSelectionMode: Dispatch<SetStateAction<'cells' | 'rows' | 'column'>>;
  setColumnSelection: Dispatch<SetStateAction<number | null>>;
  setCellAnchor: Dispatch<SetStateAction<CellAddress | null>>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  deleteRows(): void;
}

export function handleGridKeyDown(event: KeyboardEvent, ctx: GridKeyboardContext) {
  if (ctx.modalOpen) return;
  if (event.target === ctx.searchInput) return;
  if (ctx.viewedValue !== null) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      ctx.closeViewedValue();
      if (ctx.cell) ctx.focusAddress(ctx.cell);
    }
    return;
  }
  const primary = /Mac|iPhone|iPad/.test(navigator.platform) ? event.metaKey : event.ctrlKey;
  const key = event.code.startsWith('Key')
    ? event.code.slice(3).toLowerCase()
    : event.key.toLowerCase();
  if (primary && event.altKey && !event.shiftKey && key === 'i') {
    event.preventDefault();
    event.stopPropagation();
    if (ctx.inspectorOpen) ctx.closeInspector();
    else ctx.openInspector();
    return;
  }
  if (primary && event.altKey && event.shiftKey && event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
    if (!ctx.locked && (ctx.transactionState !== 'idle' || ctx.pending || ctx.hasPendingDrafts))
      ctx.onAction('commit');
    return;
  }
  if (
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.key === 'Enter' &&
    /Mac|iPhone|iPad/.test(navigator.platform)
  ) {
    event.preventDefault();
    event.stopPropagation();
    ctx.addRow();
    return;
  }
  if (primary && !event.altKey && !event.shiftKey && event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
    if (ctx.pending && !ctx.locked) ctx.onAction('submit');
    return;
  }
  if (ctx.editor) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      ctx.finishEditor(true);
    }
    if (event.target instanceof HTMLSelectElement && event.key === 'Enter') return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      ctx.finishEditor();
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      if (ctx.finishEditor()) ctx.moveCell(event.shiftKey ? -1 : 1, 0, true, false, true);
    }
    return;
  }
  if (primary && event.altKey && key === 'z') {
    event.preventDefault();
    event.stopPropagation();
    ctx.revertSelection();
    return;
  }
  if (
    primary &&
    !event.altKey &&
    event.key.toLowerCase() === 'z' &&
    event.target !== ctx.searchInput
  ) {
    event.preventDefault();
    event.stopPropagation();
    ctx.undoRedo(event.shiftKey);
    return;
  }
  if (primary && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    event.stopPropagation();
    ctx.searchInput?.focus();
    ctx.searchInput?.select();
    return;
  }
  if (primary && event.altKey && (key === 'n' || key === 'd')) {
    event.preventDefault();
    event.stopPropagation();
    if (key === 'n') ctx.changeSelectedCells({ kind: 'null' });
    if (key === 'd') ctx.changeSelectedCells({ kind: 'default' });
    return;
  }
  if (
    !(event.target instanceof HTMLInputElement) &&
    primary &&
    !event.altKey &&
    !event.shiftKey &&
    ['n', 'd'].includes(key)
  ) {
    event.preventDefault();
    event.stopPropagation();
    if (key === 'n') ctx.addRow();
    else ctx.cloneRows();
    return;
  }
  if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && ctx.cell) {
    const element = ctx.cells.get(`${ctx.cell.row}:${ctx.cell.column}`);
    if (element) {
      event.preventDefault();
      event.stopPropagation();
      const rect = element.getBoundingClientRect();
      ctx.setContext({ x: rect.left, y: rect.bottom });
    }
    return;
  }
  if (
    event.target instanceof HTMLInputElement ||
    event.target instanceof HTMLButtonElement ||
    event.target instanceof HTMLSelectElement
  )
    return;
  if (
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    (event.key === 'Tab' || (!event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)))
  )
    return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
    event.preventDefault();
    event.stopPropagation();
    ctx.selectAllCells();
  } else if (event.key === 'Tab') {
    event.preventDefault();
    event.stopPropagation();
    ctx.moveCell(event.shiftKey ? -1 : 1, 0, false, false, true);
  } else if (event.key === 'Home' || event.key === 'End') {
    if (!ctx.cell) return;
    event.preventDefault();
    event.stopPropagation();
    const column = event.key === 'Home' ? ctx.visibleColumns[0] : ctx.visibleColumns.at(-1)!;
    const row =
      event.ctrlKey || event.metaKey
        ? (event.key === 'Home' ? ctx.rows[0] : ctx.rows.at(-1))?.id
        : ctx.cell.row;
    if (row) ctx.selectCells({ row, column }, event.shiftKey);
  } else if (event.key === 'PageUp' || event.key === 'PageDown') {
    event.preventDefault();
    event.stopPropagation();
    ctx.moveCell(
      0,
      Math.max(1, Math.floor(ctx.viewportHeight / ctx.rowHeight) - 1) *
        (event.key === 'PageUp' ? -1 : 1),
      false,
      event.shiftKey,
    );
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (ctx.cell) ctx.selectCells(ctx.cell);
  } else if (event.key === 'F2' || event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
    if (ctx.cell && ctx.selectedRow) ctx.startEdit(ctx.selectedRow, ctx.cell.column);
  } else if (event.shiftKey && !event.altKey && !primary && event.code === 'Space' && ctx.cell) {
    event.preventDefault();
    event.stopPropagation();
    ctx.setSelectionMode('rows');
    ctx.setColumnSelection(null);
    ctx.setCellAnchor(null);
    ctx.setSelected(new Set([ctx.cell.row]));
    ctx.selectionAnchorRef.current = ctx.cell.row;
  } else if (event.altKey && !primary && !event.shiftKey && event.key === 'ArrowUp' && ctx.cell) {
    event.preventDefault();
    event.stopPropagation();
    ctx.setSelectionMode('column');
    ctx.setColumnSelection(ctx.cell.column);
    ctx.setCellAnchor(null);
    ctx.setSelected(new Set(ctx.rows.map((row) => row.id)));
  } else if (event.key.startsWith('Arrow')) {
    event.preventDefault();
    event.stopPropagation();
    ctx.moveCell(
      event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0,
      event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0,
      false,
      event.shiftKey,
    );
  } else if (primary && (event.key === 'Delete' || event.key === 'Backspace')) {
    event.preventDefault();
    event.stopPropagation();
    ctx.deleteRows();
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    event.stopPropagation();
    if (ctx.selectionMode === 'rows') ctx.deleteRows();
  }
}
