import type { ResultExportRequest } from '../../src/shared/types';
import { connect, expect, test } from './fixture';
import { openEditableGrid } from './gridSupport';

interface ActivityHost {
  __TAURI_INTERNALS__: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  __fieldworkTest: {
    emitClose(): void;
    getDestroyed(): number;
    emitEvent(event: string, payload: unknown): void;
  };
  activityCalls: string[];
  finishActivity(): void;
}

test('a background backup keeps its source and quit guard until native cancellation settles', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as ActivityHost;
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.activityCalls = [];
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'backup_database') {
        host.activityCalls.push(command);
        await new Promise<void>((resolve) => {
          host.finishActivity = resolve;
        });
        throw { message: 'PostgreSQL operation cancelled.' };
      }
      if (command === 'cancel_database_tool') {
        host.activityCalls.push(command);
        host.finishActivity();
        return true;
      }
      return invoke(command, args);
    };
  });
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Back Up Database…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Back Up Database', exact: true });
  await dialog.getByRole('button', { name: 'Back Up…', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as ActivityHost).activityCalls))
    .toEqual(['backup_database']);
  await dialog.getByRole('button', { name: 'Run in background', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const activity = page.getByRole('list', { name: 'Background activity', exact: true });
  await expect(activity).toContainText('Verification workspace');
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeDisabled();
  await page.evaluate(() => (window as unknown as ActivityHost).__fieldworkTest.emitClose());
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ActivityHost).__fieldworkTest.getDestroyed()),
    )
    .toBe(0);
  await expect(
    page.getByText(
      'Wait for background activity to finish or cancel it in Services before closing.',
      { exact: true },
    ),
  ).toBeVisible();
  await activity.getByRole('button', { name: 'Cancel Back up database', exact: true }).click();
  await expect(activity.getByRole('listitem')).toHaveAttribute('aria-label', /canceled$/);
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => (window as unknown as ActivityHost).activityCalls)).toEqual([
    'backup_database',
    'cancel_database_tool',
  ]);
});

test('DDL export survives closing its dialog and retains the final path in Activity', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as ActivityHost;
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== 'export_ddl') return invoke(command, args);
      await new Promise<void>((resolve) => {
        host.finishActivity = resolve;
      });
      return { path: '/synthetic/schema.sql', bytes: 2048, warnings: '' };
    };
  });
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Export DDL…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export DDL', exact: true });
  await dialog.getByRole('button', { name: 'Export…', exact: true }).click();
  await dialog.getByRole('button', { name: 'Run in background', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const activity = page.getByRole('list', { name: 'Background activity', exact: true });
  await expect(activity.getByRole('button', { name: /Cancel/ })).toHaveCount(0);
  await page.evaluate(() => (window as unknown as ActivityHost).finishActivity());
  await expect(activity).toContainText('/synthetic/schema.sql');
  await expect(activity).toContainText('Completed');
  await page.getByRole('button', { name: 'Clear completed', exact: true }).click();
  await expect(activity.getByRole('listitem')).toHaveCount(0);
});

test('streaming grid exports keep their owner after backgrounding and stay cancellable', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await page.evaluate(() => {
    const host = window as unknown as ActivityHost;
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.activityCalls = [];
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'export_result') {
        host.activityCalls.push(command);
        const request = args?.request as ResultExportRequest;
        host.__fieldworkTest.emitEvent('result-export-progress', {
          exportId: request.exportId,
          rows: 800,
          bytes: 2048,
        });
        await new Promise<void>((resolve) => {
          host.finishActivity = resolve;
        });
        throw { message: 'Export canceled', code: '57014' };
      }
      if (command === 'cancel_result_export') {
        host.activityCalls.push(command);
        host.finishActivity();
        return true;
      }
      return invoke(command, args);
    };
  });
  await page.getByRole('button', { name: 'Export data', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export query results', exact: true });
  await dialog.getByLabel('Export scope', { exact: true }).selectOption('all');
  await dialog.getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog).toContainText('800 rows');
  await dialog.getByRole('button', { name: 'Run in background', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const activity = page.getByRole('list', { name: 'Background activity', exact: true });
  await expect(activity).toContainText('800 rows');
  expect(await page.evaluate(() => (window as unknown as ActivityHost).activityCalls)).toEqual([
    'export_result',
  ]);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toBeVisible();
  await activity.getByRole('button', { name: 'Cancel Export query results', exact: true }).click();
  await expect(activity.getByRole('listitem')).toHaveAttribute('aria-label', /canceled$/);
  expect(await page.evaluate(() => (window as unknown as ActivityHost).activityCalls)).toEqual([
    'export_result',
    'cancel_result_export',
  ]);
});
