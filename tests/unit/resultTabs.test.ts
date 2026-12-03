import { describe, expect, it } from 'vitest';
import type { QueryResult, StatementResult } from '../../src/shared/types';
import {
  replaceResultTabs,
  resultSelectionAfterClose,
  resultTabContextEntries,
  resultTabTitle,
} from '../../src/renderer/grid/ResultTabs';

const statement: StatementResult = {
  command: 'SELECT',
  columns: [{ name: 'id', dataTypeId: 23 }],
  rows: [['1']],
  rowCount: 1,
  truncated: false,
};
const query: QueryResult = { statements: [statement], notices: [], durationMs: 1 };

describe('result tab identity and actions', () => {
  it('uses verified table metadata for captions and keeps explicit user names', () => {
    const table = {
      ...statement,
      edit: { token: 'edit', resultId: 'result', schema: 'public', table: 'birds', columns: [] },
    };
    expect(resultTabTitle(table, 0)).toBe('public.birds');
    expect(resultTabTitle(table, 0, 'Review')).toBe('Review');
    expect(resultTabTitle(statement, 2)).toBe('Result 3');
  });
  it('orders close actions before pin and rename', () => {
    const entries = resultTabContextEntries(2, false, true, 1);
    expect(entries.filter((entry) => !entry.separator).map((entry) => entry.label)).toEqual([
      'Close',
      'Close Others',
      'Close All',
      'Close All but Pinned',
      'Pin Tab',
      'Rename Tab',
    ]);
    expect(entries.find((entry) => entry.id === 'result.pin')?.checked).toBe(true);
    expect(entries.find((entry) => entry.id === 'result.close')?.keybinding).toBe('Meta+W');
    expect(
      resultTabContextEntries(1, true, false, 0)
        .filter((entry) => entry.id.startsWith('result.close'))
        .every((entry) => entry.disabled),
    ).toBe(true);
    expect(entries.find((entry) => entry.id === 'result.rename')?.shortcut).toBeUndefined();
  });
  it('keeps the active result when another closes and chooses the neighboring surviving result', () => {
    expect(resultSelectionAfterClose([0, 1, 2, 3], 2, [0])).toBe(2);
    expect(resultSelectionAfterClose([0, 1, 2, 3], 2, [2])).toBe(3);
    expect(resultSelectionAfterClose([0, 1, 2], 2, [2])).toBe(1);
    expect(resultSelectionAfterClose([0], 0, [0])).toBeNull();
  });
  it('preserves live pinned and renamed result identities and capabilities while selecting the new result', () => {
    const old = {
      ...statement,
      edit: {
        token: 'old-edit',
        resultId: 'old-result',
        schema: 'public',
        table: 'birds',
        columns: [],
      },
      page: { token: 'old-page', offset: 0, limit: 500, totalRows: 1, hasNext: false, sort: [] },
    };
    const replacement = replaceResultTabs(query, {
      result: { ...query, statements: [old, statement, statement, statement] },
      pinnedResults: [0, 3],
      hiddenResults: [3],
      resultTitles: { 1: 'Named result' },
      resultSequence: 4,
      resultIds: ['old-result', 'local:named', 'local:discarded', 'local:closed'],
    });
    expect(replacement.result.statements).toHaveLength(3);
    expect(replacement.result.statements[0]).toBe(old);
    expect(replacement.result.statements[0].edit).toBe(old.edit);
    expect(replacement.result.statements[0].page).toBe(old.page);
    expect(replacement.result.statements[0].readOnlyReason).toBeUndefined();
    expect(replacement.result.statements[2]).toBe(statement);
    expect(replacement.pinnedResults).toEqual([0]);
    expect(replacement.retainedResults).toEqual([0, 1]);
    expect(replacement.resultTitles).toEqual({ 1: 'Named result' });
    expect(replacement.resultCaptions[2]).toBe('Result 5');
    expect(replacement.selectedIndex).toBe(2);
    expect(replacement.resultIds.slice(0, 2)).toEqual(['old-result', 'local:named']);
    expect(replacement.resultIds[2]).toMatch(/^local:/);
  });
});
