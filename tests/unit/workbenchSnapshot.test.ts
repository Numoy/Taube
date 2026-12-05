import { describe, expect, test } from 'vitest';
import type { GridDraft } from '../../src/renderer/grid/gridDrafts';
import type { PinnedResultRecipe } from '../../src/shared/types';
import {
  buildProjectSnapshot,
  createColdSessionTab,
} from '../../src/renderer/app/workbenchSnapshot';
import { newTab, type WorkspaceTab } from '../../src/renderer/app/workspaceTab';

const recipe: PinnedResultRecipe = {
  id: 'pin-1',
  sourceId: 'source-1',
  sourceTarget: 'postgres',
  schemaName: 'public',
  title: 'Customers',
  caption: 'SELECT id, name FROM public.customers ORDER BY id;',
  spec: {
    sql: 'SELECT id, name FROM public.customers ORDER BY id;',
    boundSql: 'SELECT id, name FROM public.customers ORDER BY id;',
    searchPath: 'public',
    offset: 0,
    limit: 200,
    sort: [],
    filters: [],
  },
  sql: 'SELECT id, name FROM public.customers ORDER BY id;',
};

function tabWithResults(): WorkspaceTab {
  return {
    ...newTab(1),
    id: 'tab-1',
    databaseSessionId: 'session-1',
    name: 'Query 1',
    sql: recipe.sql,
    savedSql: recipe.sql,
    dataSourceId: 'source-1',
    schemaName: 'public',
    result: {
      durationMs: 4,
      notices: [],
      statements: [
        {
          command: 'SELECT',
          rowCount: 1,
          columns: [
            { name: 'id', dataTypeId: 23 },
            { name: 'name', dataTypeId: 25 },
          ],
          rows: [[1, 'Ada']],
          truncated: false,
          edit: {
            resultId: 'res-1',
            token: 'edit-token',
            schema: 'public',
            table: 'customers',
            columns: [
              {
                name: 'id',
                primaryKey: true,
                generated: false,
                nullable: false,
                hasDefault: false,
                dataType: 'int4',
              },
              {
                name: 'name',
                primaryKey: false,
                generated: false,
                nullable: false,
                hasDefault: false,
                dataType: 'text',
              },
            ],
          },
          page: {
            token: 'page-token',
            offset: 0,
            limit: 200,
            sort: [],
            filters: [],
            hasNext: false,
            totalRows: 1,
          },
          exportToken: 'export-token',
        },
      ],
    },
    resultIds: ['res-1'],
    pinnedResults: [0],
    resultRecipeIds: [recipe.id],
    pinnedResultRecipes: [recipe],
    resultSql: recipe.sql,
    resultSqls: [recipe.sql],
    error: { message: 'stale error' },
    restoreErrors: { [recipe.id]: 'restore failed' },
  };
}

describe('workbenchSnapshot', () => {
  test('createColdSessionTab keeps rows and strips live tokens when preserveRows is true', () => {
    const tab = tabWithResults();
    const { tab: next, nextSelection } = createColdSessionTab(tab, true, undefined);
    expect(nextSelection).toBeUndefined();
    expect(next.error).toBeNull();
    expect(next.restoreErrors).toEqual({});
    expect(next.retainedResults).toEqual([0]);
    expect(next.coldResultRecipes).toEqual([recipe.id]);
    const statement = next.result!.statements[0];
    expect(statement.rows).toEqual([[1, 'Ada']]);
    expect(statement.edit).toBeNull();
    expect(statement.page).toBeNull();
    expect(statement.exportToken).toBeNull();
    expect(statement.readOnlyReason).toContain('Run this query again');
  });

  test('createColdSessionTab converts live results to cold recipes when preserveRows is false', () => {
    const tab = tabWithResults();
    const { tab: next, nextSelection } = createColdSessionTab(tab, false, {
      output: false,
      index: 0,
    });
    expect(nextSelection).toEqual({ output: false, index: 0 });
    expect(next.result?.statements).toHaveLength(1);
    expect(next.coldResultRecipes).toEqual([recipe.id]);
    expect(next.resultIds?.[0]).toBe(`local:${recipe.id}`);
  });

  test('buildProjectSnapshot excludes definition tabs and captures edits, interrupted txns, and pinned selection', () => {
    const activeTab = tabWithResults();
    const definitionTab: WorkspaceTab = {
      ...newTab(2),
      id: 'def-1',
      definition: {
        target: { kind: 'table', schema: 'public', name: 'customers' },
        title: 'customers',
        sql: 'CREATE TABLE public.customers (id int4);',
        origin: 'catalog',
        declarations: [],
        warnings: [],
        sourceTarget: 'postgres',
      },
    };
    const draft: GridDraft = {
      updated: { 0: { 1: { kind: 'value', value: 'Grace' } } },
      deleted: [],
      inserted: [],
      nextId: 2,
    };
    const snapshot = buildProjectSnapshot({
      profiles: [],
      tabs: [definitionTab, activeTab],
      active: definitionTab,
      serviceOutput: false,
      statementIndex: 0,
      resultSelections: new Map([[activeTab.id, { output: false, index: 0 }]]),
      databaseSessions: new Map([
        [
          'session-1',
          {
            drafts: { current: new Map([['edit-token', draft]]) },
            transactionRef: { current: { state: 'open' } },
          },
        ],
      ]),
      history: [{ sql: 'SELECT 1;', time: '2026-12-04T00:00:00Z', duration: 1 }],
      sidebarWidth: 290,
      schemaCache: {},
    });
    expect(snapshot.activeTabId).toBe(activeTab.id);
    expect(snapshot.tabs).toHaveLength(1);
    expect(snapshot.tabs[0].transactionInterrupted).toBe(true);
    expect(snapshot.tabs[0].selectedPinnedResultId).toBe(recipe.id);
    expect(snapshot.tabs[0].recoveredEdits).toHaveLength(1);
  });
});
