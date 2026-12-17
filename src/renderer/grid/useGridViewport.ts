import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { StatementResult } from '../../shared/types';
import type { GridDisplayRow } from './gridDrafts';
import { gridViewportSlots } from './gridViewport';
import type { CellAddress, GridSession } from './gridTypes';

interface UseGridViewportInput {
  viewportRef: RefObject<HTMLDivElement | null>;
  restored: GridSession | null;
  statement: StatementResult;
  rows: GridDisplayRow[];
  visibleColumns: number[];
  cell: CellAddress | null;
  rowHeight: number;
  viewportKey: string;
  tableVisible: boolean;
}

export function useGridViewport({
  viewportRef,
  restored,
  statement,
  rows,
  visibleColumns,
  cell,
  rowHeight,
  viewportKey,
  tableVisible,
}: UseGridViewportInput) {
  const [view, setView] = useState({
    top: restored?.scrollTop ?? 0,
    left: restored?.scrollLeft ?? 0,
    width: 0,
    height: 0,
  });
  const scrollPosition = useRef({
    scrollTop: restored?.scrollTop ?? 0,
    scrollLeft: restored?.scrollLeft ?? 0,
  });

  const columnWidths = useMemo(
    () =>
      statement.columns.map((column, index) => {
        let width = Math.min(600, Math.max(90, column.name.length * 8 + 60));
        for (const values of statement.rows.slice(0, 100)) {
          const value = values[index];
          const length = value == null ? 4 : typeof value === 'object' ? 30 : String(value).length;
          width = Math.min(600, Math.max(width, Math.min(74, length) * 8 + 12));
        }
        return width;
      }),
    [statement.columns, statement.rows],
  );
  const columnSizes = useMemo(() => {
    const sizes = visibleColumns.map((index) => columnWidths[index]);
    if (sizes.length)
      sizes[sizes.length - 1] += Math.max(
        0,
        view.width - 40 - sizes.reduce((sum, width) => sum + width, 0),
      );
    return sizes;
  }, [visibleColumns, columnWidths, view.width]);
  const columnOffsets = useMemo(() => {
    const offsets = [0];
    for (const width of columnSizes) offsets.push(offsets.at(-1)! + width);
    return offsets;
  }, [columnSizes]);
  const rowOffsets = useMemo(
    () => Array.from({ length: rows.length + 1 }, (_, index) => index * rowHeight),
    [rows.length, rowHeight],
  );
  const rowSlots = gridViewportSlots(
    rowOffsets,
    view.top,
    view.height,
    rows.length <= 100 ? 100 : 12,
    cell ? rows.findIndex((row) => row.id === cell.row) : -1,
  );
  const columnSlots = gridViewportSlots(
    columnOffsets,
    view.left,
    Math.max(0, view.width - 40),
    2,
    cell ? visibleColumns.indexOf(cell.column) : -1,
  );

  const measureViewport = useCallback(() => {
    const element = viewportRef.current;
    if (!element) return;
    scrollPosition.current = { scrollTop: element.scrollTop, scrollLeft: element.scrollLeft };
    const rowBatch = rowHeight * 4;
    const next = {
      top: Math.floor(element.scrollTop / rowBatch) * rowBatch,
      left: Math.floor(element.scrollLeft / 64) * 64,
      width: element.clientWidth,
      height: element.clientHeight,
    };
    setView((previous) =>
      previous.top === next.top &&
      previous.left === next.left &&
      previous.width === next.width &&
      previous.height === next.height
        ? previous
        : next,
    );
  }, [rowHeight, viewportRef]);

  const previousKey = useRef(restored?.viewportKey);
  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!tableVisible || !element) return;
    element.scrollTop = previousKey.current === viewportKey ? scrollPosition.current.scrollTop : 0;
    element.scrollLeft = scrollPosition.current.scrollLeft;
    previousKey.current = viewportKey;
    measureViewport();
  }, [measureViewport, tableVisible, viewportKey, viewportRef]);

  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!tableVisible || !element) return;
    let frame: number | null = null;
    const measure = () => {
      frame = null;
      measureViewport();
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(measure);
    };
    const handleScroll = () => {
      scrollPosition.current = { scrollTop: element.scrollTop, scrollLeft: element.scrollLeft };
      schedule();
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    element.addEventListener('scroll', handleScroll, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', handleScroll);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [measureViewport, tableVisible, viewportRef]);

  return {
    scrollPosition,
    columnSizes,
    columnOffsets,
    rowSlots,
    columnSlots,
  };
}
