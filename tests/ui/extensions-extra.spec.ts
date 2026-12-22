import type { QueryResult } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';
import { gridCell, installGridFixture } from './gridSupport';

test('TimescaleDB and pg_cron result views render when matching query results arrive', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(() => {
    const extensions = [
      { name: 'timescaledb', schema: 'public', version: '2.16.0' },
      { name: 'pg_cron', schema: 'pg_catalog', version: '1.6' },
      { name: 'ltree', schema: 'public', version: '1.2' },
      { name: 'hstore', schema: 'public', version: '1.8' },
    ];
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
      if (command === 'get_schema' || command === 'introspect_source') {
        return { ...(result as Record<string, unknown>), extensions };
      }
      if (command !== 'execute_query') return result;
      const sql = String(args?.sql ?? '');
      const query = result as QueryResult;
      if (sql.includes('cron.job')) {
        query.statements[0].columns = [
          { name: 'jobid', dataTypeId: 20, dataType: 'bigint' },
          { name: 'schedule', dataTypeId: 25, dataType: 'text' },
          { name: 'command', dataTypeId: 25, dataType: 'text' },
          { name: 'active', dataTypeId: 16, dataType: 'boolean' },
        ];
        query.statements[0].rows = [['1', '*/5 * * * *', 'VACUUM ANALYZE orders;', 't']];
        query.statements[0].edit = null;
      } else if (sql.includes('metrics')) {
        query.statements[0].columns = [
          { name: 'bucket', dataTypeId: 1184, dataType: 'timestamptz' },
          { name: 'cpu', dataTypeId: 701, dataType: 'double precision' },
        ];
        query.statements[0].rows = [
          ['2026-12-21T00:00:00Z', '24.5'],
          ['2026-12-21T01:00:00Z', '24.5'],
        ];
        query.statements[0].edit = null;
      } else if (sql.includes('ext_types')) {
        query.statements[0].columns = [
          { name: 'id', dataTypeId: 23, dataType: 'integer' },
          { name: 'attrs', dataTypeId: 0, dataType: 'hstore' },
          { name: 'path', dataTypeId: 0, dataType: 'ltree' },
        ];
        query.statements[0].rows = [['1', '"env"=>"prod", "note"=>NULL', 'Top.Science.Physics']];
        query.statements[0].edit = null;
      }
      return query;
    };
  });

  await connect(page);

  await editorText(page, 'SELECT jobid, schedule, command, active FROM cron.job;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await page.getByRole('button', { name: 'Cron Jobs', exact: true }).click();
  const cronView = page.getByLabel('pg_cron schedule view', { exact: true });
  await expect(cronView).toBeVisible();
  await expect(cronView).toContainText('Every 5 minutes');
  await expect(cronView).toContainText('VACUUM ANALYZE orders;');
  await cronView.locator('.ext-cron-card').first().click();
  await cronView.locator('.ext-cron-card').first().dblclick();

  await editorText(page, 'SELECT bucket, cpu FROM metrics;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await page.getByRole('button', { name: 'Time Series', exact: true }).click();
  const tsView = page.getByLabel('TimescaleDB time-series view', { exact: true });
  await expect(tsView).toBeVisible();
  await expect(tsView).toContainText('2 time-ordered samples');
  await expect(tsView.locator('svg.result-chart-svg')).toBeVisible();
  await tsView.locator('circle.chart-point').first().click();
  await tsView.getByLabel('Time-series time column', { exact: true }).selectOption('0');
  await tsView.getByLabel('Time-series metric column', { exact: true }).selectOption('1');

  await editorText(page, 'SELECT id, attrs, path FROM ext_types;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await gridCell(page, 0, 1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Inspect Row', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Record inspector' });
  const hstoreCard = inspector.getByLabel('hstore key-value preview', { exact: true });
  await expect(hstoreCard).toBeVisible();
  await expect(hstoreCard).toContainText('prod');
  await hstoreCard.getByRole('button', { name: 'Copy JSON', exact: true }).click();
  const ltreeCard = inspector.getByLabel('ltree hierarchy preview', { exact: true });
  await expect(ltreeCard).toBeVisible();
  await expect(ltreeCard).toContainText('Physics');
  await ltreeCard.getByRole('button', { name: 'Copy path', exact: true }).click();
});
