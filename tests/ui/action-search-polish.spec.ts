import { mkdir } from 'node:fs/promises';
import { expect, test } from './fixture';

test('action search keeps keyboard choices visible and associated with the search field', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 650 });
  const opener = page.getByRole('button', { name: 'Find Action', exact: true });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Find Action', exact: true });
  const search = dialog.getByRole('textbox', { name: 'Search actions', exact: true });
  const choices = dialog.getByRole('listbox', { name: 'Available actions', exact: true });
  const selected = choices.getByRole('option', { selected: true });
  await expect(search).toBeFocused();
  const count = await choices.getByRole('option').count();
  expect(count).toBeGreaterThan(15);
  const firstChoice = await selected.getAttribute('id');
  await choices.hover();
  await page.mouse.wheel(0, 700);
  await expect.poll(() => choices.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await search.fill('File');
  await expect(selected).toHaveAttribute('id', firstChoice!);
  await expect
    .poll(async () =>
      selected.evaluate((element) => {
        const row = element.getBoundingClientRect();
        const list = element.closest('[role="listbox"]')!.getBoundingClientRect();
        return row.top >= list.top && row.bottom <= list.bottom;
      }),
    )
    .toBe(true);
  await search.clear();
  for (const key of ['ArrowUp', 'ArrowDown', ...Array<string>(18).fill('ArrowDown')]) {
    await search.press(key);
    await expect(selected).toBeEnabled();
    await expect(search).toHaveAttribute(
      'aria-activedescendant',
      (await selected.getAttribute('id'))!,
    );
    await expect(search).toBeFocused();
    await expect
      .poll(async () =>
        selected.evaluate((element) => {
          const row = element.getBoundingClientRect();
          const list = element.closest('[role="listbox"]')!.getBoundingClientRect();
          return row.top >= list.top && row.bottom <= list.bottom;
        }),
      )
      .toBe(true);
  }
  await mkdir('verification/workspace-polish', { recursive: true });
  await page.screenshot({ path: 'verification/workspace-polish/action-search-dark.png' });
  await search.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('an empty action search has a recovery action that restores keyboard navigation', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
  await page.getByRole('button', { name: 'Find Action', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Find Action', exact: true });
  const search = dialog.getByRole('textbox', { name: 'Search actions', exact: true });
  await search.fill('zzzz-no-such-action');
  await expect(dialog.getByText('No matching actions', { exact: true })).toBeVisible();
  await expect(search).not.toHaveAttribute('aria-activedescendant');
  const clear = dialog.getByRole('button', { name: 'Clear search', exact: true });
  await expect(clear).toBeInViewport();
  await clear.click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await search.fill('Keyboard Shortcuts');
  await expect(dialog.getByRole('option', { selected: true })).toContainText('Keyboard Shortcuts');
  await mkdir('verification/workspace-polish', { recursive: true });
  await page.screenshot({ path: 'verification/workspace-polish/action-search-light.png' });
  await search.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.shortcut-popover')).toBeVisible();
});
