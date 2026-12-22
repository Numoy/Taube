import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { GridPageRequest, StatementResult } from '../../shared/types';
import type { GridDisplayRow, GridValue } from './gridDrafts';
import { changeGridSort, type GridSort } from './gridView';
import type { RelatedRecordChoice, RelatedRecordRequest } from './relatedRecords';
import type { CellAddress, CellEditor, GridCopyFormat, StatementResultPage } from './gridTypes';

interface GridTableActionsInput {
  statement: StatementResult;
  serverPage: StatementResultPage | null | undefined;
  serverBlocked: boolean;
  pageSize: number | 'all';
  activeSort: GridSort[];
  hiddenColumns: Set<number>;
  rows: GridDisplayRow[];
  selectedRow: GridDisplayRow | null | undefined;
  cell: CellAddress | null;
  availableRelated: RelatedRecordChoice[];
  headerContext: { x: number; y: number; column: number } | null;
  importFileRef: RefObject<HTMLInputElement | null>;
  onPageRequest?(request: GridPageRequest): Promise<void>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setError(value: string): void;
  setEditor: Dispatch<SetStateAction<CellEditor | null>>;
  setCell: Dispatch<SetStateAction<CellAddress | null>>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  setColumnSelection: Dispatch<SetStateAction<number | null>>;
  setCellAnchor: Dispatch<SetStateAction<CellAddress | null>>;
  setSelectionMode: Dispatch<SetStateAction<'cells' | 'rows' | 'column'>>;
  setSort: Dispatch<SetStateAction<GridSort[]>>;
  setResultPage: Dispatch<SetStateAction<number>>;
  setPageSize: Dispatch<SetStateAction<number | 'all'>>;
  setCustomPageSize: Dispatch<SetStateAction<string | null>>;
  setHiddenColumns: Dispatch<SetStateAction<Set<number>>>;
  setCopyFormat: Dispatch<SetStateAction<GridCopyFormat>>;
  setFilterDialog: Dispatch<SetStateAction<boolean>>;
  resetSelection(): void;
  startEdit(row: GridDisplayRow, column: number, expanded?: boolean): void;
  openInspector(): void;
  navigateRelated(choice: RelatedRecordChoice | RelatedRecordRequest): Promise<void>;
  revertSelection(): void;
  changeSelectedCells(value: GridValue): void;
  copySelection(): void;
  copyAsExtensionFormat?(formatId: string): void;
  pasteSelection(): Promise<void>;
  copyText(text: string): void;
  addRow(): void;
  deleteRows(): void;
  cloneRows(): void;
  openExport(): void;
  focusAddress(address: CellAddress, immediate?: boolean): void;
}

export function useGridTableActions(input: GridTableActionsInput) {
  function contextAction(id: string) {
    const { cell, selectedRow, availableRelated, importFileRef } = input;
    if (id === 'cell.edit' && selectedRow && cell) input.startEdit(selectedRow, cell.column);
    else if (id === 'cell.expandedEdit' && selectedRow && cell)
      input.startEdit(selectedRow, cell.column, true);
    else if (id === 'row.inspect') input.openInspector();
    else if (id.startsWith('related.open.')) {
      const choice = availableRelated.find((item) => `related.open.${item.id}` === id);
      if (choice) void input.navigateRelated(choice);
    } else if (id === 'cell.revert') input.revertSelection();
    else if (id === 'cell.default') input.changeSelectedCells({ kind: 'default' });
    else if (id === 'cell.clear') input.changeSelectedCells({ kind: 'value', value: '' });
    else if (id === 'cell.null') input.changeSelectedCells({ kind: 'null' });
    else if (id === 'cell.copy') input.copySelection();
    else if (id.startsWith('cell.copyAs.'))
      input.copyAsExtensionFormat?.(id.slice('cell.copyAs.'.length));
    else if (id === 'cell.paste') void input.pasteSelection();
    else if (id.startsWith('extractor.')) {
      const next = id.slice('extractor.'.length) as GridCopyFormat;
      input.setCopyFormat(next);
    } else if (id === 'row.add') input.addRow();
    else if (id === 'row.delete') input.deleteRows();
    else if (id === 'row.clone') input.cloneRows();
    else if (id === 'cell.import') importFileRef.current?.click();
    else if (id === 'cell.export') input.openExport();
  }

  async function loadServerPage(request: GridPageRequest) {
    if (!input.onPageRequest || input.serverBlocked) return;
    input.setBusy(true);
    input.setError('');
    input.setEditor(null);
    try {
      await input.onPageRequest({
        ...request,
        filters: request.filters ?? input.serverPage?.filters ?? [],
      });
      input.setCell(null);
      input.setSelected(new Set());
      input.setColumnSelection(null);
    } catch (failure) {
      input.setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      input.setBusy(false);
    }
  }

  function applySort(column: number, direction: GridSort['direction'] | null, additive = false) {
    const next = changeGridSort(input.activeSort, column, direction, additive);
    if (input.serverPage) {
      void loadServerPage({
        offset: 0,
        limit: input.serverPage.limit,
        sort: next.map((item) => ({
          column: item.column,
          direction: item.direction === 'ascending' ? 'asc' : 'desc',
        })),
      });
    } else {
      input.resetSelection();
      input.setSort(next);
      input.setResultPage(0);
    }
  }

  function goToPage(pageIndex: number) {
    if (input.serverPage)
      void loadServerPage({
        offset: pageIndex * input.serverPage.limit,
        limit: input.serverPage.limit,
        sort: input.serverPage.sort,
      });
    else {
      input.resetSelection();
      input.setResultPage(pageIndex);
    }
  }

  function showColumns(next: Set<number>) {
    if (next.size >= input.statement.columns.length) return;
    input.setHiddenColumns(next);
    input.setEditor(null);
    if (input.cell) {
      const address = {
        ...input.cell,
        column: next.has(input.cell.column)
          ? input.statement.columns.findIndex((_, index) => !next.has(index))
          : input.cell.column,
      };
      input.setCell(address);
      input.setCellAnchor(address);
      input.setSelected(new Set([input.cell.row]));
      input.setColumnSelection(null);
      input.setSelectionMode('cells');
    }
  }

  function columnAction(id: string) {
    const column = input.headerContext?.column;
    if (id.startsWith('column.toggle.')) {
      const index = Number(id.slice('column.toggle.'.length));
      const next = new Set(input.hiddenColumns);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      showColumns(next);
    } else if (id === 'column.filter') input.setFilterDialog(true);
    else if (id === 'column.showAll') showColumns(new Set());
    else if (id === 'column.clearSort') {
      if (input.serverPage)
        void loadServerPage({ offset: 0, limit: input.serverPage.limit, sort: [] });
      else {
        input.resetSelection();
        input.setSort([]);
        input.setResultPage(0);
      }
    } else if (column !== undefined) {
      if (id === 'column.copyName') input.copyText(input.statement.columns[column].name);
      else if (id === 'column.select') {
        input.setSelectionMode('column');
        input.setCellAnchor(null);
        input.setColumnSelection(column);
        input.setSelected(new Set(input.rows.map((row) => row.id)));
        if (input.rows[0]) {
          const address = { row: input.rows[0].id, column };
          input.setCell(address);
          input.focusAddress(address);
        }
      } else if (id === 'column.hide') showColumns(new Set([...input.hiddenColumns, column]));
      else if (id === 'column.hideOthers')
        showColumns(
          new Set(
            input.statement.columns.map((_, index) => index).filter((index) => index !== column),
          ),
        );
      else if (id === 'column.ascending' || id === 'column.addAscending')
        applySort(column, 'ascending', id === 'column.addAscending');
      else if (id === 'column.descending' || id === 'column.addDescending')
        applySort(column, 'descending', id === 'column.addDescending');
    }
  }

  function changePageSize(value: string) {
    if (value === 'custom') {
      input.setCustomPageSize(
        String(input.serverPage?.limit ?? (input.pageSize === 'all' ? 100 : input.pageSize)),
      );
      return;
    }
    if (input.serverPage) {
      void loadServerPage({ offset: 0, limit: Number(value), sort: input.serverPage.sort });
      return;
    }
    input.resetSelection();
    input.setPageSize(value === 'all' ? 'all' : Number(value));
    input.setResultPage(0);
    input.setEditor(null);
  }

  return {
    contextAction,
    loadServerPage,
    applySort,
    goToPage,
    columnAction,
    changePageSize,
  };
}
