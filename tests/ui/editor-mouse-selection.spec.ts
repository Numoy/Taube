import { editorText, expect, test } from './fixture';
import type { Page } from '@playwright/test';
import { editGridCell, gridMode, gridSnapshot, openEditableGrid } from './gridSupport';

async function point(page: Page, line: number, offset: number) {
  return page
    .locator('.cm-line')
    .nth(line)
    .evaluate((element, offset) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode(),
        remaining = offset;
      while (node && remaining > (node.textContent?.length ?? 0)) {
        remaining -= node.textContent?.length ?? 0;
        node = walker.nextNode();
      }
      if (!node) throw new Error('SQL coordinate is outside the rendered line.');
      const range = document.createRange();
      range.setStart(node, remaining);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return { x: rect.x, y: rect.y + rect.height / 2 };
    }, offset);
}

async function drag(
  page: Page,
  from: { line: number; offset: number },
  to: { line: number; offset: number },
) {
  const start = await point(page, from.line, from.offset),
    end = await point(page, to.line, to.offset);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
}

async function copiedSelection(page: Page, text: string) {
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
    .toBe(text);
}

test('mouse drags select exact SQL forwards and backwards after another tool window owns focus', async ({
  page,
}) => {
  const sql =
    'SELECT customer_id, display_name FROM customers;\nSELECT order_id, customer_id FROM orders;';
  await editorText(page, sql);
  await drag(page, { line: 0, offset: 7 }, { line: 0, offset: 18 });
  await copiedSelection(page, 'customer_id');
  await page.getByRole('button', { name: 'Projects', exact: true }).focus();
  await drag(page, { line: 1, offset: 28 }, { line: 1, offset: 7 });
  await copiedSelection(page, 'order_id, customer_id');
  expect((await page.locator('.cm-line').allTextContents()).join('\n')).toBe(sql);
});

test('multi-line mouse selection and Shift-click extension preserve exact query text', async ({
  page,
}) => {
  const sql = 'SELECT customer_id, display_name\nFROM customers\nWHERE customer_id > 10;';
  await editorText(page, sql);
  await drag(page, { line: 0, offset: 7 }, { line: 2, offset: 5 });
  await copiedSelection(page, 'customer_id, display_name\nFROM customers\nWHERE');
  const end = await point(page, 2, 17);
  await page.keyboard.down('Shift');
  await page.mouse.click(end.x, end.y);
  await page.keyboard.up('Shift');
  await copiedSelection(page, 'customer_id, display_name\nFROM customers\nWHERE customer_id');
});

test('mouse selection works across SQL tokens after editor history and cursor updates rerender the workspace', async ({
  page,
}) => {
  await editorText(page, "SELECT 123, 'hello', customer_id FROM customers;");
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.getByRole('textbox', { name: 'SQL editor' }).press('End');
    await drag(page, { line: 0, offset: 7 }, { line: 0, offset: 32 });
    await copiedSelection(page, "123, 'hello', customer_id");
  }
});

test('pending grid submission keeps query text selectable while transaction actions remain protected', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editorText(page, 'SELECT customer_id, display_name FROM customers;');
  await editGridCell(page, 0, 1, 'display_name', 'Pending submission');
  await gridMode(page, 'hold');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancel operation', exact: true })).toBeVisible();
  await drag(page, { line: 0, offset: 7 }, { line: 0, offset: 18 });
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeFocused();
  await copiedSelection(page, 'customer_id');
  await page
    .locator('.cm-line')
    .first()
    .click({ button: 'right', position: { x: 88, y: 8 } });
  const menu = page.getByRole('menu', { name: 'SQL editor actions', exact: true });
  await expect(menu.getByRole('menuitem', { name: 'Cut', exact: true })).toBeDisabled();
  await expect(menu.getByRole('menuitem', { name: 'Execute', exact: true })).toBeDisabled();
  await menu.getByRole('menuitem', { name: 'Copy', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied,
      ),
    )
    .toEqual(['customer_id', 'customer_id']);
  await page.evaluate(() => {
    const host = window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } };
    host.__fieldworkTest.emitMenuAction('edit.selectAll');
  });
  await copiedSelection(page, 'SELECT customer_id, display_name FROM customers;');
  await page.evaluate(() => {
    const host = window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } };
    host.__fieldworkTest.emitMenuAction('run.statement');
    host.__fieldworkTest.emitMenuAction('grid.commit');
    host.__fieldworkTest.emitMenuAction('file.closeTab');
  });
  expect((await gridSnapshot(page)).submits).toHaveLength(1);
  expect((await gridSnapshot(page)).finishes).toHaveLength(0);
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel operation', exact: true }).click();
  await expect(page.getByText('1 pending row', { exact: true })).toBeVisible();
});
