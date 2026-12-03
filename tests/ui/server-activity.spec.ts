import { connect, editorText, expect, test } from './fixture';

interface ActivityHost {
  activityRequests: { command: string; signal?: { pid: number; terminate: boolean } }[];
  activityFails: boolean;
  __TAURI_INTERNALS__: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
}

test.beforeEach(async ({ page }) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as ActivityHost;
    host.activityRequests = [];
    host.activityFails = false;
    const invoke = host.__TAURI_INTERNALS__.invoke;
    const backend = (pid: number, state: string, query: string, blockedBy: number[] = []) => ({
      pid,
      user: 'app',
      database: 'postgres',
      application: 'psql',
      client: '127.0.0.1/32',
      state,
      wait: blockedBy.length ? 'Lock: relation' : '',
      stateSeconds: 75,
      transactionSeconds: state === 'idle' ? null : 3700,
      blockedBy,
      query,
    });
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== 'server_activity' && command !== 'signal_server_backend')
        return invoke(command, args);
      const signal = args?.signal as ActivityHost['activityRequests'][number]['signal'];
      host.activityRequests.push({ command, signal });
      if (host.activityFails) throw { message: 'connection refused' };
      return {
        signalled: signal ? true : null,
        backends: [
          backend(41, 'idle in transaction', 'LOCK TABLE customers'),
          backend(42, 'active', 'SELECT count(*) FROM customers', [41]),
          backend(43, 'idle', 'SELECT 1'),
        ],
      };
    };
  });
});

async function open(page: import('@playwright/test').Page) {
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Server Activity…', exact: true }).click();
  return page.getByRole('region', { name: 'Server activity', exact: true });
}

test('activity shows blocking backends and signals only the confirmed selection', async ({
  page,
}) => {
  const dialog = await open(page);
  await expect(dialog.getByRole('row')).toHaveCount(4);
  await expect(dialog.getByRole('row').nth(2)).toContainText('1m 15s');
  await expect(dialog.getByRole('row').nth(2)).toContainText('1h 1m');
  await expect(dialog.getByRole('row').nth(2)).toContainText('Lock: relation');
  await dialog.getByLabel('Hide idle').check();
  await expect(dialog.getByRole('row')).toHaveCount(3);
  await expect(dialog.getByRole('button', { name: 'Cancel query' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Select backend 42' }).click();
  await expect(dialog.getByLabel('Selected query')).toHaveText('SELECT count(*) FROM customers');
  await dialog.getByRole('button', { name: 'Cancel query' }).click();
  await expect(dialog.getByRole('status')).toContainText('Cancellation was sent to backend 42');
  await dialog.getByRole('button', { name: 'Select backend 41' }).click();
  await dialog.getByRole('button', { name: 'Terminate session…' }).click();
  expect(
    (await page.evaluate(() => (window as unknown as ActivityHost).activityRequests)).filter(
      (request) => request.signal,
    ),
  ).toEqual([{ command: 'signal_server_backend', signal: { pid: 42, terminate: false } }]);
  await dialog.getByRole('button', { name: 'Confirm: terminate 41' }).click();
  await expect(dialog.getByRole('status')).toContainText('Termination was sent to backend 41');
  expect(
    (await page.evaluate(() => (window as unknown as ActivityHost).activityRequests)).at(-1),
  ).toEqual({ command: 'signal_server_backend', signal: { pid: 41, terminate: true } });
});

test('a failed read shows the error and retries on request', async ({ page }) => {
  await page.evaluate(() => {
    (window as unknown as ActivityHost).activityFails = true;
  });
  const dialog = await open(page);
  await expect(dialog.getByRole('alert')).toContainText('connection refused');
  await page.evaluate(() => {
    (window as unknown as ActivityHost).activityFails = false;
  });
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('row')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('a source-bound monitor leaves SQL editable and the selected backend survives switching dock views', async ({
  page,
}) => {
  const monitor = await open(page);
  await monitor.getByRole('button', { name: 'Select backend 42' }).click();
  await editorText(page, 'SELECT 7;');
  await page.keyboard.press('Meta+Enter');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    )
    .toContain('SELECT 7;');
  await expect(monitor).toBeVisible();
  const views = page.getByRole('group', { name: 'Services view', exact: true });
  await views.getByRole('button', { name: 'Query results', exact: true }).click();
  await expect(monitor).toBeHidden();
  await views.getByRole('button', { name: 'Server activity', exact: true }).click();
  await expect(monitor.getByLabel('Selected query')).toContainText(
    'SELECT count(*) FROM customers',
  );
  await monitor.getByRole('button', { name: 'Close server activity' }).click();
  await expect(monitor).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeFocused();
});

test('changing a monitored endpoint prevents signals from reaching its replacement', async ({
  page,
}) => {
  const monitor = await open(page);
  await monitor.getByRole('button', { name: 'Select backend 42' }).click();
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Data Sources…', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await settings.getByLabel('Host', { exact: true }).fill('replacement.test');
  await settings.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(settings.getByRole('status')).toContainText('Data source saved.');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await monitor.getByRole('button', { name: 'Cancel query', exact: true }).click();
  await expect(monitor.getByRole('alert')).toContainText('The project or data source changed.');
  expect(
    (await page.evaluate(() => (window as unknown as ActivityHost).activityRequests)).filter(
      (call) => call.signal,
    ),
  ).toEqual([]);
});

test('opening a monitor temporarily reveals Services and preserves later layout choices', async ({
  page,
}) => {
  await page.clock.install();
  const dock = page.getByRole('region', { name: 'Services', exact: true });
  const toggle = page.getByRole('button', { name: 'Services', exact: true });
  await expect(dock).toHaveCount(0);
  let monitor = await open(page);
  await monitor.getByRole('button', { name: 'Close server activity' }).click();
  await expect(dock).toHaveCount(0);
  await toggle.click();
  await dock.getByRole('button', { name: 'Hide Services', exact: true }).click();
  monitor = await open(page);
  await monitor.getByRole('button', { name: 'Select backend 42' }).click();
  await monitor.getByLabel('Refresh every 5 seconds').check();
  await page.keyboard.press('Control+Shift+F12');
  await expect(dock).toHaveCount(0);
  const reads = await page.evaluate(
    () => (window as unknown as ActivityHost).activityRequests.length,
  );
  await page.clock.fastForward(6000);
  expect(
    await page.evaluate(() => (window as unknown as ActivityHost).activityRequests.length),
  ).toBe(reads);
  await page.keyboard.press('Control+Shift+F12');
  await expect(monitor.getByLabel('Selected query')).toContainText('SELECT count(*)');
  await monitor.getByRole('button', { name: 'Close server activity' }).click();
  await expect(dock).toHaveCount(0);
  monitor = await open(page);
  await dock.getByRole('button', { name: 'Hide Services', exact: true }).click();
  await expect(dock).toHaveCount(0);
  await toggle.click();
  await monitor.getByRole('button', { name: 'Close server activity' }).click();
  await expect(dock).toBeVisible();
});
