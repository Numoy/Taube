import type { GridColumn, QueryResult, ResultExportRequest } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';
import { gridCell, gridSnapshot, installGridFixture, openEditableGrid } from './gridSupport';

test('database filters include off-page rows and remain applied while sorting, paging and counting', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await page.getByRole('button', { name: 'Database row filters', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Database row filters' });
  await dialog.getByRole('button', { name: 'Add condition', exact: true }).click();
  await dialog.getByLabel('Filter 1 column', { exact: true }).selectOption('0');
  await dialog.getByLabel('Filter 1 operator', { exact: true }).selectOption('between');
  await dialog.getByLabel('Filter 1 value', { exact: true }).fill('1100');
  await dialog.getByLabel('Filter 1 upper value', { exact: true }).fill('1203');
  await dialog.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1100');
  await expect(page.getByText('1 database condition applied · 104 matching rows')).toBeVisible();
  await page.getByLabel('Result page size', { exact: true }).selectOption('10');
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1203');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1193');
  await page.getByRole('button', { name: 'Count rows', exact: true }).click();
  expect((await gridSnapshot(page)).pages.at(-1)).toMatchObject({
    offset: 10,
    filters: [{ column: 0, operator: 'between', value: '1100', upper: '1203' }],
  });
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(page.getByText('1 database condition applied · 104 matching rows')).toHaveCount(0);
  expect((await gridSnapshot(page)).pages.at(-1)?.filters).toEqual([]);
});

test('selected, loaded and all-result export scopes capture the owning result and cancel a streaming export', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __fieldworkTest: { emitEvent(event: string, payload: unknown): void };
      __exports: ResultExportRequest[];
      __cancelledExport: string;
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    let rejectExport: ((error: unknown) => void) | null = null;
    host.__exports = [];
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'export_result') {
        const request = args?.request as ResultExportRequest;
        host.__exports.push(request);
        if (request.scope !== 'all')
          return { path: '/synthetic/results.json', rows: request.rows?.length ?? 0, bytes: 200 };
        host.__fieldworkTest.emitEvent('result-export-progress', {
          exportId: request.exportId,
          rows: 800,
          bytes: 2048,
        });
        return new Promise((_resolve, reject) => {
          rejectExport = reject;
        });
      }
      if (command === 'cancel_result_export') {
        host.__cancelledExport = String(args?.exportId);
        rejectExport?.({ message: 'Export canceled', code: '57014' });
        return true;
      }
      return original(command, args);
    };
  });
  await gridCell(page, 0, 1).click();
  await page.getByRole('button', { name: 'Export data', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export query results' });
  await expect(dialog.getByLabel('Export scope', { exact: true })).toHaveValue('selected');
  await dialog.getByLabel('Export format', { exact: true }).selectOption('json');
  await dialog.getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog.getByText('Exported 1 rows to /synthetic/results.json')).toBeVisible();
  await dialog.getByLabel('Export scope', { exact: true }).selectOption('loaded');
  await dialog.getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog.getByText('Exported 500 rows to /synthetic/results.json')).toBeVisible();
  await dialog.getByLabel('Export scope', { exact: true }).selectOption('all');
  await dialog.getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog.getByText('800 rows · 2.0 KiB written')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel export', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Export canceled');
  const exported = await page.evaluate(
    () => (window as unknown as { __exports: ResultExportRequest[] }).__exports,
  );
  expect(exported[0]).toMatchObject({
    scope: 'selected',
    format: 'json',
    columns: ['id', 'display_name', 'email'],
    rows: [['1', 'Ada Lovelace', 'ada@example.test']],
  });
  expect(exported[1].rows).toHaveLength(500);
  expect(exported[2]).toMatchObject({ scope: 'all', token: 'browse-1' });
  expect(exported[2].rows).toBeUndefined();
  expect(
    await page.evaluate(
      () => (window as unknown as { __cancelledExport: string }).__cancelledExport,
    ),
  ).toBe(exported[2].exportId);
});

test('CSV import validates mapping, stages all rows, and preserves NULL versus empty and quoted text until commit', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByLabel('Import data file', { exact: true }).setInputFiles({
    name: 'customers.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('display_name,email\n"New, customer",\\N\nEmpty,\nLiteral,"\\N"\n'),
  });
  const dialog = page.getByRole('dialog', { name: 'Import rows preview' });
  await expect(dialog.getByLabel('Map source column 1', { exact: true })).toHaveValue('1');
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Stage 3 rows', exact: true }).click();
  await expect(page.locator('.grid-row-added')).toHaveCount(3);
  await expect(gridCell(page, 'new-1', 2)).toHaveText('NULL');
  await expect(gridCell(page, 'new-2', 2)).toHaveText('');
  await expect(gridCell(page, 'new-3', 2)).toHaveText('\\N');
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  expect((await gridSnapshot(page)).committed).toHaveLength(2);
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  expect((await gridSnapshot(page)).committed.slice(-3)).toEqual([
    ['3', 'New, customer', null],
    ['4', 'Empty', ''],
    ['5', 'Literal', '\\N'],
  ]);
});

test('bulk paste previews excess rows instead of dropping them and can append all rows', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 1).click();
  await gridCell(page, 0, 1).evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'One\none\nThree');
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    );
  });
  const dialog = page.getByRole('dialog', { name: 'Import rows preview' });
  await expect(dialog.getByRole('alert')).toContainText('Only 2 loaded rows');
  await expect(dialog.getByRole('button', { name: 'Stage 3 rows', exact: true })).toBeDisabled();
  await dialog.getByLabel('Import destination', { exact: true }).selectOption('append');
  await dialog.getByRole('button', { name: 'Stage 3 rows', exact: true }).click();
  await expect(page.locator('.grid-row-added')).toHaveCount(3);
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(gridCell(page, 'new-3', 1)).toHaveText('Three');
  expect((await gridSnapshot(page)).working).toHaveLength(2);
  await page.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(page.locator('.grid-row-added')).toHaveCount(0);
});

test('reparsing a paste with a header replaces only the selected sorted and filtered rows', async ({
  page,
}) => {
  await openEditableGrid(page, true, 8);
  const sort = page.getByRole('button', { name: 'Sort by id', exact: true });
  await sort.click();
  await sort.click();
  await page.getByLabel('Filter result rows', { exact: true }).fill('Person');
  const start = gridCell(page, 3, 1);
  await start.click();
  await start.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      'text/plain',
      'display_name;email\nFour updated;four@example.test\nThree updated;three@example.test',
    );
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    );
  });
  const dialog = page.getByRole('dialog', { name: 'Import rows preview' });
  await expect(dialog.getByRole('alert')).toContainText('Only 2 loaded rows');
  await dialog.getByLabel('Import delimiter', { exact: true }).selectOption(';');
  await dialog.getByLabel('First row contains column names').check();
  await dialog.getByRole('button', { name: 'Map matching column names' }).click();
  await dialog.getByRole('button', { name: 'Stage 2 rows', exact: true }).click();
  await expect(gridCell(page, 3, 1)).toHaveText('Four updated');
  await expect(gridCell(page, 2, 2)).toHaveText('three@example.test');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  const snapshot = await gridSnapshot(page);
  expect(snapshot.submits[0]).toHaveLength(2);
  expect(snapshot.working.slice(2, 5)).toEqual([
    ['3', 'Three updated', 'three@example.test'],
    ['4', 'Four updated', 'four@example.test'],
    ['5', 'Person 5', null],
  ]);
});

test('JSON, enum, arrays and multiline editors validate values and preserve canceled drafts', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = native.invoke;
    native.invoke = async (command, args) => {
      const result = await original(command, args);
      if (command !== 'execute_query') return result;
      const query = result as QueryResult;
      const names = ['id', 'payload', 'state', 'tags', 'note', 'created_at', 'boxes'];
      query.statements[0].columns = names.map((name) => ({ name, dataTypeId: 25 }));
      query.statements[0].rows = [
        [
          '1',
          '{"valid":true}',
          'open',
          '{"a",NULL}',
          'first line',
          '2026-11-12 10:00:00+02',
          '{(1,1),(0,0);(3,3),(2,2)}',
        ],
      ];
      query.statements[0].edit!.columns = names.map((name, index): GridColumn => ({
        name,
        nullable: true,
        generated: false,
        hasDefault: false,
        primaryKey: index === 0,
        dataType: [
          'integer',
          'jsonb',
          'state',
          'text[]',
          'text',
          'timestamp with time zone',
          'pg_catalog.box[]',
        ][index],
        enumValues: index === 2 ? ['open', 'closed'] : undefined,
        arrayDelimiter: name === 'boxes' ? ';' : undefined,
      }));
      return query;
    };
  });
  await connect(page);
  await editorText(page, 'SELECT * FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await gridCell(page, 0, 1).dblclick();
  let dialog = page.getByRole('dialog', { name: 'Edit payload value' });
  await dialog.getByLabel('Edit payload', { exact: true }).fill('{broken');
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog
    .getByLabel('Edit payload', { exact: true })
    .fill('{"id":9223372036854775807,"id":1.2300}');
  await dialog.getByRole('button', { name: 'Format JSON', exact: true }).click();
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText(
    '{\n  "id": 9223372036854775807,\n  "id": 1.2300\n}',
  );
  await gridCell(page, 0, 2).dblclick();
  await page.getByRole('combobox', { name: 'Edit state', exact: true }).selectOption('closed');
  await page.getByRole('button', { name: 'Accept cell edit', exact: true }).click();
  await expect(gridCell(page, 0, 2)).toHaveText('closed');
  await gridCell(page, 0, 3).dblclick();
  dialog = page.getByRole('dialog', { name: 'Edit tags value' });
  await dialog.getByLabel('Edit tags', { exact: true }).fill('["NULL",null,""]');
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(gridCell(page, 0, 3)).toHaveText('{"NULL",NULL,""}');
  await gridCell(page, 0, 4).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit in Dialog…', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Edit note value' });
  await dialog.getByLabel('Edit note', { exact: true }).fill('line one\nline two');
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(gridCell(page, 0, 4)).toHaveText('line one\nline two');
  await gridCell(page, 0, 5).dblclick();
  dialog = page.getByRole('dialog', { name: 'Edit created_at value' });
  await expect(dialog.getByLabel('Edit created_at', { exact: true })).toHaveValue(
    '2026-11-12 10:00:00+02',
  );
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(gridCell(page, 0, 5)).toHaveText('2026-11-12 10:00:00+02');
  await gridCell(page, 0, 6).dblclick();
  dialog = page.getByRole('dialog', { name: 'Edit boxes value' });
  await dialog.getByRole('button', { name: 'Format array as JSON', exact: true }).click();
  await expect(dialog.getByLabel('Edit boxes', { exact: true })).toHaveValue(
    JSON.stringify(['(1,1),(0,0)', '(3,3),(2,2)'], null, 2),
  );
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(gridCell(page, 0, 6)).toHaveText('{"(1,1),(0,0)";"(3,3),(2,2)"}');
});

test('inline enum retains delayed native changes after popup blur and Enter, then accepts or cancels without losing its row', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = native.invoke;
    native.invoke = async (command, args) => {
      const result = await original(command, args);
      if (command !== 'execute_query') return result;
      const query = result as QueryResult;
      query.statements[0].columns = ['id', 'status', 'note'].map((name) => ({
        name,
        dataTypeId: 25,
      }));
      query.statements[0].rows = [
        ['1', 'active', 'untouched'],
        ['2', 'active', 'other row'],
      ];
      query.statements[0].edit!.columns = ['id', 'status', 'note'].map(
        (name, index): GridColumn => ({
          name,
          nullable: true,
          generated: false,
          hasDefault: false,
          primaryKey: index === 0,
          dataType: index === 1 ? 'status' : 'text',
          enumValues: index === 1 ? ['active', 'paused'] : undefined,
        }),
      );
      return query;
    };
  });
  await connect(page);
  await editorText(page, 'SELECT * FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  const status = page.getByRole('combobox', { name: 'Edit status', exact: true });
  async function completeNativeChoice(value: string, direction: 'ArrowDown' | 'ArrowUp') {
    await status.press('Space');
    await page.keyboard.press(direction);
    await page.keyboard.press('Enter');
    await expect(status).toHaveCount(1);
    await status.evaluate((element, value) => {
      const select = element as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await expect(status).toHaveValue(value);
  }
  await gridCell(page, 0, 1).dblclick();
  await status.dispatchEvent('focusout', { relatedTarget: null });
  await expect(status).toHaveValue('active');
  await completeNativeChoice('paused', 'ArrowDown');
  await expect(gridCell(page, 1, 1)).toHaveText('active');
  await page.keyboard.press('Escape');
  await expect(status).toHaveCount(0);
  await expect(gridCell(page, 0, 1)).toHaveText('active');
  await expect(gridCell(page, 0, 1)).toBeFocused();
  await gridCell(page, 0, 1).dblclick();
  await completeNativeChoice('paused', 'ArrowDown');
  await page.getByRole('button', { name: 'Accept cell edit', exact: true }).click();
  await expect(status).toHaveCount(0);
  await expect(gridCell(page, 0, 1)).toHaveText('paused');
  await expect(gridCell(page, 0, 1)).toBeFocused();
  await gridCell(page, 0, 1).dblclick();
  await completeNativeChoice('active', 'ArrowUp');
  await page.getByRole('textbox', { name: 'Filter result rows', exact: true }).click();
  await expect(status).toHaveCount(0);
  await expect(gridCell(page, 0, 1)).toHaveText('active');
  await expect(gridCell(page, 0, 2)).toHaveText('untouched');
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
});
