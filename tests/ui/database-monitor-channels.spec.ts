import { connect, expect, test } from './fixture';

test('Database Monitor displays locks, slow queries, storage health, and live LISTEN/NOTIFY channels', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const testApi = (
      window as unknown as { __taubeTest: { emitEvent(event: string, payload?: unknown): void } }
    ).__taubeTest;
    const original = native.invoke;
    const subscribed = new Set<string>();
    let healthCalls = 0;
    let failListen = false;
    let failNotify = false;
    let failUnlisten = false;
    native.invoke = async (command, args) => {
      if (command === 'server_activity') {
        return { signalled: null, backends: [] };
      }
      if (command === 'database_health') {
        healthCalls += 1;
        if (healthCalls === 1) throw { message: 'Temporary health read failure' };
        if (healthCalls === 3) {
          return {
            locks: [],
            slowQueries: [],
            slowQueriesAvailable: false,
            slowQueriesNote: 'Extension not installed',
            storage: [],
            unusedIndexes: [],
            cacheHitRatio: null,
            progress: [],
          };
        }
        return {
          locks: [
            {
              pid: 512,
              blockedBy: [500],
              user: 'app',
              database: 'postgres',
              relation: 'public.orders',
              mode: 'AccessExclusiveLock',
              lockType: 'relation',
              granted: false,
              waitSeconds: 18,
              query: 'ALTER TABLE public.orders ADD COLUMN note text',
            },
          ],
          slowQueries: [
            {
              queryId: '1001',
              query: 'SELECT * FROM public.orders WHERE total > $1',
              calls: 420,
              totalTimeMs: 12450.5,
              meanTimeMs: 29.64,
              rows: 9800,
              sharedHitRatio: 98.4,
            },
          ],
          slowQueriesAvailable: true,
          slowQueriesNote: null,
          storage: [
            {
              schema: 'public',
              name: 'orders',
              totalBytes: 2048000,
              tableBytes: 1536000,
              indexBytes: 512,
              liveTuples: 10000,
              deadTuples: 3500,
              deadRatio: 25.9,
            },
          ],
          unusedIndexes: [
            {
              schema: 'public',
              table: 'orders',
              index: 'orders_legacy_idx',
              sizeBytes: 262144,
              scans: 0,
            },
          ],
          cacheHitRatio: 99.42,
          progress: [
            {
              kind: 'VACUUM',
              pid: 700,
              database: 'postgres',
              relation: 'public.orders',
              phase: 'scanning heap',
              percent: 62.5,
            },
          ],
        };
      }
      if (command === 'start_channel_listener') {
        if (failListen) {
          failListen = false;
          throw { message: 'Channel limit exceeded' };
        }
        if (args?.channel === 'bad_chan') {
          failListen = true;
          throw { message: 'Invalid channel name' };
        }
        subscribed.add(String(args?.channel ?? ''));
        return Array.from(subscribed);
      }
      if (command === 'stop_channel_listener') {
        if (failUnlisten) {
          failUnlisten = false;
          throw { message: 'Unlisten failed' };
        }
        if (args?.channel === 'orders_events' && subscribed.has('fail_unlisten')) {
          failUnlisten = false;
          subscribed.delete('fail_unlisten');
          throw { message: 'Unlisten failed' };
        }
        if (args?.channel) subscribed.delete(String(args.channel));
        else subscribed.clear();
        return Array.from(subscribed);
      }
      if (command === 'send_channel_notification') {
        if (failNotify) {
          failNotify = false;
          throw { message: 'Notify rejected' };
        }
        const channel = String(args?.channel ?? '');
        const payload = String(args?.payload ?? '');
        if (channel === 'reject_chan') {
          throw { message: 'Notify rejected' };
        }
        if (subscribed.has(channel)) {
          testApi.emitEvent('pg-channel-notification', {
            channel,
            payload,
            pid: 9001,
            receivedAt: String(Date.now()),
          });
        }
        return null;
      }
      return original(command, args);
    };
  });

  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Server Activity…', exact: true }).click();
  const monitor = page.getByRole('region', { name: 'Server activity', exact: true });
  await expect(monitor).toBeVisible();

  await monitor.getByRole('tab', { name: 'Locks', exact: true }).click();
  await expect(monitor.getByRole('alert')).toContainText('Temporary health read failure');
  await monitor.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(monitor.getByRole('table', { name: 'Database locks' })).toContainText(
    'AccessExclusiveLock',
  );

  await monitor.getByRole('tab', { name: 'Slow Queries', exact: true }).click();
  await expect(monitor.getByRole('table', { name: 'Slow queries' })).toContainText('12450.5');
  await monitor.getByRole('button', { name: 'Open', exact: true }).click();

  await monitor.getByRole('tab', { name: 'Storage & Health', exact: true }).click();
  await expect(monitor).toContainText('99.42%');
  await expect(monitor.getByRole('table', { name: 'Table storage and bloat' })).toContainText(
    '25.9%',
  );
  await expect(monitor.getByRole('table', { name: 'Unused indexes' })).toContainText(
    'orders_legacy_idx',
  );
  await monitor.getByRole('button', { name: 'Drop SQL', exact: true }).click();

  await monitor.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(monitor).toContainText('No user tables found');
  await monitor.getByRole('tab', { name: 'Locks', exact: true }).click();
  await expect(monitor).toContainText('No active relation locks');
  await monitor.getByRole('tab', { name: 'Slow Queries', exact: true }).click();
  await expect(monitor).toContainText('Extension not installed');

  await monitor.getByRole('tab', { name: 'Channels', exact: true }).click();
  await monitor.getByLabel('Channel to listen on', { exact: true }).fill('bad_chan');
  await monitor.getByRole('button', { name: 'Listen', exact: true }).click();
  await expect(monitor.getByRole('alert')).toContainText('Invalid channel name');

  await monitor.getByLabel('Channel to listen on', { exact: true }).fill('orders_events');
  await monitor.getByRole('button', { name: 'Listen', exact: true }).click();
  await expect(monitor.getByRole('alert')).toContainText('Channel limit exceeded');

  await monitor.getByRole('button', { name: 'Listen', exact: true }).click();
  await expect(monitor.getByLabel('Subscribed channels', { exact: true })).toContainText(
    'orders_events',
  );
  await monitor.getByLabel('Channel to listen on', { exact: true }).fill('fail_unlisten');
  await monitor.getByRole('button', { name: 'Listen', exact: true }).click();

  await monitor.getByLabel('Notify channel', { exact: true }).fill('reject_chan');
  await monitor.getByRole('button', { name: 'Send NOTIFY', exact: true }).click();
  await expect(monitor.getByRole('alert')).toContainText('Notify rejected');

  await monitor.getByLabel('Notify channel', { exact: true }).fill('orders_events');
  await monitor.getByLabel('Notify payload', { exact: true }).fill('{"id":77}');
  await monitor.getByRole('button', { name: 'Send NOTIFY', exact: true }).click();
  await expect(monitor.getByLabel('Received notifications', { exact: true })).toContainText(
    '"id": 77',
  );
  await monitor.getByLabel('Notify payload', { exact: true }).fill('plain message');
  await monitor.getByRole('button', { name: 'Send NOTIFY', exact: true }).click();
  await monitor.getByLabel('Notify payload', { exact: true }).fill('{invalid');
  await monitor.getByRole('button', { name: 'Send NOTIFY', exact: true }).click();
  await expect(monitor.getByLabel('Received notifications', { exact: true })).toContainText(
    'plain message',
  );
  await monitor.getByRole('button', { name: 'Copy payload 1', exact: true }).click();
  await monitor.getByLabel('Filter notifications', { exact: true }).fill('77');
  await expect(monitor.getByLabel('Received notifications', { exact: true })).toContainText('77');
  await monitor.getByLabel('Filter notifications', { exact: true }).fill('');
  await monitor.getByRole('button', { name: 'Pause', exact: true }).click();
  await monitor.getByRole('button', { name: 'Resume', exact: true }).click();
  await monitor.getByRole('button', { name: 'Clear', exact: true }).click();
  await monitor.getByRole('button', { name: 'Unlisten orders_events', exact: true }).click();
  await expect(monitor.getByRole('alert')).toContainText('Unlisten failed');
  await monitor.getByRole('button', { name: 'Unlisten all', exact: true }).click();
  await expect(monitor.getByLabel('Subscribed channels', { exact: true })).toHaveCount(0);
});
