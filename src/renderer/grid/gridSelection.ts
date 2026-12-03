export interface GridCellAddress {
  row: string;
  column: number;
}

export function gridCellRectangle(
  rowIds: string[],
  columns: number[],
  anchor: GridCellAddress | null,
  focus: GridCellAddress | null,
): { rows: string[]; columns: number[] } {
  if (!anchor || !focus) return { rows: [], columns: [] };
  const firstRow = rowIds.indexOf(anchor.row),
    lastRow = rowIds.indexOf(focus.row);
  const firstColumn = columns.indexOf(anchor.column),
    lastColumn = columns.indexOf(focus.column);
  if (Math.min(firstRow, lastRow, firstColumn, lastColumn) < 0) return { rows: [], columns: [] };
  return {
    rows: rowIds.slice(Math.min(firstRow, lastRow), Math.max(firstRow, lastRow) + 1),
    columns: columns.slice(
      Math.min(firstColumn, lastColumn),
      Math.max(firstColumn, lastColumn) + 1,
    ),
  };
}

export function gridClipboardText(values: string[][]): string {
  return values
    .map((row) =>
      row
        .map((value) => (/[\t\n\r"]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value))
        .join('\t'),
    )
    .join('\n');
}
