import { mkdir } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { connect, editorText, expect, test } from './fixture';
import { editGridCell, gridCell, gridSnapshot, menuAction, openEditableGrid } from './gridSupport';

const screenshots = 'verification/modern-ui/polish';

async function nativeWorkspace(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'isTauri', { value: true });
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Main menu', exact: true })).toBeVisible();
}

async function useTheme(page: Page, theme: 'dark' | 'light') {
  if ((await page.locator('html').getAttribute('data-theme')) !== theme)
    await page.getByRole('button', { name: `Switch to ${theme} theme`, exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function shortServices(page: Page) {
  const services = page.getByRole('button', { name: 'Services', exact: true });
  if (await services.isVisible()) await services.click();
  const divider = page.getByRole('separator', { name: 'Resize query results', exact: true });
  await divider.focus();
  for (let step = 0; step < 3; step++) await page.keyboard.press('ArrowDown');
  await expect(divider).toHaveAttribute('aria-valuenow', '75');
  expect((await page.locator('.services-dock').boundingBox())!.height).toBeLessThan(260);
}

async function expectContained(action: Locator, panel: Locator) {
  await expect(action).toBeInViewport({ ratio: 1 });
  const bounds = (await action.boundingBox())!;
  const parent = (await panel.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(parent.x);
  expect(bounds.y).toBeGreaterThanOrEqual(parent.y);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(parent.x + parent.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(parent.y + parent.height);
}

test.beforeAll(async () => {
  await mkdir(screenshots, { recursive: true });
});

test('SQL tab arrows keep keyboard focus through repeated navigation and preserve query drafts', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, "SELECT 'second draft';");
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, "SELECT 'third draft';");
  const tab = (number: number) =>
    page.getByRole('tab', { name: `Query ${number}.sql`, exact: true });
  await tab(1).click();
  await editGridCell(page, 0, 1, 'display_name', 'Draft survives keyboard navigation');
  await tab(1).focus();
  for (const [key, number] of [
    ['ArrowRight', 2],
    ['ArrowRight', 3],
    ['ArrowRight', 1],
    ['ArrowLeft', 3],
    ['Home', 1],
    ['End', 3],
    ['Home', 1],
  ] as const) {
    await page.keyboard.press(key);
    await expect(tab(number)).toHaveAttribute('aria-selected', 'true');
    await expect(tab(number)).toBeFocused();
  }
  await expect(gridCell(page, 0, 1)).toHaveText('Draft survives keyboard navigation');
  await tab(2).click();
  const editor = page.getByRole('textbox', { name: 'SQL editor', exact: true });
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText("SELECT 'second draft';");
  await tab(1).click();
  await expect(editor).toBeFocused();
  await expect(gridCell(page, 0, 1)).toHaveText('Draft survives keyboard navigation');
  expect((await gridSnapshot(page)).executions).toEqual([
    'SELECT id, display_name, email FROM public.customers;',
  ]);
});

test('first-query actions remain fully reachable in a short Services pane at both window sizes', async ({
  page,
}) => {
  await nativeWorkspace(page);
  for (const viewport of [
    { width: 900, height: 650 },
    { width: 1512, height: 890 },
  ]) {
    await page.setViewportSize(viewport);
    await shortServices(page);
    for (const theme of ['dark', 'light'] as const) {
      await useTheme(page, theme);
      const output = page.locator('.services-output:not([hidden])');
      const action = output.getByRole('button', { name: 'Add data source', exact: true });
      await expectContained(action, output);
      await page.screenshot({ path: `${screenshots}/first-query-${viewport.width}-${theme}.png` });
      await action.click();
      const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    }
  }
});

test('short Services panes keep Run first query and New Query Console usable in both themes', async ({
  page,
}) => {
  await nativeWorkspace(page);
  await page.setViewportSize({ width: 900, height: 650 });
  await connect(page);
  await shortServices(page);
  const output = page.locator('.services-output:not([hidden])');
  const run = output.getByRole('button', { name: 'Run first query', exact: true });
  for (const theme of ['dark', 'light'] as const) {
    await useTheme(page, theme);
    await expectContained(run, output);
    await page.screenshot({ path: `${screenshots}/connected-first-query-${theme}.png` });
  }
  await run.click();
  await expect(page.getByRole('grid', { name: 'Query result', exact: true })).toBeVisible();
  await menuAction(page, 'file.closeAllTabs');
  for (const theme of ['dark', 'light'] as const) {
    await useTheme(page, theme);
    const empty = page.locator('.services-no-console');
    const action = empty.getByRole('button', { name: 'New Query Console', exact: true });
    await expectContained(action, page.locator('.services-body'));
    await page.screenshot({ path: `${screenshots}/empty-console-${theme}.png` });
    await action.click();
    await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toBeFocused();
    await menuAction(page, 'file.closeAllTabs');
    await expect(empty).toBeVisible();
  }
});

test('opening Services preserves focus moved to its resize separator before the next frame', async ({
  page,
}) => {
  const show = page.getByRole('button', { name: 'Services', exact: true });
  if (!(await show.isVisible()))
    await page.getByRole('button', { name: 'Hide Services', exact: true }).click();
  await expect(show).toBeVisible();
  await show.evaluate(
    (button) =>
      new Promise<void>((resolve) => {
        const observer = new MutationObserver(() => {
          const separator = document.querySelector<HTMLElement>(
            '[aria-label="Resize query results"]',
          );
          if (!separator) return;
          observer.disconnect();
          separator.focus();
          requestAnimationFrame(() => resolve());
        });
        observer.observe(document.body, { childList: true, subtree: true });
        (button as HTMLButtonElement).click();
      }),
  );
  const divider = page.getByRole('separator', { name: 'Resize query results', exact: true });
  await expect(divider).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(divider).toHaveAttribute('aria-valuenow', '65');
});
