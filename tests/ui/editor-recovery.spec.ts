import type { EditorViewState, WorkspaceState } from '../../src/shared/types';
import { expect, test } from './fixture';

test('restart restores the exact SQL selection and both scroll axes without executing SQL', async ({
  page,
}) => {
  const sql = Array.from(
    { length: 180 },
    (_, index) => `SELECT ${index + 1}, '${'column'.repeat(40)}';`,
  ).join('\n');
  const head = sql.indexOf('SELECT 20');
  const editorView: EditorViewState = {
    ranges: [{ anchor: head + 9, head }],
    mainIndex: 0,
    scrollTop: 1500,
    scrollLeft: 180,
  };
  await page.evaluate(
    ({ sql, editorView }) => {
      const workspace: WorkspaceState = {
        version: 1,
        activeProjectId: 'default',
        projects: [
          {
            id: 'default',
            name: 'Default',
            profiles: [],
            tabs: [
              { id: 'default-query', name: 'Query 1', sql, savedSql: sql, path: null, editorView },
            ],
            activeTabId: 'default-query',
            history: [],
          },
        ],
      };
      localStorage.setItem('test-workspace', JSON.stringify(workspace));
    },
    { sql, editorView },
  );
  await page.reload();
  await expect(page.locator('.cursor-position')).toHaveText('Ln 20, Col 1');
  const scroller = page.locator('.editor-panel .cm-scroller');
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(1400);
  await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(170);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('edit.copy'),
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('SELECT 20');
  await scroller.evaluate((element) => {
    element.scrollTop = 2300;
    element.scrollLeft = 240;
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const workspace = JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState;
        return workspace.projects.find((value) => value.id === workspace.activeProjectId)!.tabs[0]
          .editorView?.scrollTop;
      }),
    )
    .toBeGreaterThan(2200);
  await page.reload();
  await expect(page.locator('.cursor-position')).toHaveText('Ln 20, Col 1');
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(2200);
  await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(230);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
});

test('tab switching preserves live undo and saves the latest caret after repeated remounts', async ({
  page,
}) => {
  await page.evaluate(() => {
    const workspace: WorkspaceState = {
      version: 1,
      activeProjectId: 'default',
      projects: [
        {
          id: 'default',
          name: 'Default',
          profiles: [],
          tabs: [
            {
              id: 'first-query',
              name: 'Query 1',
              sql: 'SELECT 100;',
              savedSql: 'SELECT 100;',
              path: null,
            },
            {
              id: 'second-query',
              name: 'Query 2',
              sql: 'SELECT 200;',
              savedSql: 'SELECT 200;',
              path: null,
            },
          ],
          activeTabId: 'second-query',
          history: [],
        },
      ],
    };
    localStorage.setItem('test-workspace', JSON.stringify(workspace));
  });
  await page.reload();
  for (const suffix of [' first', ' second']) {
    await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(suffix);
    await page.keyboard.press('Meta+z');
    await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 100;');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click();
  }
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(page.locator('.cursor-position')).toHaveText('Ln 1, Col 3');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const workspace = JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState;
        return workspace.projects.find((value) => value.id === workspace.activeProjectId)!.tabs[0]
          .editorView?.ranges;
      }),
    )
    .toEqual([{ anchor: 2, head: 2 }]);
  await page.reload();
  await expect(page.locator('.cursor-position')).toHaveText('Ln 1, Col 3');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 100;');
});
