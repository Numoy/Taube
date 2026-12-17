import type { Page } from '@playwright/test';
import { chooseExplorerEntry, connect, editorText, expect, test } from './fixture';
import { menuAction } from './gridSupport';

const run = (page: Page) => page.getByRole('button', { name: 'Run query', exact: true });
const activity = (page: Page) => page.getByRole('group', { name: 'Query activity' });
const executions = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __taubeTest: { executed: string[] } }).__taubeTest.executed,
  );

test('a shared console identifies the running tab and an independent one stays usable', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT pg_sleep(30)');
  await run(page).click();
  await expect(activity(page)).toContainText('Running query');
  await page.getByRole('button', { name: 'Hide Services', exact: true }).click();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await expect(run(page)).toBeDisabled();
  await expect(activity(page)).toContainText('Session in use');
  await expect(activity(page).getByRole('timer')).not.toHaveText('0:00');
  await page.screenshot({ path: 'verification/query-recovery/shared.png' });
  await page.setViewportSize({ width: 900, height: 650 });
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toBeInViewport({
    ratio: 0.9,
  });
  await page.screenshot({ path: 'verification/query-recovery/compact.png' });
  await expect(
    activity(page).getByRole('button', { name: 'Cancel query in Query 1' }),
  ).toBeInViewport();
  await activity(page).getByRole('button', { name: 'Show Query 1' }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('pg_sleep');
  await activity(page).getByRole('button', { name: 'Independent console' }).click();
  await expect(run(page)).toBeEnabled();
  await expect(activity(page)).toHaveCount(0);
  await editorText(page, 'SELECT 42');
  await run(page).click();
  await expect.poll(() => executions(page)).toEqual(['SELECT pg_sleep(30)', 'SELECT 42']);
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click();
  await activity(page).getByRole('button', { name: 'Cancel query in Query 1' }).click();
  await expect(run(page)).toBeEnabled();
  await expect(activity(page)).toHaveCount(0);
  await editorText(page, 'SELECT 43');
  await run(page).click();
  await expect
    .poll(() => executions(page))
    .toEqual(['SELECT pg_sleep(30)', 'SELECT 42', 'SELECT 43']);
});

test('a cancel failure stays with its query and disappears when SQL finishes on its own', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      finishQuery(): void;
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'cancel_query') throw { message: 'The cancel request timed out.' };
      const result = await original(command, args);
      if (command === 'execute_query' && args?.sql === 'SELECT 17')
        await new Promise<void>((resolve) => {
          host.finishQuery = resolve;
        });
      return result;
    };
  });
  await editorText(page, 'SELECT 17');
  await run(page).click();
  await expect(activity(page)).toContainText('Running query');
  await activity(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  const notice = page.getByText('The cancel request timed out.', { exact: true });
  await expect(notice).toBeVisible();
  await activity(page).getByRole('button', { name: 'Independent console' }).click();
  await expect(notice).toHaveCount(0);
  await expect(run(page)).toBeEnabled();
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(notice).toBeVisible();
  await page.evaluate(() => (window as unknown as { finishQuery(): void }).finishQuery());
  await expect(run(page)).toBeEnabled();
  await expect(notice).toHaveCount(0);
  await editorText(page, 'SELECT 18');
  await run(page).click();
  await expect.poll(() => executions(page)).toEqual(['SELECT 17', 'SELECT 18']);
  await expect(notice).toHaveCount(0);
});

test('disconnect is an explicit fallback after Stop and reopens Run without replaying SQL', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      disconnects: number;
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    let activeId: unknown;
    let lost = false;
    let attempts = 0;
    host.disconnects = 0;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'execute_query') activeId = args?.cancelId;
      if (command === 'cancel_query') {
        if (!activeId || activeId !== args?.cancelId) throw { message: 'Wrong query' };
        if (!args.disconnect) return ++attempts > 1;
        host.disconnects++;
        lost = true;
      }
      if (command === 'transaction_status') {
        const status = { state: 'idle', gridPending: false, connectionLost: lost };
        lost = false;
        return status;
      }
      return original(command, args);
    };
  });
  const sql = 'SELECT pg_sleep(60)';
  await editorText(page, sql);
  await run(page).click();
  const group = activity(page);
  const disconnect = group.getByRole('button', { name: 'Disconnect…', exact: true });
  const cancel = group.getByRole('button', { name: 'Cancel', exact: true });
  await cancel.click();
  await expect(page.locator('.status-error')).toHaveAttribute(
    'title',
    /Cancellation was not confirmed/,
  );
  await expect(run(page)).toBeDisabled();
  await expect(disconnect).toHaveCount(0);
  await cancel.click();
  await expect(page.locator('.status-error')).toHaveCount(0);
  await expect(run(page)).toBeDisabled();
  await expect(disconnect).toBeVisible({ timeout: 10000 });
  await page.setViewportSize({ width: 900, height: 650 });
  await disconnect.click();
  await expect(group).toContainText('Uncommitted changes can be lost');
  await expect(group.getByRole('button', { name: 'Keep waiting' })).toBeFocused();
  await page.screenshot({ path: 'verification/query-recovery/disconnect.png' });
  await page.keyboard.press('Escape');
  await expect(disconnect).toBeFocused();
  await expect(disconnect).toHaveAttribute('aria-expanded', 'false');
  await expect(group.getByRole('button', { name: 'Disconnect session', exact: true })).toHaveCount(
    0,
  );
  await expect(run(page)).toBeDisabled();
  expect(
    await page.evaluate(() => (window as unknown as { disconnects: number }).disconnects),
  ).toBe(0);
  await disconnect.click();
  await group.getByRole('button', { name: 'Keep waiting' }).click();
  await expect(disconnect).toBeFocused();
  await expect(run(page)).toBeDisabled();
  await disconnect.click();
  await group.getByRole('button', { name: 'Disconnect session', exact: true }).click();
  await expect(run(page)).toBeEnabled();
  await expect(group).toHaveCount(0);
  await expect(page.getByText(/Verify any uncertain commit/)).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { disconnects: number }).disconnects),
  ).toBe(1);
  expect(await executions(page)).toEqual([sql]);
  await editorText(page, 'SELECT 42');
  await run(page).click();
  await expect.poll(() => executions(page)).toEqual([sql, 'SELECT 42']);
});

test('Stop during a slow connection check prevents dispatch and releases the console safely', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      finishStatus(): void;
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    let held = true;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'transaction_status' && held) {
        held = false;
        await new Promise<void>((resolve) => {
          host.finishStatus = resolve;
        });
      }
      return original(command, args);
    };
  });
  await editorText(page, 'UPDATE customers SET display_name = NULL');
  await run(page).click();
  await expect(activity(page)).toContainText('Preparing query');
  await expect(run(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Run all statements' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Explain current statement' })).toBeDisabled();
  await menuAction(page, 'run.cancel');
  await expect(activity(page).getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('Canceled before sending SQL');
  await page.evaluate(() => (window as unknown as { finishStatus(): void }).finishStatus());
  await expect(run(page)).toBeEnabled();
  expect(await executions(page)).toEqual([]);
  await editorText(page, 'SELECT 1');
  await run(page).click();
  await expect.poll(() => executions(page)).toEqual(['SELECT 1']);
});

test('a delayed transaction check is distinct from running SQL and reports a failed check without replaying', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      failStatus(): void;
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    let checks = 0;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'transaction_status' && ++checks === 2) {
        await new Promise<void>((resolve) => {
          host.failStatus = resolve;
        });
        throw { message: 'Session status was unavailable.', code: '08006' };
      }
      if (command === 'transaction_status') return { state: 'idle', gridPending: false };
      return original(command, args);
    };
  });
  const sql = 'UPDATE customers SET display_name = NULL';
  await editorText(page, sql);
  await run(page).click();
  await expect(activity(page)).toContainText('Updating session');
  await expect(activity(page).getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
  await expect(run(page)).toBeDisabled();
  await page.evaluate(() => (window as unknown as { failStatus(): void }).failStatus());
  await expect(run(page)).toBeEnabled();
  await expect(page.locator('.status-error')).toHaveAttribute('title', /Could not verify.*08006/);
  const check = page.getByRole('button', { name: 'Check transaction' });
  await check.click();
  await expect(check).toHaveCount(0);
  await expect(page.locator('.status-error')).toHaveCount(0);
  await expect(run(page)).toBeEnabled();
  expect(await executions(page)).toEqual([sql]);
});

test('a lost connection after an unverified BEGIN never moves the next write to a fresh session', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    let checks = 0;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== 'transaction_status') return original(command, args);
      if (++checks === 2) throw { message: 'Session status was unavailable.', code: '08006' };
      return { state: 'idle', gridPending: false, connectionLost: checks > 2 };
    };
  });
  await editorText(page, 'BEGIN');
  await run(page).click();
  await expect(page.getByRole('button', { name: 'Check transaction' })).toBeVisible();
  await editorText(page, 'UPDATE customers SET display_name = NULL');
  await run(page).click();
  await expect(page.getByText(/previous transaction ended with its connection/)).toBeVisible();
  await expect(page.locator('.status-error')).toHaveAttribute('title', /SQL was not executed/);
  await expect(run(page)).toBeEnabled();
  expect(await executions(page)).toEqual(['BEGIN']);
});

test('full SQL search finds a match past the preview and opens it without rerunning', async ({
  page,
}) => {
  await connect(page);
  const sql = "SELECT '" + 'x'.repeat(160) + "' AS UniqueColumn";
  for (const statement of [sql, 'SELECT 42']) {
    await editorText(page, statement);
    await run(page).click();
    await expect(run(page)).toBeEnabled();
  }
  await chooseExplorerEntry(page, 'Query History');
  const search = page.getByRole('searchbox', { name: 'Search query history' });
  await expect(page.locator('.history-item')).toHaveCount(2);
  await search.fill('not-here');
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  await search.fill('  UNIQUEcolumn ');
  const match = page.locator('.history-item');
  await expect(match).toHaveCount(1);
  await expect(match).toContainText('UniqueColumn');
  await expect(match).toHaveAttribute('title', /Verification workspace/);
  await page.screenshot({ path: 'verification/query-recovery/history.png' });
  await match.click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(sql);
  expect(await executions(page)).toEqual([sql, 'SELECT 42']);
  await search.press('Escape');
  await expect(page.locator('.history-item')).toHaveCount(2);
});
