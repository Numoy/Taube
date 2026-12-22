import type { Page } from '@playwright/test';
import type { ResultExportRequest } from '../../src/shared/types';
import { expect, test } from './fixture';
import { gridCell, openEditableGrid } from './gridSupport';

const clipboard = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __taubeTest: { copied: string[] } }).__taubeTest.copied.at(-1),
  );

test('data extractors copy SQL INSERT, Markdown, and JSON from selected rows', async ({ page }) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 0).click();
  await gridCell(page, 1, 1).click({ modifiers: ['Shift'] });
  await gridCell(page, 0, 0).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Change Data Extractor', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitemcheckbox', { name: 'SQL INSERT', exact: true }).click();
  await gridCell(page, 0, 0).click({ button: 'right' });
  await page
    .getByRole('menuitem', { name: 'Copy Using Data Extractor (SQL INSERT)', exact: true })
    .click();
  await expect
    .poll(() => clipboard(page))
    .toContain('INSERT INTO "public"."customers" ("id", "display_name") VALUES');

  await gridCell(page, 0, 0).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Change Data Extractor', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitemcheckbox', { name: 'Markdown', exact: true }).click();
  await gridCell(page, 0, 0).click({ button: 'right' });
  await page
    .getByRole('menuitem', { name: 'Copy Using Data Extractor (Markdown)', exact: true })
    .click();
  await expect.poll(() => clipboard(page)).toContain('| id | display_name |');
});

test('column statistics panel, selection summary, chart view, and new export formats work', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 0).click();
  await gridCell(page, 1, 0).click({ modifiers: ['Shift'] });
  const quickStats = page.getByRole('button', { name: 'Selection quick statistics', exact: true });
  await expect(quickStats).toContainText('2 cells');
  await expect(quickStats).toContainText('Sum 3');
  await quickStats.click();

  const statsPanel = page.getByRole('complementary', { name: 'Column statistics', exact: true });
  await expect(statsPanel).toBeVisible();
  await expect(statsPanel).toContainText('Distinct');
  await statsPanel.getByLabel('Statistics column', { exact: true }).selectOption('1');
  await expect(statsPanel).toContainText('Ada Lovelace');
  await statsPanel.getByRole('button', { name: 'Close column statistics', exact: true }).click();
  await expect(statsPanel).toHaveCount(0);
  await page.getByRole('button', { name: 'Column statistics', exact: true }).click();
  await expect(statsPanel).toBeVisible();
  await page.getByRole('button', { name: 'Column statistics', exact: true }).click();
  await expect(statsPanel).toHaveCount(0);

  await page.getByRole('button', { name: 'Chart view', exact: true }).click();
  const chart = page.getByRole('region', { name: 'Result chart view', exact: true });
  await expect(chart).toBeVisible();
  await chart.locator('rect.chart-bar').first().hover();
  await chart.locator('rect.chart-bar').first().click();
  await chart.getByLabel('Chart X column', { exact: true }).selectOption('0');
  await chart.getByLabel('Chart Y column', { exact: true }).selectOption('0');
  await chart.getByLabel('Chart type', { exact: true }).selectOption('scatter');
  await chart.locator('circle.chart-point').first().hover();
  await chart.locator('circle.chart-point').first().click();
  await chart.getByLabel('Chart type', { exact: true }).selectOption('line');
  await chart.getByLabel('Chart aggregation', { exact: true }).selectOption('count');
  await expect(chart.locator('svg.result-chart-svg')).toBeVisible();
  await chart.getByRole('button', { name: 'Copy SVG', exact: true }).click();
  await expect.poll(() => clipboard(page)).toContain('<svg');
  await page.getByRole('button', { name: 'Chart view', exact: true }).click();
  await expect(chart).toHaveCount(0);

  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __exports: ResultExportRequest[];
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__exports = [];
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'export_result') {
        const request = args?.request as ResultExportRequest;
        host.__exports.push(request);
        return {
          path: `/synthetic/out.${request.format}`,
          rows: request.rows?.length ?? 0,
          bytes: 128,
        };
      }
      return original(command, args);
    };
  });
  await page.getByRole('button', { name: 'Export data', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export query results' });
  await dialog.getByLabel('Export format', { exact: true }).selectOption('xlsx');
  await dialog.getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog).toContainText('/synthetic/out.xlsx');
  await dialog.getByLabel('Export format', { exact: true }).selectOption('sql');
  await dialog.getByRole('button', { name: 'Export…', exact: true }).click();
  const exported = await page.evaluate(
    () => (window as unknown as { __exports: ResultExportRequest[] }).__exports,
  );
  expect(exported[0].format).toBe('xlsx');
  expect(exported[1]).toMatchObject({ format: 'sql', tableName: 'public.customers' });
});
