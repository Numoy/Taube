import { describe, expect, it } from 'vitest';
import type { PinnedResultRecipe, StatementResult } from '../../src/shared/types';
import {
  coldPinnedResults,
  orderedPinnedRecipes,
  resultStatementSqls,
  pinnedRecipesAfterPage,
  pinnedOriginalSql,
} from '../../src/renderer/grid/pinnedResults';
import { replaceResultTabs } from '../../src/renderer/grid/ResultTabs';

const recipe = (id: string, sql: string): PinnedResultRecipe => ({
  id,
  sql,
  sourceId: 'source',
  sourceTarget: 'target',
  schemaName: 'public',
  caption: 'public.birds',
  spec: {
    sql,
    boundSql: sql,
    searchPath: 'public',
    offset: 100,
    limit: 10,
    sort: [{ column: 'id', direction: 'desc' }],
  },
});

describe('pinned result recipes', () => {
  it('leaves existing recipes untouched when a result has no server page or no pin', () => {
    const stored = [recipe('birds', 'SELECT * FROM public.birds')];
    const result: StatementResult = {
      command: 'SELECT',
      columns: [],
      rows: [],
      rowCount: 0,
      truncated: false,
    };
    const tab = { pinnedResultRecipes: stored, resultRecipeIds: ['birds', null] };
    expect(pinnedRecipesAfterPage(tab, 0, result)).toBe(stored);
    const page = { token: 'other', offset: 50, limit: 50, totalRows: 50, hasNext: false, sort: [] };
    expect(pinnedRecipesAfterPage(tab, 1, { ...result, page })).toBe(stored);
    expect(orderedPinnedRecipes({})).toEqual([]);
  });
  it('keeps the reviewable original SQL separate from the native restoration query', () => {
    const native = recipe('related', 'SELECT * FROM public.birds');
    const originalSql = "SELECT * FROM public.birds WHERE id = E'1';";
    const related = { ...native, originalSql };
    const cold = coldPinnedResults([related, native]);
    expect(pinnedOriginalSql(related)).toBe(originalSql);
    expect(cold.resultSqls).toEqual({ 0: originalSql, 1: native.sql });
    expect(related.spec?.sql).toBe(related.sql);
    expect(
      orderedPinnedRecipes({
        pinnedResultRecipes: [related],
        resultRecipeIds: ['related'],
        pinnedResults: [0],
      })[0].originalSql,
    ).toBe(originalSql);
  });
  it('synchronizes returned page bounds for the exact recipe without changing its query or another pin', () => {
    const first = recipe('first', 'SELECT * FROM public.birds'),
      second = recipe('second', 'SELECT * FROM public.birds WHERE id = 2');
    const statement: StatementResult = {
      command: 'SELECT',
      columns: [{ name: 'id', dataTypeId: 23 }],
      rows: [],
      rowCount: 2,
      truncated: false,
      page: {
        token: 'live',
        offset: 0,
        limit: 10,
        totalRows: 2,
        hasNext: false,
        sort: [{ column: 0, direction: 'desc' }],
      },
    };
    const updated = pinnedRecipesAfterPage(
      { pinnedResultRecipes: [first, second], resultRecipeIds: ['first', 'second'] },
      0,
      statement,
    )!;
    expect(updated[0]).toEqual({ ...first, spec: { ...first.spec!, offset: 0, limit: 10 } });
    expect(updated[1]).toBe(second);
    expect(first.spec?.offset).toBe(100);
  });
  it('saves changed sorting and filters by column name and clears them when the server page clears them', () => {
    const first = recipe('first', 'SELECT id, note FROM public.birds');
    const second = recipe('second', 'SELECT id FROM public.birds WHERE id = 2');
    const tab = { pinnedResultRecipes: [first, second], resultRecipeIds: ['first', 'second'] };
    const statement: StatementResult = {
      command: 'SELECT',
      columns: [
        { name: 'id', dataTypeId: 23 },
        { name: 'note', dataTypeId: 25 },
      ],
      rows: [],
      rowCount: 0,
      truncated: false,
      page: {
        token: 'live',
        offset: 0,
        limit: 500,
        totalRows: 0,
        hasNext: false,
        sort: [{ column: 1, direction: 'asc' }],
        filters: [
          { column: 0, operator: 'between', value: '10', upper: '99' },
          { column: 1, operator: 'isNotNull' },
        ],
      },
    };
    const updated = pinnedRecipesAfterPage(tab, 0, statement)!;
    expect(updated[0].spec).toEqual({
      ...first.spec,
      offset: 0,
      limit: 500,
      sort: [{ column: 'note', direction: 'asc' }],
      filters: [
        { column: 'id', operator: 'between', value: '10', upper: '99' },
        { column: 'note', operator: 'isNotNull' },
      ],
    });
    expect(updated[1]).toBe(second);
    const cleared = pinnedRecipesAfterPage({ ...tab, pinnedResultRecipes: updated }, 0, {
      ...statement,
      page: { ...statement.page!, sort: [], filters: [] },
    })!;
    expect(cleared[0].spec).toEqual({ ...updated[0].spec, sort: [], filters: [] });
    expect(cleared[1]).toBe(second);
  });
  it('captures each original statement when parsed spans match returned results, including quoted semicolons', () => {
    const first = "SELECT 'bird; one';",
      second = 'SELECT id FROM public.birds WHERE id = 2;';
    expect(resultStatementSqls(`${first}\n${second}`, 2)).toEqual([first, second]);
  });
  it('keeps the complete submitted script when result-to-statement mapping is ambiguous', () => {
    const query = 'SELECT 1; SELECT 2;';
    expect(resultStatementSqls(query, 1)).toEqual([query]);
    expect(resultStatementSqls(query, 3)).toEqual([query, query, query]);
  });
  it('builds disconnected placeholders with independent query identities and no rows or capabilities', () => {
    const first = recipe('first', 'SELECT * FROM public.birds WHERE id = 1');
    const second = {
      ...recipe('second', 'SELECT * FROM public.birds WHERE id = 2'),
      title: 'Bird two',
    };
    const cold = coldPinnedResults([first, second]);
    expect(cold.result?.statements.map((result) => result.rows)).toEqual([[], []]);
    expect(cold.result?.statements.every((result) => !result.edit && !result.page)).toBe(true);
    expect(cold.resultRecipeIds).toEqual(['first', 'second']);
    expect(cold.resultIds).toEqual(['local:first', 'local:second']);
    expect(cold.resultTitles).toEqual({ 1: 'Bird two' });
    expect(cold.resultSqls).toEqual({ 0: first.sql, 1: second.sql });
    expect(cold.coldResultRecipes).toEqual(['first', 'second']);
  });
  it('persists visual order and excludes unpinned or closed recipes', () => {
    const first = recipe('first', 'SELECT 1'),
      second = recipe('second', 'SELECT 2');
    const tab = {
      pinnedResultRecipes: [first, second],
      resultRecipeIds: ['second', 'first'],
      pinnedResults: [0, 1],
    };
    expect(orderedPinnedRecipes(tab)).toEqual([second, first]);
    expect(orderedPinnedRecipes({ ...tab, hiddenResults: [0] })).toEqual([first]);
    expect(orderedPinnedRecipes({ ...tab, pinnedResults: [0] })).toEqual([second]);
  });
  it('keeps each retained recipe and its original SQL when another result executes', () => {
    const first = recipe('first', 'SELECT * FROM public.birds WHERE id = 1');
    const previous = coldPinnedResults([first]);
    const next = replaceResultTabs(
      {
        statements: [{ command: 'SELECT', columns: [], rows: [], rowCount: 0, truncated: false }],
        notices: [],
        durationMs: 1,
      },
      previous,
      'SELECT * FROM public.birds WHERE id = 2',
    );
    expect(next.resultRecipeIds).toEqual(['first', null]);
    expect(next.resultSqls).toEqual({ 0: first.sql, 1: 'SELECT * FROM public.birds WHERE id = 2' });
  });
});
