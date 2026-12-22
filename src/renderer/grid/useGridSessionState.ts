import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import type { GridSort } from './gridView';
import type { StatementResult } from '../../shared/types';
import type { CellAddress, GridCopyFormat, GridSession } from './gridTypes';

interface UseGridSessionStateInput {
  statement: StatementResult;
  sessionId: string;
  sessions: Map<string, GridSession>;
  defaultPageSize?: number;
  resetOverlays(): void;
}

export function useGridSessionState({
  statement,
  sessionId,
  sessions,
  defaultPageSize,
  resetOverlays,
}: UseGridSessionStateInput) {
  const saved = useRef(sessions.get(sessionId)).current;
  const restored =
    saved && JSON.stringify(saved.statement.columns) === JSON.stringify(statement.columns)
      ? saved
      : null;
  const sameStatement = restored?.statement === statement ? restored : null;
  const [copyFormat, setCopyFormat] = useState<GridCopyFormat>(restored?.copyFormat ?? 'tsv');
  const [search, setSearch] = useState(restored?.search ?? '');
  const [resultPage, setResultPage] = useState(restored?.resultPage ?? 0);
  const [pageSize, setPageSize] = useState<number | 'all'>(
    restored?.pageSize ?? defaultPageSize ?? 100,
  );
  const [sort, setSort] = useState<GridSort[]>(restored?.sort ?? []);
  const [hiddenColumns, setHiddenColumns] = useState<Set<number>>(
    restored?.hiddenColumns ?? new Set(),
  );
  const [selectionMode, setSelectionMode] = useState<'cells' | 'rows' | 'column'>(
    sameStatement ? sameStatement.selectionMode : 'cells',
  );
  const [cellAnchor, setCellAnchor] = useState<CellAddress | null>(
    sameStatement ? sameStatement.cellAnchor : null,
  );
  const [columnSelection, setColumnSelection] = useState<number | null>(
    sameStatement ? sameStatement.columnSelection : null,
  );
  const [selected, setSelected] = useState<Set<string>>(
    sameStatement ? sameStatement.selected : new Set(),
  );
  const [cell, setCell] = useState<CellAddress | null>(sameStatement ? sameStatement.cell : null);
  const [error, setErrorState] = useState(sameStatement ? sameStatement.error : '');
  const [inspectorOpen, setInspectorOpen] = useState(restored?.inspectorOpen ?? false);
  const [statsOpen, setStatsOpen] = useState(restored?.statsOpen ?? false);
  const [chartOpen, setChartOpen] = useState(restored?.chartOpen ?? false);
  const [activeExtensionView, setActiveExtensionView] = useState<string | null>(
    restored?.activeExtensionView ?? null,
  );
  const focusFrame = useRef<number | null>(null);
  const selectionAnchor = useRef<string | null>(
    sameStatement ? sameStatement.selectionAnchor : null,
  );
  const overlaysRef = useRef(resetOverlays);
  const viewportMeta = useRef<{
    viewportKey: string;
    scrollPosition: MutableRefObject<{ scrollTop: number; scrollLeft: number }> | null;
  }>({ viewportKey: restored?.viewportKey ?? '', scrollPosition: null });

  const setError = useCallback(
    (value: string) => {
      setErrorState(value);
      const session = sessions.get(sessionId);
      if (session) session.error = value;
    },
    [sessionId, sessions],
  );

  const session = useRef<GridSession>(null!);
  useLayoutEffect(() => {
    overlaysRef.current = resetOverlays;
  });
  useLayoutEffect(() => {
    session.current = {
      statement,
      copyFormat,
      search,
      resultPage,
      pageSize,
      sort,
      hiddenColumns,
      selectionMode,
      cellAnchor,
      columnSelection,
      selected,
      cell,
      selectionAnchor: selectionAnchor.current,
      viewportKey: viewportMeta.current.viewportKey,
      scrollTop: 0,
      scrollLeft: 0,
      error,
      inspectorOpen,
      statsOpen,
      chartOpen,
      activeExtensionView,
    };
  });
  useLayoutEffect(
    () => () => {
      sessions.set(sessionId, {
        ...session.current,
        ...(viewportMeta.current.scrollPosition?.current ?? {}),
      });
    },
    [sessionId, sessions],
  );

  const previousStatement = useRef(statement);
  useEffect(
    () => () => {
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    },
    [],
  );
  useEffect(() => {
    if (previousStatement.current === statement) return;
    previousStatement.current = statement;
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = null;
    overlaysRef.current();
    setCell(null);
    setError('');
    setSelected(new Set());
    setColumnSelection(null);
    setCellAnchor(null);
    setSelectionMode('cells');
    selectionAnchor.current = null;
  }, [statement, setError]);

  function resetSelection(clearEditor?: () => void) {
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = null;
    setCell(null);
    setCellAnchor(null);
    setSelected(new Set());
    setColumnSelection(null);
    setSelectionMode('cells');
    clearEditor?.();
    selectionAnchor.current = null;
  }

  return {
    restored,
    copyFormat,
    setCopyFormat,
    search,
    setSearch,
    resultPage,
    setResultPage,
    pageSize,
    setPageSize,
    sort,
    setSort,
    hiddenColumns,
    setHiddenColumns,
    selectionMode,
    setSelectionMode,
    cellAnchor,
    setCellAnchor,
    columnSelection,
    setColumnSelection,
    selected,
    setSelected,
    cell,
    setCell,
    error,
    setError,
    inspectorOpen,
    setInspectorOpen,
    statsOpen,
    setStatsOpen,
    chartOpen,
    setChartOpen,
    activeExtensionView,
    setActiveExtensionView,
    focusFrame,
    selectionAnchor,
    viewportMeta,
    resetSelection,
  };
}
