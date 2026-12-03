import { connect, editorText, expect, test } from './fixture';
import { editGridCell, gridCell, gridSnapshot, menuAction, openEditableGrid } from './gridSupport';

test('Services follows query output automatically and remembers an explicit project layout', async ({
  page,
}) => {
  await connect(page);
  const dock = page.getByRole('region', { name: 'Services', exact: true });
  const toggle = page.getByRole('button', { name: 'Services', exact: true });
  await expect(dock).toHaveCount(0);
  await editorText(page, 'SELECT 1;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(dock).toBeVisible();
  await dock.getByRole('button', { name: 'Hide Services', exact: true }).click();
  await editorText(page, 'SELECT 2;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { executed: string[] } }
        ).__fieldworkTest.executed.at(-1),
      ),
    )
    .toBe('SELECT 2;');
  await expect(dock).toHaveCount(0);
  await toggle.click();
  await page.reload();
  await expect(dock).toBeVisible();
  await page.getByRole('button', { name: 'Services view options' }).click();
  await page.getByText('Show automatically for query results', { exact: true }).click();
  await expect(dock).toHaveCount(0);
});

test('Services spans the workspace below both Database Explorer and the SQL editor', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.setViewportSize({ width: 1512, height: 890 });
  const layout = await page.locator('.workspace-panels').evaluate((element) => {
    const box = (selector: string) => {
      const { left, top, right, bottom, width } = element
        .querySelector(selector)!
        .getBoundingClientRect();
      return { left, top, right, bottom, width };
    };
    return {
      top: box('.workspace-top'),
      explorer: box('.sidebar'),
      editor: box('.main-workspace'),
      dock: box('.services-dock'),
      dockInset: element.querySelector('.services-dock')!.clientLeft,
      tree: box('.services-tree-panel'),
      results: box('.results-panel'),
    };
  });
  expect(layout.dock.left).toBe(layout.top.left);
  expect(layout.dock.right).toBe(layout.top.right);
  expect(layout.dock.top).toBeGreaterThanOrEqual(layout.explorer.bottom);
  expect(layout.dock.top).toBeGreaterThanOrEqual(layout.editor.bottom);
  expect(layout.dock.width).toBeGreaterThan(layout.editor.width + 200);
  expect(layout.tree.left).toBe(layout.dock.left + layout.dockInset);
  expect(layout.results.left).toBeGreaterThan(layout.tree.right);
  await expect(page.getByRole('tree', { name: 'Query sessions', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Query output', exact: true })).toBeVisible();
});

test('Services groups executed consoles by source and selecting a session restores its SQL without execution', async ({
  page,
}) => {
  await openEditableGrid(page);
  const originalSql = 'SELECT id, display_name, email FROM public.customers;';
  const secondSql = 'SELECT id, display_name, email FROM public.customers WHERE id > 1;';
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, secondSql);
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  const sessions = page.getByRole('tree', { name: 'Query sessions', exact: true });
  await expect(sessions.getByRole('treeitem', { name: 'Database', exact: true })).toHaveAttribute(
    'aria-level',
    '1',
  );
  await expect(
    sessions.getByRole('treeitem', { name: 'Verification workspace', exact: true }),
  ).toHaveAttribute('aria-level', '2');
  const first = sessions.getByRole('treeitem', { name: 'Session Query 1', exact: true });
  const second = sessions.getByRole('treeitem', { name: 'Session Query 2', exact: true });
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await first.click();
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    originalSql,
  );
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await second.click();
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    secondSql,
  );
  expect((await gridSnapshot(page)).executions).toEqual([originalSql, secondSql]);
});

test('Output and hiding Services preserve a pending row edit and leave Commit available when restored', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Draft survives Services');
  await page.getByRole('tab', { name: 'Query output', exact: true }).click();
  await expect(page.locator('.service-result-content')).toBeHidden();
  const output = page.getByRole('log', { name: 'Query output log', exact: true });
  await expect(output).toContainText('SELECT id, display_name, email FROM public.customers;');
  await expect(output).toContainText('SELECT · 2 rows in matching result');
  await expect(output).toContainText('Completed in 12 ms');
  await page.locator('.result-tabs [role=tab]').first().click();
  await expect(gridCell(page, 0, 1)).toHaveText('Draft survives Services');
  await expect(page.getByRole('button', { name: 'Commit transaction', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Hide Services', exact: true }).click();
  await expect(page.locator('.services-dock')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toBeVisible();
  await menuAction(page, 'view.toggleResults');
  await expect(gridCell(page, 0, 1)).toHaveText('Draft survives Services');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Draft survives Services');
  const snapshot = await gridSnapshot(page);
  expect(snapshot.committed[0][1]).toBe('Draft survives Services');
  expect(snapshot.finishes).toEqual([true]);
  expect(snapshot.executions).toHaveLength(1);
});

test('Services splitters resize the dock and its session tree independently from the Explorer', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.setViewportSize({ width: 1512, height: 890 });
  const explorer = page.locator('.sidebar');
  const explorerWidth = (await explorer.boundingBox())!.width;
  const horizontal = page.getByRole('separator', { name: 'Resize query results', exact: true });
  const vertical = page.getByRole('separator', { name: 'Resize Services tree', exact: true });
  const editorBefore = Number(await horizontal.getAttribute('aria-valuenow'));
  const treeBefore = Number(await vertical.getAttribute('aria-valuenow'));
  const topBefore = (await page.locator('.workspace-top').boundingBox())!.height;
  const treeWidthBefore = (await page.locator('.services-tree-width').boundingBox())!.width;
  await horizontal.focus();
  await page.keyboard.press('ArrowDown');
  await expect(horizontal).toHaveAttribute('aria-valuenow', String(editorBefore + 5));
  expect((await page.locator('.workspace-top').boundingBox())!.height).toBeGreaterThan(topBefore);
  await vertical.focus();
  await page.keyboard.press('ArrowRight');
  await expect(vertical).toHaveAttribute('aria-valuenow', String(treeBefore + 20));
  expect((await page.locator('.services-tree-width').boundingBox())!.width).toBe(
    treeWidthBefore + 20,
  );
  expect((await explorer.boundingBox())!.width).toBe(explorerWidth);
  await page.keyboard.press('ArrowLeft');
  await expect(vertical).toHaveAttribute('aria-valuenow', String(treeBefore));
  await horizontal.focus();
  await page.keyboard.press('ArrowUp');
  await expect(horizontal).toHaveAttribute('aria-valuenow', String(editorBefore));
});

test('Services supports keyboard grouping and search without running or closing a query', async ({
  page,
}) => {
  await openEditableGrid(page);
  const tree = page.getByRole('tree', { name: 'Query sessions', exact: true });
  const database = tree.getByRole('treeitem', { name: 'Database', exact: true });
  const session = tree.getByRole('treeitem', { name: 'Session Query 1', exact: true });
  await database.focus();
  await page.keyboard.press('End');
  await expect(session).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(
    tree.getByRole('treeitem', { name: 'Verification workspace', exact: true }),
  ).toBeFocused();
  await expect(session).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(session).toBeVisible();
  await page.getByRole('button', { name: 'Collapse all services', exact: true }).click();
  await expect(tree.getByRole('treeitem')).toHaveCount(1);
  await expect(database).toHaveAttribute('tabindex', '0');
  await page.getByRole('button', { name: 'Expand all services', exact: true }).click();
  await expect(session).toBeVisible();
  await page.getByRole('button', { name: 'Find service', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search services', exact: true }).fill('missing console');
  await expect(page.getByText('No matching sessions.', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Search services', exact: true }).press('Escape');
  await expect(session).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect((await gridSnapshot(page)).executions).toHaveLength(1);
});

test('the Services dock and transaction controls fit their minimum height at compact and tall sizes in both themes', async ({
  page,
}) => {
  await openEditableGrid(page);
  for (const viewport of [
    { width: 900, height: 650 },
    { width: 900, height: 680 },
    { width: 1512, height: 890 },
  ]) {
    await page.setViewportSize(viewport);
    await page.getByRole('separator', { name: 'Resize query results', exact: true }).focus();
    for (let step = 0; step < 10; step++) await page.keyboard.press('ArrowDown');
    for (const theme of ['dark', 'light']) {
      if ((await page.locator('html').getAttribute('data-theme')) !== theme)
        await page.getByRole('button', { name: `Switch to ${theme} theme`, exact: true }).click();
      await expect(
        page.getByRole('treeitem', { name: 'Session Query 1', exact: true }),
      ).toBeInViewport();
      await expect(page.getByRole('tab', { name: 'Query output', exact: true })).toBeInViewport();
      await expect(
        page.getByRole('button', { name: 'Hide Services', exact: true }),
      ).toBeInViewport();
      await expect(
        page.getByRole('button', { name: 'Commit transaction', exact: true }),
      ).toBeInViewport();
      await expect(
        page.getByRole('button', { name: 'Rollback transaction', exact: true }),
      ).toBeInViewport();
      const layout = await page.locator('.workspace-panels').evaluate((element) => {
        const dock = element.querySelector('.services-dock')!.getBoundingClientRect();
        const status = document.querySelector('.statusbar')!.getBoundingClientRect();
        return {
          dockBottom: dock.bottom,
          statusTop: status.top,
          pageWidth: document.documentElement.scrollWidth,
          viewportWidth: innerWidth,
        };
      });
      expect(layout.dockBottom).toBeLessThanOrEqual(layout.statusTop);
      expect(layout.pageWidth).toBeLessThanOrEqual(layout.viewportWidth);
    }
  }
});
