import { expect, test } from './fixture';
import { openEditableGrid } from './gridSupport';

for (const key of ['Enter', 'Space', 'ArrowDown']) {
  test(`${key} opens action menus at the first enabled item without activating it`, async ({
    page,
  }) => {
    const trigger = page.getByRole('button', { name: 'Editor tab options', exact: true });
    const menu = page.getByRole('menu', { name: 'Editor tab options', exact: true });
    await trigger.focus();
    await page.keyboard.press(key);
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(
      menu.getByRole('menuitem', { name: 'New Query Console', exact: true }),
    ).toBeFocused();
    await expect(
      page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab'),
    ).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(menu).toHaveCount(0);
    await expect(
      page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab'),
    ).toHaveCount(2);
  });
}

test('ArrowUp opens at the last enabled item and menu navigation skips disabled actions', async ({
  page,
}) => {
  const trigger = page.getByRole('button', { name: 'Editor tab options', exact: true });
  const menu = page.getByRole('menu', { name: 'Editor tab options', exact: true });
  await trigger.focus();
  await page.keyboard.press('ArrowUp');
  await expect(
    menu.getByRole('menuitem', { name: 'Reopen Closed Tab', exact: true }),
  ).toBeDisabled();
  await expect(
    menu.getByRole('menuitemcheckbox', { name: 'Pin Active Tab', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Home');
  await expect(
    menu.getByRole('menuitem', { name: 'New Query Console', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(
    menu.getByRole('menuitemcheckbox', { name: 'Pin Active Tab', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(
    menu.getByRole('menuitem', { name: 'New Query Console', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('keyboard opening skips a disabled first item in result column actions', async ({ page }) => {
  await openEditableGrid(page);
  const trigger = page.getByRole('button', { name: 'Result columns', exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Result columns', exact: true });
  await expect(
    menu.getByRole('menuitem', { name: 'Show All Columns', exact: true }),
  ).toBeDisabled();
  await expect(menu.getByRole('menuitemcheckbox', { name: 'id', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('Tab and Shift Tab dismiss an action menu and continue the surrounding focus order', async ({
  page,
}) => {
  const trigger = page.getByRole('button', { name: 'Editor tab options', exact: true });
  const menu = page.getByRole('menu', { name: 'Editor tab options', exact: true });
  await trigger.focus();
  await page.keyboard.press('Tab');
  const nextFocus = await page.evaluateHandle(() => document.activeElement);
  await trigger.focus();
  await page.keyboard.press('Shift+Tab');
  const previousFocus = await page.evaluateHandle(() => document.activeElement);
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(
    menu.getByRole('menuitem', { name: 'New Query Console', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((element) => document.activeElement === element, nextFocus))
    .toBe(true);
  await trigger.focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Shift+Tab');
  await expect(menu).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((element) => document.activeElement === element, previousFocus))
    .toBe(true);
});

test('nested native menus retain arrow navigation and Escape returns through each level', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'isTauri', { value: true });
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
  });
  await page.reload();
  const trigger = page.getByRole('button', { name: 'Main menu', exact: true });
  const menu = page.getByRole('menu', { name: 'Main menu', exact: true });
  await trigger.focus();
  await page.keyboard.press('Tab');
  const nextFocus = await page.evaluateHandle(() => document.activeElement);
  await trigger.focus();
  await page.keyboard.press('Enter');
  const file = menu.getByRole('menuitem', { name: 'File', exact: true });
  await expect(file).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const fileMenu = menu.getByRole('menu', { name: 'File', exact: true });
  await expect(fileMenu.getByRole('menuitem', { name: 'New Project…', exact: true })).toBeFocused();
  const menuBox = await menu.boundingBox();
  const fileBox = await fileMenu.boundingBox();
  expect(menuBox).not.toBeNull();
  expect(fileBox).not.toBeNull();
  expect(fileBox!.x).toBeGreaterThanOrEqual(menuBox!.x + menuBox!.width);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  const recent = fileMenu.getByRole('menuitem', { name: 'Recent Projects', exact: true });
  await expect(recent).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const recentMenu = fileMenu.getByRole('menu', { name: 'Recent Projects', exact: true });
  await expect(
    recentMenu.getByRole('menuitemcheckbox', { name: 'Default', exact: true }),
  ).toBeFocused();
  const recentBox = await recentMenu.boundingBox();
  expect(recentBox).not.toBeNull();
  expect(recentBox!.x).toBeGreaterThanOrEqual(fileBox!.x + fileBox!.width);
  await page.keyboard.press('Escape');
  await expect(recentMenu).toHaveCount(0);
  await expect(recent).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(fileMenu).toHaveCount(0);
  await expect(file).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await expect(fileMenu.getByRole('menuitem', { name: 'New Project…', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((element) => document.activeElement === element, nextFocus))
    .toBe(true);
});

test('pointer menu toggling, actions and outside dismissal remain available', async ({ page }) => {
  const trigger = page.getByRole('button', { name: 'Editor tab options', exact: true });
  const menu = page.getByRole('menu', { name: 'Editor tab options', exact: true });
  await page.getByRole('textbox', { name: 'SQL editor', exact: true }).focus();
  await trigger.click();
  await expect(menu).toBeVisible();
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(menu).toBeVisible();
  await trigger.click();
  await expect(menu).toHaveCount(0);
  await trigger.click();
  await menu.getByRole('menuitem', { name: 'New Query Console', exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(
    page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab'),
  ).toHaveCount(2);
  await trigger.click();
  await page.getByRole('textbox', { name: 'SQL editor', exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toBeFocused();
});
