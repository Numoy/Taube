import { useRef, type KeyboardEvent } from 'react';
import { Pin, X } from 'lucide-react';
import { OutputIcon, TableIcon } from '../components/DatabaseIcons';
import type { QueryResult, StatementResult } from '../../shared/types';
import { resultStatementSqls } from './pinnedResults';
import type { MenuEntry } from '../components/Menus';

export interface ResultTabItem {
  result: StatementResult;
  index: number;
}
export type ResultTabAction =
  | 'result.close'
  | 'result.closeOther'
  | 'result.closeAll'
  | 'result.closeUnpinned'
  | 'result.pin'
  | 'result.rename';

export function resultTabTitle(result: StatementResult, index: number, title?: string) {
  return (
    title ??
    (result.columns.length
      ? result.edit
        ? `${result.edit.schema}.${result.edit.table}`
        : `Result ${index + 1}`
      : result.command)
  );
}

export function resultTabContextEntries(
  count: number,
  busy: boolean,
  pinned = false,
  unpinnedCount = count,
): MenuEntry[] {
  return [
    { id: 'result.close', label: 'Close', shortcut: '⌘W', keybinding: 'Meta+W', disabled: busy },
    { id: 'result.closeOther', label: 'Close Others', disabled: busy || count < 2 },
    { id: 'result.closeAll', label: 'Close All', disabled: busy || !count },
    {
      id: 'result.closeUnpinned',
      label: 'Close All but Pinned',
      disabled: busy || !unpinnedCount || count === unpinnedCount,
    },
    { id: 'result-separator', label: '', separator: true },
    { id: 'result.pin', label: 'Pin Tab', checked: pinned, disabled: busy },
    { id: 'result.rename', label: 'Rename Tab', disabled: busy },
  ];
}

export function replaceResultTabs(
  result: QueryResult,
  previous: {
    result: QueryResult | null;
    pinnedResults?: number[];
    hiddenResults?: number[];
    resultTitles?: Record<number, string>;
    resultCaptions?: Record<number, string>;
    resultSequence?: number;
    resultIds?: string[];
    resultRecipeIds?: (string | null)[];
    resultSqls?: Record<number, string>;
  },
  sql = '',
) {
  const retained =
    previous.result?.statements.flatMap((statement, index) =>
      (previous.pinnedResults?.includes(index) || previous.resultTitles?.[index]) &&
      !previous.hiddenResults?.includes(index)
        ? [{ statement, index }]
        : [],
    ) ?? [];
  const statements = retained.map(({ statement }) => statement);
  const resultIds = [
    ...retained.map(
      ({ statement, index }) =>
        previous.resultIds?.[index] ?? statement.edit?.resultId ?? `local:${crypto.randomUUID()}`,
    ),
    ...result.statements.map(
      (statement) => statement.edit?.resultId ?? `local:${crypto.randomUUID()}`,
    ),
  ];
  const resultTitles = Object.fromEntries(
    retained.flatMap(({ index }, position) =>
      previous.resultTitles?.[index] ? [[position, previous.resultTitles[index]]] : [],
    ),
  );
  const resultSequence = (previous.resultSequence ?? 0) + 1;
  const resultCaptions = Object.fromEntries([
    ...retained.map(({ statement, index }, position) => [
      position,
      resultTabTitle(statement, index, previous.resultCaptions?.[index]),
    ]),
    ...result.statements.map((statement, index) => [
      statements.length + index,
      statement.columns.length
        ? statement.edit
          ? `${statement.edit.schema}.${statement.edit.table}`
          : `Result ${resultSequence}${index ? `-${index + 1}` : ''}`
        : statement.command,
    ]),
  ]);
  const resultRecipeIds = [
    ...retained.map(({ index }) => previous.resultRecipeIds?.[index] ?? null),
    ...result.statements.map(() => null),
  ];
  const statementSqls = resultStatementSqls(sql, result.statements.length);
  const resultSqls = Object.fromEntries([
    ...retained.map(({ index }, position) => [position, previous.resultSqls?.[index] ?? '']),
    ...result.statements.map((_, index) => [statements.length + index, statementSqls[index]]),
  ]);
  return {
    resultRecipeIds,
    resultSqls,
    result: { ...result, statements: [...statements, ...result.statements] },
    resultTitles,
    resultCaptions,
    resultSequence,
    hiddenResults: [],
    pinnedResults: retained.flatMap(({ index }, position) =>
      previous.pinnedResults?.includes(index) ? [position] : [],
    ),
    selectedIndex: statements.length,
    retainedResults: statements.map((_, index) => index),
    resultIds,
  };
}

export function resultSelectionAfterClose(indices: number[], current: number, closing: number[]) {
  const remaining = indices.filter((index) => !closing.includes(index));
  if (remaining.includes(current)) return current;
  return remaining.find((index) => index > current) ?? remaining.at(-1) ?? null;
}

export function ResultTabs({
  consoleId,
  items,
  titles,
  pinned,
  resultIds,
  recipeIds,
  selected,
  busy,
  onSelect,
  onClose,
  onContextMenu,
}: {
  consoleId: string;
  items: ResultTabItem[];
  titles?: Record<number, string>;
  pinned?: number[];
  resultIds?: string[];
  recipeIds?: (string | null)[];
  selected: number | null;
  busy: boolean;
  onSelect(index: number | null): void;
  onClose(index: number): void;
  onContextMenu(x: number, y: number, index: number): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const selectedIndex =
    selected !== null && items.some((item) => item.index === selected) ? selected : null;
  function select(index: number | null, focus = false) {
    onSelect(index);
    if (focus)
      requestAnimationFrame(() =>
        root.current
          ?.querySelector<HTMLButtonElement>(
            `[role="tab"][data-result-index="${index ?? 'output'}"]`,
          )
          ?.focus(),
      );
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[role="tab"]');
    if (!target) return;
    const index =
      target.dataset.resultIndex === 'output' ? null : Number(target.dataset.resultIndex);
    if (
      ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      const indices: (number | null)[] = [null, ...items.map((item) => item.index)];
      const position = indices.indexOf(index);
      select(
        indices[
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? indices.length - 1
              : (position + (event.key === 'ArrowRight' ? 1 : -1) + indices.length) % indices.length
        ],
        true,
      );
    } else if (
      (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) &&
      index !== null
    ) {
      event.preventDefault();
      event.stopPropagation();
      const rect = target.getBoundingClientRect();
      onContextMenu(rect.left + 10, rect.bottom, index);
    }
  }
  return (
    <div
      className="result-tab-strip"
      role="tablist"
      aria-label="Query results"
      ref={root}
      onKeyDown={keys}
    >
      <button
        className={`services-output-tab${selectedIndex === null ? ' active' : ''}`}
        role="tab"
        id={`result-tab-${consoleId}-output`}
        aria-label="Query output"
        aria-selected={selectedIndex === null}
        aria-controls={`query-output-${consoleId}`}
        data-result-index="output"
        tabIndex={selectedIndex === null ? 0 : -1}
        onClick={() => select(null)}
      >
        <OutputIcon size={16} />
        Output
      </button>
      <div className="result-tabs">
        {items.map(({ result, index }) => {
          const title = resultTabTitle(result, index, titles?.[index]);
          return (
            <div
              className={`result-tab${selectedIndex === index ? ' active' : ''}`}
              data-pinned={!!pinned?.includes(index)}
              key={recipeIds?.[index] ?? resultIds?.[index] ?? index}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  if (!busy) onClose(index);
                }
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                event.currentTarget.querySelector<HTMLButtonElement>('[role="tab"]')?.focus();
                onContextMenu(event.clientX, event.clientY, index);
              }}
            >
              <button
                className="result-tab-title"
                role="tab"
                id={`result-tab-${consoleId}-${index}`}
                aria-selected={selectedIndex === index}
                aria-controls={`query-result-${consoleId}`}
                data-result-index={index}
                tabIndex={selectedIndex === index ? 0 : -1}
                title={`${title} · ${result.rowCount.toLocaleString()} rows`}
                onClick={() => select(index)}
              >
                {pinned?.includes(index) ? (
                  <Pin size={13} aria-label="Pinned result" />
                ) : (
                  <TableIcon size={16} />
                )}
                <span className="result-tab-name">{title}</span>
              </button>
              <button
                className="result-tab-close"
                aria-label={`Close result ${title}`}
                title="Close (⌘W)"
                tabIndex={-1}
                disabled={busy}
                onClick={(event) => {
                  event.stopPropagation();
                  onClose(index);
                }}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
