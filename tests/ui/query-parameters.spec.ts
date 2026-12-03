import type { Page } from '@playwright/test';
import { connect, editorText, expect, test } from './fixture';
import { menuAction } from './gridSupport';

const executed = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
  );
const parameters = (page: Page) =>
  page.getByRole('dialog', { name: 'Query parameters', exact: true });

test('named parameters are requested before execution, bound safely and remembered for the console', async ({
  page,
}) => {
  await connect(page);
  await editorText(
    page,
    "SELECT ':skipped', name::text FROM customers WHERE name = :name AND id IN (:ids) AND note IS :note",
    0,
  );
  await menuAction(page, 'run.statement');
  const dialog = parameters(page);
  await expect(dialog.locator('code')).toHaveText([':name', ':ids', ':note']);
  expect(await executed(page)).toEqual([]);
  await dialog.getByLabel('name', { exact: true }).fill("O'Brien");
  await dialog.getByLabel('ids kind').selectOption('sql');
  await expect(dialog.getByRole('button', { name: 'Run', exact: true })).toBeDisabled();
  await dialog.getByLabel('ids', { exact: true }).fill('1, 2');
  await dialog.getByLabel('note kind').selectOption('null');
  await dialog.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => executed(page))
    .toEqual([
      "SELECT ':skipped', name::text FROM customers WHERE name = 'O''Brien' AND id IN (1, 2) AND note IS NULL",
    ]);

  await menuAction(page, 'run.statement');
  await expect(dialog.getByLabel('name', { exact: true })).toHaveValue("O'Brien");
  await expect(dialog.getByLabel('ids', { exact: true })).toHaveValue('1, 2');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await executed(page)).toHaveLength(1);
});

test('run as written sends the original SQL and plain SQL never prompts', async ({ page }) => {
  await connect(page);
  await editorText(page, 'SELECT :raw', 0);
  await menuAction(page, 'run.statement');
  await parameters(page).getByRole('button', { name: 'Run as written', exact: true }).click();
  await expect.poll(() => executed(page)).toEqual(['SELECT :raw']);
  await editorText(page, 'SELECT now()::date', 0);
  await menuAction(page, 'run.statement');
  await expect.poll(() => executed(page)).toEqual(['SELECT :raw', 'SELECT now()::date']);
  await expect(parameters(page)).toHaveCount(0);
});

test('Explain asks for parameters and plans the bound statement', async ({ page }) => {
  await connect(page);
  await editorText(page, 'SELECT * FROM customers WHERE id > :minimum', 0);
  await page.getByRole('button', { name: 'Explain current statement', exact: true }).click();
  const dialog = parameters(page);
  await dialog.getByLabel('minimum', { exact: true }).fill('10');
  await dialog.getByRole('button', { name: 'Run', exact: true }).click();
  await expect
    .poll(async () => (await executed(page)).at(-1) ?? '')
    .toMatch(/^EXPLAIN[\s\S]*WHERE id > '10'$/);
});
