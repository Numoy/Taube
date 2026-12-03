import { mkdir, writeFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { connect, expect, test } from './fixture';
import { gridCell, gridSnapshot, openEditableGrid } from './gridSupport';

const screenshots = 'verification/dialog-polish/after';
interface LayoutHost {
  __TAURI_INTERNALS__: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  __fieldworkTest: { emitMenuAction(id: string): void };
}

async function menuAction(page: Page, id: string) {
  await page.evaluate(
    (action) => (window as unknown as LayoutHost).__fieldworkTest.emitMenuAction(action),
    id,
  );
}

async function capture(page: Page, dialog: Locator, name: string) {
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: `${screenshots}/${name}.png` });
  const geometry = await dialog.evaluate((element) => {
    const box = (node: Element) => {
      const bounds = node.getBoundingClientRect();
      return {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        right: bounds.right,
        bottom: bounds.bottom,
      };
    };
    return {
      dialog: box(element),
      children: [...element.children].map((child) => ({
        tag: child.tagName,
        class: child.className,
        box: box(child),
        scrollWidth: child.scrollWidth,
        clientWidth: child.clientWidth,
        scrollHeight: child.scrollHeight,
        clientHeight: child.clientHeight,
        padding: getComputedStyle(child).padding,
      })),
      buttons: [...element.querySelectorAll('.dialog-actions button, footer button')].map(
        (button) => ({ text: button.textContent, ...box(button) }),
      ),
    };
  });
  await writeFile(`${screenshots}/${name}.json`, JSON.stringify(geometry, null, 2));
  const viewport = page.viewportSize()!;
  expect(geometry.dialog.x).toBeGreaterThanOrEqual(8);
  expect(geometry.dialog.y).toBeGreaterThanOrEqual(8);
  expect(geometry.dialog.right).toBeLessThanOrEqual(viewport.width - 8);
  expect(geometry.dialog.bottom).toBeLessThanOrEqual(viewport.height - 8);
  const footer = geometry.children.find(
    (child) => child.class.includes('dialog-actions') || child.tag === 'FOOTER',
  )!;
  expect(footer, `${name} has a dedicated action footer`).toBeDefined();
  expect(footer.box.x - geometry.dialog.x, `${name} footer spans the shell`).toBeLessThanOrEqual(2);
  expect(geometry.dialog.right - footer.box.right).toBeLessThanOrEqual(2);
  expect(
    geometry.dialog.bottom - footer.box.bottom,
    `${name} has no blank strip below its footer`,
  ).toBeLessThanOrEqual(2);
  for (const button of geometry.buttons) {
    expect(button.y, button.text ?? '').toBeGreaterThanOrEqual(footer.box.y);
    expect(button.bottom, button.text ?? '').toBeLessThanOrEqual(footer.box.bottom);
    expect(button.x, button.text ?? '').toBeGreaterThanOrEqual(footer.box.x);
    expect(button.right, button.text ?? '').toBeLessThanOrEqual(footer.box.right);
  }
  for (const child of geometry.children.filter((child) => child.class !== 'server-activity-table'))
    expect(
      child.scrollWidth,
      `${name} ${child.class || child.tag} has no horizontal overflow`,
    ).toBeLessThanOrEqual(child.clientWidth + 1);
  const shell = await dialog.evaluate((element) => ({
    height: element.clientHeight,
    scrollHeight: element.scrollHeight,
    top: element.scrollTop,
  }));
  expect(shell.scrollHeight, `${name} scrolls its body rather than the shell`).toBeLessThanOrEqual(
    shell.height + 1,
  );
  expect(shell.top).toBe(0);
}

test.beforeAll(async () => {
  await mkdir(screenshots, { recursive: true });
});

for (const width of [900, 1380])
  for (const theme of ['dark', 'light']) {
    test(`dialog layouts remain usable at ${width}px in ${theme} theme`, async ({ page }) => {
      await connect(page);
      await page.setViewportSize({ width, height: width === 900 ? 650 : 850 });
      if ((await page.locator('html').getAttribute('data-theme')) !== theme)
        await page.getByRole('button', { name: `Switch to ${theme} theme`, exact: true }).click();
      await page.keyboard.press('Meta+,');
      let dialog = page.getByRole('dialog', { name: 'Preferences', exact: true });
      await capture(page, dialog, `preferences-${width}-${theme}`);
      await page.keyboard.press('Escape');
      for (const [label, title, name] of [
        ['Export DDL…', 'Export DDL', 'ddl'],
        ['Back Up Database…', 'Back Up Database', 'backup'],
        ['Restore Database…', 'Restore Database', 'restore'],
      ]) {
        await page.getByRole('menuitem', { name: 'File', exact: true }).click();
        await page.getByRole('menuitem', { name: label, exact: true }).click();
        dialog = page.getByRole('dialog', { name: title, exact: true });
        await dialog.getByText('PostgreSQL client tools', { exact: true }).click();
        await capture(page, dialog, `${name}-${width}-${theme}`);
        await page.keyboard.press('Escape');
      }
      await menuAction(page, 'ai.settings');
      dialog = page.getByRole('dialog', { name: 'AI settings', exact: true });
      await dialog.getByLabel('AI provider', { exact: true }).selectOption('cloud');
      await capture(page, dialog, `ai-cloud-${width}-${theme}`);
      await page.keyboard.press('Escape');
      await page.evaluate(() => {
        const host = window as unknown as LayoutHost;
        const invoke = host.__TAURI_INTERNALS__.invoke;
        host.__TAURI_INTERNALS__.invoke = async (command, args) => {
          if (command !== 'support_diagnostics') return invoke(command, args);
          return {
            format: 'birdsql-diagnostics',
            version: 1,
            appVersion: '0.3.7',
            revision: 'a'.repeat(40),
            sourceHash: 'b'.repeat(64),
            modifiedBuild: false,
            buildMode: 'release',
            credentialStorage: 'signed-helper',
            operatingSystem: 'macos',
            operatingSystemVersion: '27.0.1',
            architecture: 'aarch64',
            memoryGb: 32,
            localAiAvailable: true,
            localAiBusy: false,
            models: [
              {
                id: 'qwen-coder-7b',
                ready: true,
                present: true,
                downloadedBytes: 4683073536,
                totalBytes: 4683073536,
              },
            ],
          };
        };
        host.__fieldworkTest.emitMenuAction('help.diagnostics');
      });
      dialog = page.getByRole('dialog', { name: 'Support diagnostics', exact: true });
      await expect(dialog.getByRole('button', { name: 'Save report…' })).toBeEnabled();
      await dialog.getByText('Preview report', { exact: true }).click();
      await capture(page, dialog, `diagnostics-${width}-${theme}`);
      await page.keyboard.press('Escape');
    });
  }

for (const width of [900, 1380])
  for (const theme of ['dark', 'light']) {
    test(`result tools retain their actions and readable fields at ${width}px in ${theme}`, async ({
      page,
    }) => {
      await openEditableGrid(page);
      await page.setViewportSize({ width, height: width === 900 ? 650 : 850 });
      if ((await page.locator('html').getAttribute('data-theme')) !== theme)
        await page.getByRole('button', { name: `Switch to ${theme} theme`, exact: true }).click();
      await page.getByRole('button', { name: 'Database row filters', exact: true }).click();
      let dialog = page.getByRole('dialog', { name: 'Database row filters', exact: true });
      for (let index = 0; index < 12; index++)
        await dialog.getByRole('button', { name: 'Add condition', exact: true }).click();
      await dialog.getByLabel('Filter 12 operator', { exact: true }).selectOption('between');
      await dialog.getByLabel('Filter 12 value', { exact: true }).fill('10');
      await dialog.getByLabel('Filter 12 upper value', { exact: true }).fill('20');
      const footer = dialog.locator('.dialog-actions');
      const position = await footer.boundingBox();
      await dialog.getByLabel('Filter 1 value', { exact: true }).fill('1');
      const controlHeights = await dialog
        .locator('.grid-filter-condition')
        .last()
        .locator('select, input, button')
        .evaluateAll((elements) =>
          elements.map((element) => element.getBoundingClientRect().height),
        );
      expect(
        Math.min(...controlHeights),
        'filter controls have readable click targets',
      ).toBeGreaterThanOrEqual(30);
      expect(
        Math.max(...controlHeights) - Math.min(...controlHeights),
        'filter controls align in each condition',
      ).toBeLessThanOrEqual(2);
      expect(await footer.boundingBox()).toEqual(position);
      await capture(page, dialog, `filters-${width}-${theme}`);
      await page.keyboard.press('Escape');
      await page.getByLabel('Import data file', { exact: true }).setInputFiles({
        name: 'customers.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          'display_name,email\n' +
            Array.from(
              { length: 15 },
              (_, index) => `Customer ${index},customer${index}@example.test`,
            ).join('\n'),
        ),
      });
      dialog = page.getByRole('dialog', { name: 'Import rows preview', exact: true });
      const firstMapping = dialog.getByLabel('Map source column 1', { exact: true });
      await expect(firstMapping).toHaveValue('1');
      const mappingFits = await firstMapping.evaluate((element) => {
        const select = element as HTMLSelectElement;
        const style = getComputedStyle(select);
        const canvas = document.createElement('canvas').getContext('2d')!;
        canvas.font = style.font;
        return (
          canvas.measureText(select.selectedOptions[0].textContent ?? '').width +
            parseFloat(style.paddingLeft) +
            parseFloat(style.paddingRight) +
            20 <=
          select.clientWidth
        );
      });
      expect(
        mappingFits,
        'the selected mapping label leaves room for its native menu indicator',
      ).toBe(true);
      await firstMapping.selectOption('2');
      await firstMapping.selectOption('1');
      await capture(page, dialog, `import-${width}-${theme}`);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Export data', exact: true }).click();
      dialog = page.getByRole('dialog', { name: 'Export query results', exact: true });
      await dialog.getByLabel('Export format', { exact: true }).selectOption('json');
      await capture(page, dialog, `export-${width}-${theme}`);
      await page.keyboard.press('Escape');
      await gridCell(page, 0, 1).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Edit in Dialog…', exact: true }).click();
      dialog = page.getByRole('dialog', { name: 'Edit display_name value', exact: true });
      await dialog
        .getByLabel('Edit display_name', { exact: true })
        .fill(Array.from({ length: 30 }, (_, index) => `Line ${index}`).join('\n'));
      await capture(page, dialog, `cell-${width}-${theme}`);
      await page.keyboard.press('Escape');
      await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
      const state = await gridSnapshot(page);
      expect(state.submits).toHaveLength(0);
      expect(state.finishes).toHaveLength(0);
    });
  }

for (const width of [900, 1380])
  for (const theme of ['dark', 'light']) {
    test(`database inspectors and project transfer fit ${width}px in ${theme}`, async ({
      page,
    }) => {
      await connect(page);
      await page.evaluate(() => {
        const host = window as unknown as LayoutHost;
        const invoke = host.__TAURI_INTERNALS__.invoke;
        host.__TAURI_INTERNALS__.invoke = async (command, args) => {
          if (command === 'schema_structure') {
            const schema = String(args?.schema);
            const column = (name: string, dataType = 'integer') => ({
              name,
              dataType,
              nullable: true,
              defaultExpression: null,
              identity: '',
              identityOptions: null,
              generated: '',
              collation: null,
            });
            return {
              schema,
              database: 'postgres',
              serverVersion: '14',
              capturedAt: '2026-11-25 08:00:00+01',
              warnings: [],
              tables: [
                {
                  schema,
                  name: 'customers',
                  kind: 'r',
                  columns: [
                    column('id'),
                    column('display_name', 'text'),
                    column(
                      schema === 'desired' ? 'active' : 'obsolete',
                      schema === 'desired' ? 'boolean' : 'integer',
                    ),
                  ],
                  constraints: [],
                  indexes: [],
                  warnings: [],
                },
              ],
            };
          }
          if (command === 'server_activity')
            return {
              signalled: null,
              backends: Array.from({ length: 18 }, (_, index) => ({
                pid: 41 + index,
                user: 'application',
                database: 'postgres',
                application: 'BirdSQL synthetic session',
                client: '127.0.0.1/32',
                state: index ? 'active' : 'idle in transaction',
                wait: index ? 'Lock: relation' : '',
                stateSeconds: 75,
                transactionSeconds: 3700,
                blockedBy: index ? [41] : [],
                query: index
                  ? 'SELECT customer_id, sum(total) FROM orders GROUP BY customer_id;'
                  : 'LOCK TABLE customers',
              })),
            };
          return invoke(command, args);
        };
      });
      await page.setViewportSize({ width, height: width === 900 ? 650 : 850 });
      if ((await page.locator('html').getAttribute('data-theme')) !== theme)
        await page.getByRole('button', { name: `Switch to ${theme} theme`, exact: true }).click();
      await page.getByRole('menuitem', { name: 'File', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Table Designer…', exact: true }).click();
      let dialog = page.getByRole('dialog', { name: 'Table designer', exact: true });
      await expect(dialog.getByLabel('Column 2 name', { exact: true })).toHaveValue('display_name');
      const tableSelectHeight = (await dialog
        .getByLabel('Design table', { exact: true })
        .boundingBox())!.height;
      const columnInputHeight = (await dialog
        .getByLabel('Column 2 name', { exact: true })
        .boundingBox())!.height;
      expect(tableSelectHeight).toBeGreaterThanOrEqual(30);
      expect(Math.abs(tableSelectHeight - columnInputHeight)).toBeLessThanOrEqual(2);
      await capture(page, dialog, `table-designer-${width}-${theme}`);
      await dialog.getByRole('tab', { name: 'Indexes', exact: true }).click();
      await dialog.getByLabel('New index name', { exact: true }).fill('customers_name');
      await capture(page, dialog, `table-indexes-${width}-${theme}`);
      await page.keyboard.press('Escape');
      await page.getByRole('menuitem', { name: 'File', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Compare Schemas…', exact: true }).click();
      dialog = page.getByRole('dialog', { name: 'Compare schemas', exact: true });
      await dialog.getByLabel('Desired schema', { exact: true }).fill('desired');
      await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
      await expect(dialog).toContainText('2 differences');
      await capture(page, dialog, `compare-schemas-${width}-${theme}`);
      await page.keyboard.press('Escape');
      await page.getByRole('menuitem', { name: 'File', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Server Activity…', exact: true }).click();
      dialog = page.getByRole('region', { name: 'Server activity', exact: true });
      await dialog.getByRole('button', { name: 'Select backend 42' }).click();
      await expect(dialog.getByLabel('Selected query', { exact: true })).toContainText(
        'SELECT customer_id',
      );
      await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeInViewport();
      const monitorBox = (await dialog.boundingBox())!;
      const editorBox = (await page.getByRole('textbox', { name: 'SQL editor' }).boundingBox())!;
      expect(monitorBox.y).toBeGreaterThanOrEqual(editorBox.y + editorBox.height - 1);
      await expect(dialog.getByRole('button', { name: 'Close server activity' })).toBeInViewport();
      await page.screenshot({ path: `${screenshots}/server-activity-${width}-${theme}.png` });
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Projects', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Export Project…', exact: true }).click();
      dialog = page.getByRole('dialog', { name: 'Export project', exact: true });
      await capture(page, dialog, `project-transfer-${width}-${theme}`);
      await page.keyboard.press('Escape');
    });
  }
