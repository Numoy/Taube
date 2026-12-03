import type { ProjectTab, SchemaInfo, WorkspaceState } from '../../src/shared/types';
import { expect, test } from './fixture';
import { gridCell, gridSnapshot, installGridFixture, openEditableGrid } from './gridSupport';

async function savedActiveTab(page: Parameters<typeof gridSnapshot>[0]): Promise<ProjectTab> {
  return page.evaluate(() => {
    const workspace = JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState;
    const project = workspace.projects.find((project) => project.id === workspace.activeProjectId)!;
    return project.tabs.find((tab) => tab.id === project.activeTabId)!;
  });
}
async function pinActiveResult(page: Parameters<typeof gridSnapshot>[0]) {
  const tab = page.locator('.result-tabs [role=tab]').first();
  await tab.click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Pin Tab', exact: true }).click();
  await expect(tab.getByLabel('Pinned result', { exact: true })).toBeVisible();
  await expect.poll(async () => (await savedActiveTab(page)).pinnedResultRecipes?.length).toBe(1);
}

test('a related pin retains its reviewable SQL through paging and restart while its native filtered recipe restores independently', async ({
  page,
}) => {
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'save_workspace') {
        const workspace = args?.workspace as WorkspaceState;
        for (const project of workspace.projects)
          for (const tab of project.tabs)
            for (const recipe of tab.pinnedResultRecipes ?? [])
              if (recipe.spec && recipe.spec.sql !== recipe.sql)
                throw 'A pinned result must retain its original query consistently.';
      }
      const response = await invoke(command, args);
      return command === 'get_schema' || command === 'introspect_source'
        ? {
            ...(response as SchemaInfo),
            foreignKeys: [
              {
                schema: 'public',
                table: 'customers',
                columns: ['id'],
                referencedSchema: 'public',
                referencedTable: 'customers',
                referencedColumns: ['id'],
              },
            ],
          }
        : response;
    };
  });
  await openEditableGrid(page, false, 12);
  await gridCell(page, 0, 0).click();
  await page.getByRole('button', { name: 'Record inspector', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Record inspector', exact: true });
  await inspector
    .locator('.record-inspector-relationship-group')
    .filter({ has: page.getByRole('heading', { name: 'Referenced rows', exact: true }) })
    .getByRole('button')
    .click();
  const relatedSql = 'SELECT *\nFROM "public"."customers"\nWHERE "id" = E\'1\';';
  await expect(page.locator('.cm-content .cm-line')).toHaveText(relatedSql.split('\n'));
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await expect(page.getByText('1 database condition applied · 1 matching rows')).toBeVisible();
  await pinActiveResult(page);
  await page.getByLabel('Result page size', { exact: true }).selectOption('10');
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await expect
    .poll(async () => (await savedActiveTab(page)).pinnedResultRecipes?.[0])
    .toMatchObject({
      originalSql: relatedSql,
      sql: 'SELECT * FROM "public"."customers";',
      spec: {
        sql: 'SELECT * FROM "public"."customers";',
        limit: 10,
        sort: [{ column: 'id', direction: 'asc' }],
        filters: [{ column: 'id', operator: 'eq', value: '1' }],
      },
    });
  await page.keyboard.press('Meta+,');
  const preferences = page.getByRole('dialog', { name: 'Preferences', exact: true });
  await preferences.getByLabel('Default rows per page', { exact: true }).selectOption('1000');
  await preferences.getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();
  await expect(page.locator('.pinned-result-placeholder pre')).toHaveText(relatedSql);
  await installGridFixture(page, false, 12);
  await page.getByRole('button', { name: 'Load Result', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await expect(page.getByLabel('Result page size', { exact: true })).toHaveValue('10');
  await expect(page.getByText('1 database condition applied · 1 matching rows')).toBeVisible();
  expect((await gridSnapshot(page)).restores[0]).toMatchObject({
    limit: 10,
    filters: [{ column: 'id', operator: 'eq', value: '1' }],
  });
  expect((await gridSnapshot(page)).executions).toEqual([]);
  await page.reload();
  await expect(page.locator('.pinned-result-placeholder pre')).toHaveText(relatedSql);
  await installGridFixture(page, false, 12);
  await page.getByRole('button', { name: 'Open Original SQL', exact: true }).click();
  await expect(page.locator('.cm-content .cm-line')).toHaveText(relatedSql.split('\n'));
  expect((await gridSnapshot(page)).executions).toEqual([]);
  expect((await gridSnapshot(page)).restores).toEqual([]);
});

test('manual grid filters persist separately without rewriting an ordinary pin’s original SQL', async ({
  page,
}) => {
  await openEditableGrid(page, false, 12);
  const original = await page.getByRole('textbox', { name: 'SQL editor', exact: true }).innerText();
  await pinActiveResult(page);
  await page.getByRole('button', { name: 'Database row filters', exact: true }).click();
  const filters = page.getByRole('dialog', { name: 'Database row filters', exact: true });
  await filters.getByRole('button', { name: 'Add condition', exact: true }).click();
  await filters.getByLabel('Filter 1 column', { exact: true }).selectOption('0');
  await filters.getByLabel('Filter 1 operator', { exact: true }).selectOption('gte');
  await filters.getByLabel('Filter 1 value', { exact: true }).fill('3');
  await filters.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('3');
  await expect
    .poll(async () => (await savedActiveTab(page)).pinnedResultRecipes?.[0])
    .toMatchObject({
      sql: original,
      spec: { filters: [{ column: 'id', operator: 'gte', value: '3' }] },
    });
  await page.reload();
  await expect(page.locator('.pinned-result-placeholder pre')).toHaveText(original);
  await installGridFixture(page, false, 12);
  await page.getByRole('button', { name: 'Load Result', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('3');
  await expect(page.getByText('1 database condition applied · 10 matching rows')).toBeVisible();
  expect((await gridSnapshot(page)).executions).toEqual([]);
});
