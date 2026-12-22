import type { Dispatch, MouseEvent, MutableRefObject, RefObject, SetStateAction } from 'react';
import type { StatementResult } from '../../shared/types';
import {
  addGridRow,
  deleteGridRows,
  emptyGridDraft,
  gridCellValue,
  gridValueText,
  originalGridValue,
  revertGridRows,
  setGridCell,
  type GridDisplayRow,
  type GridDraft,
  type GridValue,
} from './gridDrafts';
import { gridCellRectangle } from './gridSelection';
import { gridEditorKind, validateGridValue } from './gridCellTypes';
import type { RelatedRecordChoice, RelatedRecordRequest } from './relatedRecords';
import type { CellAddress, CellEditor, EditableStatement, GridHistory } from './gridTypes';

interface UseGridNavigationInput {
  containerRef: RefObject<HTMLDivElement | null>;
  viewportRef: RefObject<HTMLDivElement | null>;
  cellsRef: MutableRefObject<Map<string, HTMLTableCellElement>>;
  focusFrameRef: MutableRefObject<number | null>;
  internalFocusRef: MutableRefObject<boolean>;
  selectionAnchorRef: MutableRefObject<string | null>;
  inspectorEditorRef: MutableRefObject<HTMLElement | null>;
  pasteStateRef: MutableRefObject<{ statement: StatementResult }>;
  statement: StatementResult;
  editable: EditableStatement | undefined;
  draft: GridDraft;
  allRows: GridDisplayRow[];
  filtered: GridDisplayRow[];
  rows: GridDisplayRow[];
  visibleColumns: number[];
  columnOffsets: number[];
  rowHeight: number;
  loadedPageSize: number;
  cell: CellAddress | null;
  cellAnchor: CellAddress | null;
  selectionMode: 'cells' | 'rows' | 'column';
  selected: Set<string>;
  selectedColumns: number[];
  selectedRows: GridDisplayRow[];
  selectedRow: GridDisplayRow | null | undefined;
  selectedColumn: EditableStatement['columns'][number] | null | undefined | 0;
  selectedCount: number;
  editor: CellEditor | null;
  busy: boolean;
  disabled?: boolean;
  locked: boolean | undefined;
  inspectorRowIndex: number;
  inspectorReadOnly: string | null;
  relationshipReason: string | null;
  history(): GridHistory | null;
  recordEditUndo(previous: GridDraft): void;
  changeDraft(next: GridDraft, record?: boolean): void;
  setError(value: string): void;
  setSelectionMode: Dispatch<SetStateAction<'cells' | 'rows' | 'column'>>;
  setColumnSelection: Dispatch<SetStateAction<number | null>>;
  setCellAnchor: Dispatch<SetStateAction<CellAddress | null>>;
  setCell: Dispatch<SetStateAction<CellAddress | null>>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  setEditor: Dispatch<SetStateAction<CellEditor | null>>;
  setDialogEditor: Dispatch<SetStateAction<CellEditor | null>>;
  setViewedValue: Dispatch<SetStateAction<string | null>>;
  setContext: Dispatch<SetStateAction<{ x: number; y: number } | null>>;
  setHeaderContext: Dispatch<SetStateAction<{ x: number; y: number; column: number } | null>>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setResultPage: Dispatch<SetStateAction<number>>;
  setInspectorOpen: Dispatch<SetStateAction<boolean>>;
  onSubmit(draft: GridDraft): Promise<boolean>;
  onCommit(): Promise<boolean>;
  onRollback(): Promise<boolean>;
  onNavigateRelated?(request: RelatedRecordRequest): Promise<void>;
}

export function useGridNavigation(input: UseGridNavigationInput) {
  const {
    containerRef,
    viewportRef,
    cellsRef,
    focusFrameRef,
    internalFocusRef,
    selectionAnchorRef,
    inspectorEditorRef,
    pasteStateRef,
    statement,
    editable,
    draft,
    allRows,
    filtered,
    rows,
    visibleColumns,
    columnOffsets,
    rowHeight,
    loadedPageSize,
    cell,
    cellAnchor,
    selectionMode,
    selected,
    selectedColumns,
    selectedRows,
    selectedRow,
    selectedColumn,
    selectedCount,
    editor,
    busy,
    disabled,
    locked,
    inspectorRowIndex,
    inspectorReadOnly,
    relationshipReason,
  } = input;

  function focusAddress(address: CellAddress, immediate = true) {
    if (focusFrameRef.current !== null) cancelAnimationFrame(focusFrameRef.current);
    focusFrameRef.current = null;
    const focus = () => {
      const element = viewportRef.current;
      const row = rows.findIndex((row) => row.id === address.row);
      const column = visibleColumns.indexOf(address.column);
      if (element && row >= 0 && column >= 0) {
        const top = row * rowHeight;
        if (top < element.scrollTop) element.scrollTop = top;
        else if (top + rowHeight * 2 > element.scrollTop + element.clientHeight)
          element.scrollTop = top + rowHeight * 2 - element.clientHeight;
        if (columnOffsets[column] < element.scrollLeft) element.scrollLeft = columnOffsets[column];
        else if (columnOffsets[column + 1] + 40 > element.scrollLeft + element.clientWidth)
          element.scrollLeft = columnOffsets[column + 1] + 40 - element.clientWidth;
      }
      internalFocusRef.current = true;
      cellsRef.current.get(`${address.row}:${address.column}`)?.focus({ preventScroll: true });
      internalFocusRef.current = false;
    };
    if (immediate && cellsRef.current.has(`${address.row}:${address.column}`)) focus();
    else
      focusFrameRef.current = requestAnimationFrame(() => {
        focusFrameRef.current = null;
        focus();
      });
  }

  function selectCells(address: CellAddress, extend = false, focus = true) {
    const anchor =
      extend && selectionMode === 'cells' && cellAnchor
        ? cellAnchor
        : extend && cell
          ? cell
          : address;
    const next = gridCellRectangle(
      rows.map((row) => row.id),
      visibleColumns,
      anchor,
      address,
    );
    input.setSelectionMode('cells');
    input.setColumnSelection(null);
    input.setCellAnchor(anchor);
    input.setCell(address);
    input.setSelected(new Set(next.rows));
    if (focus) focusAddress(address);
  }

  function focusCell(address: CellAddress) {
    selectCells(address);
  }

  function selectAllCells() {
    if (!rows.length || !visibleColumns.length) return;
    const anchor = { row: rows[0].id, column: visibleColumns[0] };
    const lead = { row: rows.at(-1)!.id, column: visibleColumns.at(-1)! };
    input.setSelectionMode('cells');
    input.setColumnSelection(null);
    input.setCellAnchor(anchor);
    input.setCell(lead);
    input.setSelected(new Set(rows.map((row) => row.id)));
    focusAddress(lead);
  }

  function isCellSelected(address: CellAddress) {
    return selected.has(address.row) && selectedColumns.includes(address.column);
  }

  function selectRow(event: MouseEvent, row: GridDisplayRow) {
    const extend = event.metaKey || event.ctrlKey;
    if (
      !extend &&
      !event.shiftKey &&
      selectionMode === 'rows' &&
      selected.size === 1 &&
      selected.has(row.id)
    ) {
      input.setSelected(new Set());
      input.setCell(null);
      input.setCellAnchor(null);
      input.setColumnSelection(null);
      selectionAnchorRef.current = null;
      return;
    }
    input.setSelectionMode('rows');
    input.setCellAnchor(null);
    input.setColumnSelection(null);
    const anchorIndex = filtered.findIndex((item) => item.id === selectionAnchorRef.current);
    const index = filtered.findIndex((item) => item.id === row.id);
    const next = extend && selectionMode === 'rows' ? new Set(selected) : new Set<string>();
    if (event.shiftKey && anchorIndex >= 0) {
      for (const item of filtered.slice(
        Math.min(anchorIndex, index),
        Math.max(anchorIndex, index) + 1,
      ))
        next.add(item.id);
    } else if (next.has(row.id)) next.delete(row.id);
    else next.add(row.id);
    input.setSelected(next);
    if (!event.shiftKey || anchorIndex < 0) selectionAnchorRef.current = row.id;
    const focusedRow = next.has(row.id) ? row.id : rows.find((item) => next.has(item.id))?.id;
    if (focusedRow) {
      const address = { row: focusedRow, column: visibleColumns[0] };
      input.setCell(address);
      focusAddress(address);
    } else input.setCell(null);
  }

  function toggleSelectAllRows() {
    if (!rows.length || !visibleColumns.length) return;
    const allSelected =
      selectionMode === 'rows' && rows.every((row) => selected.has(row.id)) && selected.size > 0;
    if (allSelected) {
      input.setSelected(new Set());
      input.setCell(null);
      input.setCellAnchor(null);
      input.setColumnSelection(null);
      selectionAnchorRef.current = null;
      return;
    }
    input.setSelectionMode('rows');
    input.setCellAnchor(null);
    input.setColumnSelection(null);
    input.setSelected(new Set(rows.map((row) => row.id)));
    selectionAnchorRef.current = rows[0].id;
    const address = { row: rows[0].id, column: visibleColumns[0] };
    input.setCell(address);
    focusAddress(address);
  }

  function startEdit(row: GridDisplayRow, column: number, expanded = false) {
    input.setColumnSelection(null);
    if (disabled || busy) return;
    if (locked || row.deleted || !editable?.columns[column] || editable.columns[column].generated) {
      input.setViewedValue(gridValueText(gridCellValue(draft, row, column, statement.rows)));
      return;
    }
    selectCells({ row: row.id, column }, false, false);
    const next = {
      row: row.id,
      column,
      initial: gridCellValue(draft, row, column, statement.rows),
    };
    if (expanded || !['text', 'enum'].includes(gridEditorKind(editable.columns[column]))) {
      input.setEditor(null);
      input.setDialogEditor(next);
    } else input.setEditor(next);
  }

  function changeCell(value: GridValue, record = true) {
    if (
      !selectedRow ||
      !cell ||
      locked ||
      !selectedColumn ||
      selectedColumn.generated ||
      selectedRow.deleted
    )
      return;
    input.changeDraft(setGridCell(draft, selectedRow, cell.column, value, statement.rows), record);
  }

  function changeSelectedCells(value: GridValue) {
    if (locked || !editable) return;
    let next = draft;
    for (const row of selectedRows)
      for (const column of selectedColumns) {
        const metadata = editable.columns[column];
        if (
          row.deleted ||
          !metadata ||
          metadata.generated ||
          (value.kind === 'null' && !metadata.nullable)
        )
          continue;
        next = setGridCell(next, row, column, value, statement.rows);
      }
    input.setEditor(null);
    input.changeDraft(next);
  }

  function revertSelection() {
    if (disabled || busy || !editable) return;
    let next = draft;
    for (const row of selectedRows) {
      if (row.deleted || row.inserted || selectionMode === 'rows')
        next = revertGridRows(next, new Set([row.id]));
      else
        for (const column of selectedColumns) {
          const value = originalGridValue(statement.rows[row.sourceIndex!][column]);
          next = setGridCell(next, row, column, value, statement.rows);
        }
    }
    input.setEditor(null);
    input.changeDraft(next);
  }

  function finishEditor(cancel = false, restoreFocus = true) {
    if (!editor) return;
    const row = allRows.find((row) => row.id === editor.row);
    if (cancel && row)
      input.changeDraft(
        setGridCell(draft, row, editor.column, editor.initial, statement.rows),
        false,
      );
    if (!cancel && row && editable) {
      const failure = validateGridValue(
        editable.columns[editor.column],
        gridCellValue(draft, row, editor.column, statement.rows),
      );
      if (failure) {
        input.setError(`${editable.columns[editor.column].name}: ${failure}`);
        return false;
      }
      input.recordEditUndo(setGridCell(draft, row, editor.column, editor.initial, statement.rows));
    }
    input.setEditor(null);
    input.setError('');
    if (restoreFocus) focusCell(editor);
    return true;
  }

  function moveCell(
    horizontal: number,
    vertical: number,
    editing = false,
    extend = false,
    wrap = false,
  ) {
    if (!cell) return;
    let rowIndex = rows.findIndex((row) => row.id === cell.row) + vertical;
    let columnIndex = visibleColumns.indexOf(cell.column) + horizontal;
    if (wrap && columnIndex >= visibleColumns.length) {
      columnIndex = 0;
      rowIndex += 1;
    }
    if (wrap && columnIndex < 0) {
      columnIndex = visibleColumns.length - 1;
      rowIndex -= 1;
    }
    columnIndex = Math.max(0, Math.min(visibleColumns.length - 1, columnIndex));
    rowIndex = Math.max(0, Math.min(rows.length - 1, rowIndex));
    const column = visibleColumns[columnIndex];
    const row = rows[rowIndex];
    input.setEditor(null);
    if (!row) return;
    if (editing && editable?.columns[column] && !editable.columns[column].generated && !row.deleted)
      startEdit(row, column);
    else selectCells({ row: row.id, column }, extend);
  }

  async function action(kind: 'submit' | 'commit' | 'rollback') {
    if (busy || disabled) return;
    if (kind !== 'rollback' && editable) {
      for (const row of allRows) {
        if (row.deleted) continue;
        for (const [index, column] of editable.columns.entries()) {
          if (column.generated || (!row.inserted && !draft.updated[row.sourceIndex!]?.[index]))
            continue;
          const failure = validateGridValue(
            column,
            gridCellValue(draft, row, index, statement.rows),
          );
          if (failure) {
            input.setError(`${column.name}: ${failure}`);
            return;
          }
        }
      }
    }
    input.setContext(null);
    input.setHeaderContext(null);
    input.setEditor(null);
    input.setBusy(true);
    input.setError('');
    try {
      const success = await (kind === 'submit'
        ? input.onSubmit(draft)
        : kind === 'commit'
          ? input.onCommit()
          : input.onRollback());
      if (success) {
        input.changeDraft(emptyGridDraft(), false);
        const edits = input.history();
        if (edits) {
          edits.undo = [];
          edits.redo = [];
        }
      }
    } catch (failure) {
      input.setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      input.setBusy(false);
    }
  }

  function addRow(initialColumn?: number) {
    if (locked || !editable) return;
    const next = addGridRow(draft, statement.columns.length);
    const inserted = next.inserted.at(-1)!;
    input.changeDraft(next);
    input.setResultPage(Math.floor(filtered.length / loadedPageSize));
    input.setSelectionMode('cells');
    input.setColumnSelection(null);
    input.setSelected(new Set([inserted.id]));
    const requested =
      initialColumn !== undefined &&
      visibleColumns.includes(initialColumn) &&
      editable.columns[initialColumn] &&
      !editable.columns[initialColumn].generated
        ? initialColumn
        : -1;
    const column =
      requested >= 0
        ? requested
        : (visibleColumns.find((index) => !editable.columns[index].generated) ?? -1);
    if (column >= 0) {
      input.setCellAnchor({ row: inserted.id, column });
      input.setCell({ row: inserted.id, column });
      const editTarget = { row: inserted.id, column, initial: inserted.cells[column] };
      if (!['text', 'enum'].includes(gridEditorKind(editable.columns[column]))) {
        input.setEditor(null);
        input.setDialogEditor(editTarget);
      } else {
        input.setEditor(editTarget);
      }
    }
    requestAnimationFrame(() => {
      const element = viewportRef.current;
      if (element) element.scrollTop = element.scrollHeight;
    });
  }

  function deleteRows() {
    if (locked || !editable || !selectedCount) return;
    input.setEditor(null);
    input.changeDraft(deleteGridRows(draft, selected));
  }

  function openInspector() {
    if (editor && finishEditor() === false) return;
    if (!selectedRow && rows[0] && visibleColumns.length)
      selectCells({ row: rows[0].id, column: visibleColumns[0] }, false, false);
    input.setInspectorOpen(true);
  }

  function closeInspector() {
    input.setInspectorOpen(false);
    if (cell) focusAddress(cell, false);
  }

  function inspectRow(direction: number) {
    const row = rows[inspectorRowIndex + direction];
    if (row && visibleColumns.length)
      selectCells({ row: row.id, column: cell?.column ?? visibleColumns[0] }, false, false);
  }

  function editInspectedCell(column: number, opener: HTMLButtonElement) {
    if (
      !selectedRow ||
      inspectorReadOnly ||
      !editable?.columns[column] ||
      editable.columns[column].generated
    )
      return;
    inspectorEditorRef.current = opener;
    input.setEditor(null);
    input.setDialogEditor({
      row: selectedRow.id,
      column,
      initial: gridCellValue(draft, selectedRow, column, statement.rows),
    });
  }

  function closeCellDialog(address: CellAddress) {
    const returnTarget = inspectorEditorRef.current;
    inspectorEditorRef.current = null;
    input.setDialogEditor(null);
    if (returnTarget?.isConnected) requestAnimationFrame(() => returnTarget.focus());
    else focusAddress(address);
  }

  async function navigateRelated(choice: RelatedRecordChoice) {
    if (!input.onNavigateRelated || relationshipReason || choice.unavailable || !choice.request)
      return;
    const owner = statement;
    input.setEditor(null);
    input.setError('');
    input.setBusy(true);
    try {
      await input.onNavigateRelated(choice.request);
    } catch (failure) {
      if (containerRef.current?.isConnected && pasteStateRef.current.statement === owner)
        input.setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (containerRef.current?.isConnected && pasteStateRef.current.statement === owner)
        input.setBusy(false);
    }
  }

  return {
    focusAddress,
    selectCells,
    selectAllCells,
    isCellSelected,
    selectRow,
    toggleSelectAllRows,
    startEdit,
    changeCell,
    changeSelectedCells,
    revertSelection,
    finishEditor,
    moveCell,
    action,
    addRow,
    deleteRows,
    openInspector,
    closeInspector,
    inspectRow,
    editInspectedCell,
    closeCellDialog,
    navigateRelated,
  };
}
