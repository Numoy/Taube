import { expect, test } from './fixture';
import { editGridCell, gridCell, gridSnapshot, menuAction, openEditableGrid } from './gridSupport';

const clipboard = (page: Parameters<typeof menuAction>[0]) =>
  page.evaluate(() =>
    (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(-1),
  );

test('Shift-click and Shift-arrows select cell rectangles and a context menu preserves their copy shape', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 1).click();
  await gridCell(page, 1, 2).click({ modifiers: ['Shift'] });
  await expect(page.locator('.editable-grid td[aria-selected="true"]')).toHaveCount(4);
  await gridCell(page, 0, 2).click({ button: 'right' });
  await expect(page.locator('.editable-grid td[aria-selected="true"]')).toHaveCount(4);
  await page.getByRole('menuitem', { name: 'Copy', exact: true }).click();
  await expect
    .poll(() => clipboard(page))
    .toBe('Ada Lovelace\tada@example.test\nGrace Hopper\tNULL');
  await gridCell(page, 0, 1).click();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('.editable-grid td[aria-selected="true"]')).toHaveCount(4);
  await menuAction(page, 'edit.copy');
  await expect
    .poll(() => clipboard(page))
    .toBe('Ada Lovelace\tada@example.test\nGrace Hopper\tNULL');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(page.locator('.editable-grid td[aria-selected="true"]')).toHaveCount(2);
  await menuAction(page, 'edit.copy');
  await expect.poll(() => clipboard(page)).toBe('Ada Lovelace\nGrace Hopper');
});

test('row, column and all-cell shortcuts copy distinct selections and right-click outside chooses its cell', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 1).click();
  await page.keyboard.press('Shift+Space');
  await menuAction(page, 'edit.copy');
  await expect.poll(() => clipboard(page)).toBe('1\tAda Lovelace\tada@example.test');
  await page.keyboard.press('Alt+ArrowUp');
  await menuAction(page, 'edit.copy');
  await expect.poll(() => clipboard(page)).toBe('Ada Lovelace\nGrace Hopper');
  await gridCell(page, 0, 2).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy', exact: true }).click();
  await expect.poll(() => clipboard(page)).toBe('ada@example.test');
  await page.keyboard.press('Meta+A');
  await menuAction(page, 'edit.copy');
  await expect
    .poll(() => clipboard(page))
    .toBe('1\tAda Lovelace\tada@example.test\n2\tGrace Hopper\tNULL');
});

test('Revert Selected affects only selected cell columns and value actions apply to the rectangle', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Keep name');
  await editGridCell(page, 0, 2, 'email', 'Revert email');
  await gridCell(page, 0, 2).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Revert Selected', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Keep name');
  await expect(gridCell(page, 0, 2)).toHaveText('ada@example.test');
  await gridCell(page, 0, 1).click();
  await gridCell(page, 1, 2).click({ modifiers: ['Shift'] });
  await gridCell(page, 0, 2).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Set DEFAULT', exact: true }).click();
  for (const row of [0, 1])
    for (const column of [1, 2]) await expect(gridCell(page, row, column)).toHaveText('DEFAULT');
  await page.keyboard.press('Meta+Alt+Z');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(gridCell(page, 1, 1)).toHaveText('Grace Hopper');
  await expect(page.getByRole('button', { name: 'Submit changes', exact: true })).toBeDisabled();
});

test('macOS add, clone, delete, submit and commit shortcuts stay in the focused grid', async ({
  page,
}) => {
  await openEditableGrid(page);
  await expect(page.getByRole('button', { name: 'Submit changes', exact: true })).toHaveAttribute(
    'title',
    'Submit this result’s edits to PostgreSQL, leaving the transaction open (⌘Enter)',
  );
  await gridCell(page, 0, 1).click();
  await page.keyboard.press('Meta+D');
  await expect(gridCell(page, 'new-1', 1)).toHaveText('Ada Lovelace');
  await page.keyboard.press('Meta+Backspace');
  await expect(gridCell(page, 'new-1', 1)).toHaveCount(0);
  await gridCell(page, 0, 1).click();
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('textbox', { name: 'Edit id', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Meta+Backspace');
  await expect(page.locator('.grid-row-added')).toHaveCount(0);
  await gridCell(page, 0, 1).click();
  await page.keyboard.press('Meta+N');
  await expect(page.locator('.grid-row-added')).toHaveCount(1);
  await expect(page.locator('.query-tab')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Meta+Backspace');
  await editGridCell(page, 0, 1, 'display_name', 'Shortcut submit');
  await gridCell(page, 0, 1).click({ button: 'right' });
  await page.keyboard.press('Meta+Enter');
  await expect(page.getByRole('menu', { name: 'Result cell actions', exact: true })).toHaveCount(0);
  await expect(page.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
  expect((await gridSnapshot(page)).submits).toHaveLength(1);
  await gridCell(page, 0, 1).click({ button: 'right' });
  await page.keyboard.press('Meta+Alt+Shift+Enter');
  await expect(page.getByRole('menu', { name: 'Result cell actions', exact: true })).toHaveCount(0);
  await expect.poll(async () => (await gridSnapshot(page)).finishes).toEqual([true]);
  expect((await gridSnapshot(page)).committed[0][1]).toBe('Shortcut submit');
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'SELECT id, display_name, email FROM public.customers;',
  );
});

test('a selected rectangle follows sorted row identities and skips hidden source columns', async ({
  page,
}) => {
  await openEditableGrid(page, true);
  await page
    .getByRole('button', { name: 'Sort by display_name', exact: true })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide Column', exact: true }).click();
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await gridCell(page, 1, 0).click();
  await gridCell(page, 0, 2).click({ modifiers: ['Shift'] });
  await menuAction(page, 'edit.copy');
  await expect.poll(() => clipboard(page)).toBe('2\tNULL\n1\tada@example.test');
  await gridCell(page, 1, 2).click();
  await page.keyboard.press('Delete');
  await expect(page.locator('.grid-row-deleted')).toHaveCount(0);
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
});

test('server page replacement clears cell ranges and keeps a visible keyboard entry point', async ({
  page,
}) => {
  await openEditableGrid(page, false, 24);
  await page.getByLabel('Result page size', { exact: true }).selectOption('10');
  await gridCell(page, 0, 1).click();
  await gridCell(page, 1, 2).click({ modifiers: ['Shift'] });
  await expect(page.locator('.editable-grid td[aria-selected="true"]')).toHaveCount(4);
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('11');
  await expect(page.locator('.editable-grid td[aria-selected="true"]')).toHaveCount(0);
  await gridCell(page, 0, 0).focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.locator('.editable-grid td[aria-selected="true"]')).toHaveCount(2);
  await menuAction(page, 'edit.copy');
  await expect.poll(() => clipboard(page)).toBe('11\tPerson 11');
});

test('Command-clicking a selected row removes it without replacing the remaining row selection', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'Select row 1', exact: true }).click();
  await page
    .getByRole('button', { name: 'Select row 2', exact: true })
    .click({ modifiers: ['Meta'] });
  await page
    .getByRole('button', { name: 'Select row 2', exact: true })
    .click({ modifiers: ['Meta'] });
  await expect(page.locator('.editable-grid tr[aria-selected="true"]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Select row 1', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await menuAction(page, 'edit.copy');
  await expect.poll(() => clipboard(page)).toBe('1\tAda Lovelace\tada@example.test');
  await expect(gridCell(page, 0, 0)).toBeFocused();
});

test('pointer and keyboard grid context menus retain action focus after animation frames', async ({
  page,
}) => {
  await openEditableGrid(page);
  for (const keyboard of [false, true]) {
    await gridCell(page, 0, 1).click();
    if (keyboard) await page.keyboard.press('Shift+F10');
    else await gridCell(page, 0, 1).click({ button: 'right' });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const menu = page.getByRole('menu', { name: 'Result cell actions', exact: true });
    await expect(menu.getByRole('menuitem', { name: 'Edit', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(gridCell(page, 0, 1)).toBeFocused();
  }
});

test('dragging across cells selects the displayed rectangle without browser text selection', async ({
  page,
}) => {
  await openEditableGrid(page);
  const first = (await gridCell(page, 0, 1).boundingBox())!;
  const last = (await gridCell(page, 1, 2).boundingBox())!;
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.editable-grid td[aria-selected="true"]')).toHaveCount(4);
  await menuAction(page, 'edit.copy');
  await expect
    .poll(() => clipboard(page))
    .toBe('Ada Lovelace\tada@example.test\nGrace Hopper\tNULL');
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('');
});

test('a delayed clipboard paste cannot apply after the rectangle anchor changes with the same active cell', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 0).click();
  await gridCell(page, 1, 2).click({ modifiers: ['Shift'] });
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __resolveRangePaste(): void;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === 'read_text'
        ? new Promise((resolve) => {
            host.__resolveRangePaste = () => resolve('stale paste');
          })
        : invoke(command, args);
  });
  await menuAction(page, 'edit.paste');
  await gridCell(page, 0, 1).click();
  await gridCell(page, 1, 2).click({ modifiers: ['Shift'] });
  await page.evaluate(() =>
    (window as unknown as { __resolveRangePaste(): void }).__resolveRangePaste(),
  );
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await expect(page.getByRole('button', { name: 'Submit changes', exact: true })).toBeDisabled();
});

test('macOS value shortcuts preserve NULL and DEFAULT sentinels from cell and popup focus', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 2).click({ button: 'right' });
  await page.keyboard.press('Meta+Alt+N');
  await expect(page.getByRole('menu', { name: 'Result cell actions', exact: true })).toHaveCount(0);
  await expect(gridCell(page, 0, 2)).toHaveClass(/null-value/);
  await gridCell(page, 0, 1).click();
  await page.keyboard.press('Meta+Alt+D');
  await expect(gridCell(page, 0, 1)).toHaveText('DEFAULT');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  expect((await gridSnapshot(page)).submits[0]).toEqual([
    {
      kind: 'update',
      row: 0,
      values: [
        { column: 1, value: { kind: 'default' } },
        { column: 2, value: { kind: 'null' } },
      ],
    },
  ]);
  await page.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(gridCell(page, 0, 2)).toHaveText('ada@example.test');
});

test('single-cell Copy uses its raw value even when CSV is the selected data extractor', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Quoted "name", field');
  await gridCell(page, 0, 1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Change Data Extractor', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitemcheckbox', { name: 'CSV', exact: true }).click();
  await gridCell(page, 0, 1).click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Copy Using Data Extractor (CSV)', exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole('menu', { name: 'Result cell actions', exact: true })
    .getByRole('menuitem', { name: 'Copy', exact: true })
    .click();
  await expect.poll(() => clipboard(page)).toBe('Quoted "name", field');
  await gridCell(page, 1, 2).click();
  await menuAction(page, 'edit.copy');
  await expect.poll(() => clipboard(page)).toBe('NULL');
});
