import type { MouseEvent, MutableRefObject, RefObject } from 'react';
import { ArrowDown, ArrowUp, Check, LockKeyhole, Minus, Plus } from 'lucide-react';
import type { SchemaInfo, StatementResult } from '../../shared/types';
import { ColumnIcon, PrimaryKeyIcon } from '../components/DatabaseIcons';
import { findColumnExtension } from '../extensions/registry';
import {
  gridCellValue,
  gridValueText,
  setGridCell,
  type GridDisplayRow,
  type GridDraft,
  type GridValue,
} from './gridDrafts';
import type { GridSort } from './gridView';
import type { gridViewportSlots } from './gridViewport';
import type { CellAddress, CellEditor, EditableStatement, StatementResultPage } from './gridTypes';

type GridSlot = ReturnType<typeof gridViewportSlots>[number];

interface GridTableProps {
  viewportRef: RefObject<HTMLDivElement | null>;
  cellsRef: MutableRefObject<Map<string, HTMLTableCellElement>>;
  internalFocusRef: MutableRefObject<boolean>;
  draggingRef: MutableRefObject<boolean>;
  dragMovedRef: MutableRefObject<boolean>;
  statement: StatementResult;
  schema?: SchemaInfo | null;
  editable: EditableStatement | undefined;
  draft: GridDraft;
  rows: GridDisplayRow[];
  visibleColumns: number[];
  columnSizes: number[];
  columnOffsets: number[];
  rowSlots: GridSlot[];
  columnSlots: GridSlot[];
  rowHeight: number;
  activeSort: GridSort[];
  serverPage: StatementResultPage | null | undefined;
  serverBlocked: boolean;
  selectionMode: 'cells' | 'rows' | 'column';
  selected: Set<string>;
  columnSelection: number | null;
  cell: CellAddress | null;
  editor: CellEditor | null;
  locked: boolean | undefined;
  search: string;
  applySort(column: number, direction: GridSort['direction'] | null, additive?: boolean): void;
  setHeaderContext(menu: { x: number; y: number; column: number } | null): void;
  selectRow(event: MouseEvent, row: GridDisplayRow): void;
  toggleSelectAllRows(): void;
  isCellSelected(address: CellAddress): boolean;
  selectCells(address: CellAddress, extend?: boolean, focus?: boolean): void;
  focusAddress(address: CellAddress, immediate?: boolean): void;
  setCell(address: CellAddress | null): void;
  setContext(menu: { x: number; y: number } | null): void;
  startEdit(row: GridDisplayRow, column: number, expanded?: boolean): void;
  changeDraft(next: GridDraft, record?: boolean): void;
  changeCell(value: GridValue, record?: boolean): void;
  finishEditor(cancel?: boolean, restoreFocus?: boolean): boolean | undefined;
  addRow(initialColumn?: number): void;
}

export function GridTable({
  viewportRef,
  cellsRef,
  internalFocusRef,
  draggingRef,
  dragMovedRef,
  statement,
  schema,
  editable,
  draft,
  rows,
  visibleColumns,
  columnSizes,
  columnOffsets,
  rowSlots,
  columnSlots,
  rowHeight,
  activeSort,
  serverPage,
  serverBlocked,
  selectionMode,
  selected,
  columnSelection,
  cell,
  editor,
  locked,
  search,
  applySort,
  setHeaderContext,
  selectRow,
  toggleSelectAllRows,
  isCellSelected,
  selectCells,
  focusAddress,
  setCell,
  setContext,
  startEdit,
  changeDraft,
  changeCell,
  finishEditor,
  addRow,
}: GridTableProps) {
  const firstRenderedRow = rowSlots.find((slot) => !slot.gap)?.index ?? 0;
  const firstRenderedColumn = visibleColumns[columnSlots.find((slot) => !slot.gap)?.index ?? 0];
  const showQuickAdd = !!editable && !locked && rows.length > 0 && visibleColumns.length > 0;
  const preferredQuickAddColumn =
    visibleColumns.find(
      (index) => !editable?.columns[index]?.generated && !editable?.columns[index]?.hasDefault,
    ) ??
    visibleColumns.find((index) => !editable?.columns[index]?.generated) ??
    visibleColumns[0];
  const allRowsSelected =
    rows.length > 0 && selectionMode === 'rows' && rows.every((row) => selected.has(row.id));
  const someRowsSelected = selectionMode === 'rows' && selected.size > 0 && !allRowsSelected;
  const columnExtensions = statement.columns.map((column, index) =>
    findColumnExtension({
      column,
      gridColumn: statement.edit?.columns[index],
      schema,
      sampleValues: statement.rows.slice(0, 8).map((row) => row[index]),
    }),
  );
  return (
    <div className="result-grid editable-grid" ref={viewportRef}>
      <div style={{ minHeight: (rows.length + 1 + (showQuickAdd ? 1 : 0)) * rowHeight }}>
        <table
          role="grid"
          aria-label="Query result"
          aria-readonly={!editable}
          aria-multiselectable="true"
          aria-rowcount={rows.length + 1}
          aria-colcount={visibleColumns.length + 1}
          style={{ tableLayout: 'fixed', width: 40 + columnOffsets.at(-1)! }}
        >
          <colgroup>
            <col style={{ width: 40 }} />
            {visibleColumns.map((index, position) => (
              <col key={index} style={{ width: columnSizes[position] }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="row-number" scope="col">
                <button
                  type="button"
                  className={`row-select-all${allRowsSelected ? ' checked' : someRowsSelected ? ' partial' : ''}`}
                  aria-label="Select all rows"
                  aria-pressed={allRowsSelected}
                  title={allRowsSelected ? 'Clear row selection' : 'Select all rows'}
                  disabled={!rows.length}
                  onClick={toggleSelectAllRows}
                >
                  <span className="row-number-text">#</span>
                  <span className="row-checkbox" aria-hidden="true">
                    {allRowsSelected ? (
                      <Check size={10} />
                    ) : someRowsSelected ? (
                      <Minus size={10} />
                    ) : null}
                  </span>
                </button>
              </th>
              {visibleColumns.map((index) => {
                const column = statement.columns[index];
                const ordering = activeSort.find((item) => item.column === index);
                return (
                  <th
                    scope="col"
                    key={index}
                    aria-sort={ordering?.direction ?? 'none'}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      event.currentTarget.querySelector('button')?.focus();
                      setContext(null);
                      setHeaderContext({ x: event.clientX, y: event.clientY, column: index });
                    }}
                  >
                    <button
                      className="grid-column-header"
                      aria-label={`Sort by ${column.name}`}
                      disabled={!!serverPage && serverBlocked}
                      title={
                        serverPage
                          ? 'Sort all rows on the database server. Shift-click adds a sort column.'
                          : 'Sort loaded rows only. Shift-click adds a sort column. Right-click for column actions.'
                      }
                      onClick={(event) =>
                        applySort(
                          index,
                          ordering?.direction === 'ascending'
                            ? 'descending'
                            : ordering?.direction === 'descending'
                              ? null
                              : 'ascending',
                          event.shiftKey,
                        )
                      }
                      onKeyDown={(event) => {
                        if (
                          event.key === 'ContextMenu' ||
                          (event.shiftKey && event.key === 'F10')
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          const rect = event.currentTarget.getBoundingClientRect();
                          setContext(null);
                          setHeaderContext({ x: rect.left, y: rect.bottom, column: index });
                        }
                      }}
                    >
                      {statement.edit?.columns[index]?.primaryKey ? (
                        <PrimaryKeyIcon className="grid-column-kind" size={14} />
                      ) : (
                        <ColumnIcon className="grid-column-kind" size={14} />
                      )}
                      {column.name}
                      {ordering && (
                        <>
                          {ordering.direction === 'ascending' ? (
                            <ArrowUp size={11} />
                          ) : (
                            <ArrowDown size={11} />
                          )}
                          {activeSort.length > 1 && (
                            <small>{activeSort.indexOf(ordering) + 1}</small>
                          )}
                        </>
                      )}
                      {statement.edit?.columns[index]?.generated && (
                        <LockKeyhole size={10} aria-label="Read-only column" />
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rowSlots.map((slot) => {
              if (slot.gap)
                return (
                  <tr key={`gap-${slot.index}`} aria-hidden="true">
                    <td
                      className="grid-viewport-gap"
                      colSpan={visibleColumns.length + 1}
                      style={{ height: slot.size, border: 0 }}
                    />
                  </tr>
                );
              const rowIndex = slot.index;
              const row = rows[rowIndex];
              const rowSelectedFull = selectionMode === 'rows' && selected.has(row.id);
              return (
                <tr
                  key={row.id}
                  aria-rowindex={rowIndex + 2}
                  className={[
                    rowSelectedFull ? 'grid-row-selected' : '',
                    selected.has(row.id) ? 'grid-row-has-selection' : '',
                    row.deleted ? 'grid-row-deleted' : '',
                    row.inserted ? 'grid-row-added' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-selected={selected.has(row.id)}
                >
                  <td className="row-number">
                    <button
                      type="button"
                      className={rowSelectedFull ? 'checked' : undefined}
                      aria-label={`Select row ${row.sourceIndex === null ? 'new ' + row.id.slice(4) : (serverPage?.offset ?? 0) + row.sourceIndex + 1}`}
                      aria-pressed={selected.has(row.id)}
                      title={
                        rowSelectedFull
                          ? 'Click to deselect row (⌘-click to toggle, ⇧-click for range)'
                          : 'Select row (⌘-click to multi-select, ⇧-click for range)'
                      }
                      onClick={(event) => selectRow(event, row)}
                    >
                      <span className="row-number-text">
                        {row.deleted
                          ? '−'
                          : row.inserted
                            ? '+'
                            : (serverPage?.offset ?? 0) + row.sourceIndex! + 1}
                      </span>
                      <span className="row-checkbox" aria-hidden="true">
                        {rowSelectedFull ? <Check size={10} /> : null}
                      </span>
                    </button>
                  </td>
                  {columnSlots.map((slot) => {
                    if (slot.gap)
                      return (
                        <td
                          key={`gap-${slot.index}`}
                          className="grid-viewport-gap"
                          colSpan={slot.count}
                          aria-hidden="true"
                        />
                      );
                    const columnIndex = visibleColumns[slot.index];
                    const column = statement.columns[columnIndex];
                    const columnExtension = columnExtensions[columnIndex];
                    const value = gridCellValue(draft, row, columnIndex, statement.rows);
                    const cellSummary =
                      value.kind === 'value' && columnExtension?.formatCellSummary
                        ? columnExtension.formatCellSummary(value.value, {
                            column,
                            gridColumn: statement.edit?.columns[columnIndex],
                            schema,
                          })
                        : null;
                    const editing = editor?.row === row.id && editor.column === columnIndex;
                    const active = cell?.row === row.id && cell.column === columnIndex;
                    const modified =
                      row.inserted || !!draft.updated[row.sourceIndex!]?.[columnIndex];
                    const writable =
                      !locked &&
                      !row.deleted &&
                      !!editable?.columns[columnIndex] &&
                      !editable.columns[columnIndex].generated;
                    const requiredEmpty =
                      !!row.inserted &&
                      value.kind === 'default' &&
                      !!editable?.columns[columnIndex] &&
                      !editable.columns[columnIndex].hasDefault &&
                      !editable.columns[columnIndex].nullable &&
                      !editable.columns[columnIndex].generated;
                    return (
                      <td
                        key={columnIndex}
                        aria-colindex={slot.index + 2}
                        ref={(element) => {
                          const key = `${row.id}:${columnIndex}`;
                          if (element) cellsRef.current.set(key, element);
                          else cellsRef.current.delete(key);
                        }}
                        tabIndex={
                          active ||
                          (!cell &&
                            rowIndex === firstRenderedRow &&
                            columnIndex === firstRenderedColumn)
                            ? 0
                            : -1
                        }
                        data-row-id={row.id}
                        data-column-index={columnIndex}
                        aria-label={
                          editable
                            ? `${column.name}, row ${row.sourceIndex === null ? 'new ' + row.id.slice(4) : (serverPage?.offset ?? 0) + row.sourceIndex + 1}`
                            : undefined
                        }
                        aria-readonly={!writable}
                        aria-selected={isCellSelected({ row: row.id, column: columnIndex })}
                        className={[
                          value.kind !== 'value' ? 'null-value' : '',
                          value.kind === 'default' ? 'default-value' : '',
                          requiredEmpty ? 'grid-cell-required' : '',
                          modified ? 'grid-cell-modified' : '',
                          active ? 'grid-cell-active' : '',
                          isCellSelected({ row: row.id, column: columnIndex })
                            ? 'grid-cell-selected'
                            : '',
                          columnSelection === columnIndex ? 'grid-column-selected' : '',
                        ].join(' ')}
                        title={cellSummary?.title ?? gridValueText(value)}
                        onFocus={() => {
                          if (
                            !internalFocusRef.current &&
                            !isCellSelected({ row: row.id, column: columnIndex })
                          )
                            selectCells({ row: row.id, column: columnIndex }, false, false);
                        }}
                        onMouseDown={(event) => {
                          if (event.button !== 0 || editing) return;
                          event.preventDefault();
                          draggingRef.current = true;
                          dragMovedRef.current = false;
                          selectCells({ row: row.id, column: columnIndex }, event.shiftKey);
                        }}
                        onMouseEnter={() => {
                          if (!draggingRef.current || editing) return;
                          dragMovedRef.current = true;
                          selectCells({ row: row.id, column: columnIndex }, true);
                        }}
                        onClick={(event) => {
                          if (!editing && !dragMovedRef.current)
                            selectCells({ row: row.id, column: columnIndex }, event.shiftKey);
                          dragMovedRef.current = false;
                        }}
                        onDoubleClick={() => startEdit(row, columnIndex)}
                        onContextMenu={(event) => {
                          if (editing) return;
                          event.preventDefault();
                          event.stopPropagation();
                          const address = { row: row.id, column: columnIndex };
                          if (!isCellSelected(address)) {
                            selectCells(address, false, false);
                            focusAddress(address, true);
                          } else if (selectionMode !== 'cells') {
                            setCell(address);
                            focusAddress(address, true);
                          } else if (cell) focusAddress(cell, true);
                          setHeaderContext(null);
                          setContext({ x: event.clientX, y: event.clientY });
                        }}
                      >
                        {editing && editable?.columns[columnIndex]?.enumValues?.length ? (
                          <select
                            className="grid-cell-input"
                            aria-label={`Edit ${column.name}`}
                            autoFocus
                            value={value.kind === 'value' ? value.value : ''}
                            onChange={(event) => {
                              if (writable)
                                changeDraft(
                                  setGridCell(
                                    draft,
                                    row,
                                    columnIndex,
                                    { kind: 'value', value: event.target.value },
                                    statement.rows,
                                  ),
                                  false,
                                );
                            }}
                            onDoubleClick={(event) => event.stopPropagation()}
                            onBlur={(event) => {
                              if (
                                !(event.relatedTarget instanceof Element) ||
                                event.relatedTarget.closest(
                                  '[role="menu"], [role="menubar"], .action-menu',
                                )
                              )
                                return;
                              finishEditor(false, false);
                            }}
                          >
                            {(value.kind !== 'value' ||
                              !editable.columns[columnIndex].enumValues?.includes(value.value)) && (
                              <option value="">
                                {value.kind === 'value' ? 'Choose a value' : gridValueText(value)}
                              </option>
                            )}
                            {editable.columns[columnIndex].enumValues?.map((option) => (
                              <option key={option}>{option}</option>
                            ))}
                          </select>
                        ) : editing ? (
                          <input
                            className="grid-cell-input"
                            aria-label={`Edit ${column.name}`}
                            autoFocus
                            value={value.kind === 'value' ? value.value : ''}
                            placeholder={value.kind === 'value' ? undefined : gridValueText(value)}
                            onFocus={(event) => event.currentTarget.select()}
                            onChange={(event) =>
                              changeCell({ kind: 'value', value: event.target.value }, false)
                            }
                            onBlur={(event) => {
                              if (
                                event.relatedTarget instanceof Element &&
                                event.relatedTarget.closest(
                                  '[role="menu"], [role="menubar"], .action-menu',
                                )
                              )
                                return;
                              finishEditor(false, false);
                            }}
                          />
                        ) : (
                          (cellSummary?.label ?? gridValueText(value))
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
          {showQuickAdd && (
            <tfoot>
              <tr className="grid-quick-add-row">
                <td className="row-number">
                  <button
                    type="button"
                    className="grid-quick-add-trigger"
                    aria-label="Quick add row"
                    title="Click to insert a new row (⌘N)"
                    onClick={() => addRow(preferredQuickAddColumn)}
                  >
                    <Plus size={13} />
                  </button>
                </td>
                {columnSlots.map((slot) => {
                  if (slot.gap)
                    return (
                      <td
                        key={`gap-${slot.index}`}
                        className="grid-viewport-gap"
                        colSpan={slot.count}
                        aria-hidden="true"
                      />
                    );
                  const columnIndex = visibleColumns[slot.index];
                  const column = statement.columns[columnIndex];
                  const meta = editable?.columns[columnIndex];
                  const generated = !!meta?.generated;
                  const isPreferred = columnIndex === preferredQuickAddColumn;
                  return (
                    <td
                      key={columnIndex}
                      className={`grid-quick-add-cell${generated ? ' generated' : ''}${isPreferred ? ' primary' : ''}`}
                      title={
                        generated
                          ? `${column.name} is generated automatically`
                          : `Click to add a new row and edit ${column.name}`
                      }
                      onClick={() => {
                        if (!generated) addRow(columnIndex);
                      }}
                    >
                      {generated ? (
                        <span className="grid-quick-add-muted">auto</span>
                      ) : isPreferred ? (
                        <span className="grid-quick-add-prompt">+ New row…</span>
                      ) : meta?.hasDefault ? (
                        <span className="grid-quick-add-muted">default</span>
                      ) : (
                        <span className="grid-quick-add-hint">{column.name}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {!rows.length && (
        <div className="no-rows">
          {search
            ? 'No rows match this filter.'
            : statement.truncated && statement.rowCount > 0
              ? 'No rows fit within the result display limit. Select fewer columns or smaller values.'
              : 'The query returned no rows.'}
          {editable && (
            <button
              className="grid-empty-add"
              disabled={locked}
              onClick={() => addRow(preferredQuickAddColumn)}
            >
              Add a row
            </button>
          )}
        </div>
      )}
    </div>
  );
}
