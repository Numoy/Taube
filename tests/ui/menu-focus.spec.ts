import { expect, test } from './fixture';
import { cellMenu, gridCell, menuAction, openEditableGrid } from './gridSupport';

test('an open grid menu keeps its highlighted action through a workspace rerender and Escape restores the cell', async ({
  page,
}) => {
  await openEditableGrid(page);
  await cellMenu(page, 0, 1);
  const menu = page.getByRole('menu', { name: 'Result cell actions', exact: true });
  const copy = menu.getByRole('menuitem', { name: 'Copy', exact: true });
  await copy.focus();
  await menuAction(page, 'view.toggleTheme');
  await expect(menu).toBeVisible();
  await expect(copy).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(gridCell(page, 0, 1)).toBeFocused();
});

test('a menu shortcut acts on the grid selection and retains its clipboard value', async ({
  page,
}) => {
  await openEditableGrid(page);
  await cellMenu(page, 0, 1);
  const copy = page.getByRole('menuitem', { name: 'Copy', exact: true });
  await expect(copy).toHaveAttribute('aria-keyshortcuts', 'Meta+C');
  await copy.focus();
  await page.keyboard.press('Meta+c');
  await expect(page.getByRole('menu', { name: 'Result cell actions', exact: true })).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('Ada Lovelace');
  await expect(gridCell(page, 0, 1)).toBeFocused();
});

test('alternative popup shortcuts do not confuse Submit with Add Row', async ({ page }) => {
  await openEditableGrid(page);
  await cellMenu(page, 0, 1);
  await page.keyboard.press('Meta+Enter');
  await expect(page.locator('.grid-row-added')).toHaveCount(0);
  await expect(page.getByRole('menu', { name: 'Result cell actions', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await cellMenu(page, 0, 1);
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('menu', { name: 'Result cell actions', exact: true })).toHaveCount(0);
  await expect(page.locator('.grid-row-added')).toHaveCount(1);
});
