import { connect, editorText, expect, test } from './fixture';

test.beforeEach(async ({ page }) => {
  await page.evaluate(() => {
    const host = window as unknown as {
      planConnectionSessions: string[];
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const native = host.__TAURI_INTERNALS__;
    host.planConnectionSessions = [];
    const invoke = native.invoke;
    native.invoke = async (command, args) => {
      if (command === 'connect_database')
        host.planConnectionSessions.push(String(args?.sessionId ?? 'default'));
      const value = await invoke(command, args);
      if (command !== 'execute_query' || !String(args?.sql).startsWith('EXPLAIN')) return value;
      const measured = String(args?.sql).includes('ANALYZE');
      const Plan = {
        'Node Type': 'Sort',
        'Startup Cost': 1,
        'Total Cost': measured ? 12 : 24,
        'Plan Rows': 10,
        ...(measured
          ? {
              'Actual Rows': 1000,
              'Actual Loops': 1,
              'Actual Total Time': 3,
              'Sort Space Type': 'Disk',
              'Shared Hit Blocks': 25,
            }
          : {}),
        Plans: [
          {
            'Node Type': 'Seq Scan',
            Schema: 'public',
            'Relation Name': 'customers',
            'Plan Rows': 10,
            'Startup Cost': 0,
            'Total Cost': 10,
            Filter: '(id > 0)',
            ...(measured
              ? { 'Actual Rows': 1000, 'Actual Loops': 1, 'Actual Total Time': 1.5 }
              : {}),
          },
        ],
      };
      return {
        durationMs: 2,
        notices: [],
        statements: [
          {
            command: 'EXPLAIN',
            columns: [{ name: 'QUERY PLAN', dataTypeId: 114 }],
            rows: [
              [
                JSON.stringify([
                  { Plan, 'Planning Time': 0.25, ...(measured ? { 'Execution Time': 3.2 } : {}) },
                ]),
              ],
            ],
            rowCount: 1,
            truncated: false,
          },
        ],
      };
    };
  });
  await connect(page);
});

test('Explain opens an estimated plan with keyboard tree navigation and raw JSON without ANALYZE', async ({
  page,
}) => {
  await editorText(page, 'SELECT * FROM customers WHERE id > 0;');
  await page.getByRole('button', { name: 'Explain current statement', exact: true }).click();
  const plan = page.getByRole('region', { name: 'Query plan', exact: true });
  await expect(plan).toBeVisible();
  await expect(plan).toContainText('Estimates only');
  const root = plan.locator('[data-plan-id="0"]');
  await root.focus();
  await page.keyboard.press('ArrowDown');
  await expect(plan.locator('[data-plan-id="0.0"]')).toBeFocused();
  await expect(plan.getByRole('complementary', { name: 'Selected plan operation' })).toContainText(
    '(id > 0)',
  );
  await page.keyboard.press('ArrowLeft');
  await expect(root).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(root).toHaveAttribute('aria-expanded', 'false');
  await expect(plan.locator('[data-plan-id="0.0"]')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(plan.locator('[data-plan-id="0.0"]')).toBeVisible();
  await plan.getByRole('tab', { name: 'Raw JSON', exact: true }).click();
  await expect(plan.getByRole('tabpanel', { name: 'Raw JSON' })).toContainText(
    '"Node Type": "Sort"',
  );
  await plan.getByRole('tab', { name: 'Raw JSON', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(plan.getByRole('tab', { name: 'Compare', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('Home');
  await expect(plan.getByRole('tab', { name: 'Plan tree', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('End');
  await expect(plan.getByRole('tab', { name: 'Compare', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('ArrowLeft');
  await expect(plan.getByRole('tab', { name: 'Raw JSON', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const queries = await page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
  );
  expect(queries).toEqual(['EXPLAIN (FORMAT JSON) SELECT * FROM customers WHERE id > 0;']);
});

test('a saved baseline compares later measured results and labels per-loop observations', async ({
  page,
}) => {
  await editorText(page, 'SELECT * FROM customers;');
  await page.getByRole('button', { name: 'Explain current statement', exact: true }).click();
  const plan = page.getByRole('region', { name: 'Query plan', exact: true });
  await plan.getByRole('button', { name: 'Use as baseline', exact: true }).click();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM customers;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(plan).toContainText('Measured with ANALYZE');
  await expect(plan).toContainText('Row estimate differs by 100×');
  await expect(plan).toContainText('Sort spilled to disk.');
  await expect(plan.getByRole('complementary', { name: 'Selected plan operation' })).toContainText(
    'Shared Hit Blocks',
  );
  await plan.getByRole('tab', { name: 'Compare', exact: true }).click();
  const comparison = plan.getByRole('tabpanel', { name: 'Compare' });
  await expect(comparison).toContainText('One plan contains estimates only.');
  const cost = comparison.getByRole('row').filter({ hasText: 'Estimated total cost' });
  await expect(cost).toContainText('24');
  await expect(cost).toContainText('12');
  await expect(cost).toContainText('-50.0%');
  await comparison.getByRole('button', { name: 'Clear baseline', exact: true }).click();
  await expect(comparison).toContainText('Compare two plans');
});

test('Analyze requires explicit confirmation and cancel leaves the database untouched', async ({
  page,
}) => {
  await editorText(page, 'SELECT * FROM customers;');
  await page.getByRole('menuitem', { name: 'Run', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Analyze Query…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Analyze query', exact: true });
  await expect(dialog).toContainText('ANALYZE runs the SQL');
  await expect(dialog.getByLabel('SQL to analyze')).toHaveValue('SELECT * FROM customers;');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Run', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Analyze Query…', exact: true }).click();
  await dialog.getByRole('button', { name: 'Execute and analyze', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Query plan', exact: true })).toContainText(
    'Measured with ANALYZE',
  );
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual(['EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM customers;']);
  const sessions = await page.evaluate(
    () => (window as unknown as { planConnectionSessions: string[] }).planConnectionSessions,
  );
  expect(sessions).toHaveLength(2);
  expect(sessions[0]).not.toBe(sessions[1]);
  await expect(
    page
      .getByRole('tablist', { name: 'SQL files', exact: true })
      .getByRole('tab', { selected: true }),
  ).toContainText('Analyze');
});

test('pinned plans keep their original SQL and distinct plan tabs do not inherit each other’s view state', async ({
  page,
}) => {
  const original = 'EXPLAIN (FORMAT JSON) SELECT * FROM customers WHERE id = 1;';
  const next = 'EXPLAIN (FORMAT JSON) SELECT * FROM customers WHERE id = 2;';
  await editorText(page, original);
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  const results = page.getByRole('tablist', { name: 'Query results', exact: true });
  await results.getByRole('tab', { name: 'Result 1', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Pin Tab', exact: true }).click();
  await editorText(page, next);
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(results.getByRole('tab', { name: 'Result 2', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const pinned = results.locator('.result-tabs [role=tab]').first();
  await expect(pinned).toHaveText('Result 1');
  await expect(pinned.getByLabel('Pinned result', { exact: true })).toBeVisible();
  await pinned.click();
  const plan = page.getByRole('region', { name: 'Query plan', exact: true });
  await plan.getByRole('tab', { name: 'Raw JSON', exact: true }).click();
  const raw = plan.getByRole('tabpanel', { name: 'Raw JSON', exact: true });
  await raw.getByText('SQL statement', { exact: true }).click();
  await expect(raw.locator('details pre')).toHaveText(original);
  await results.getByRole('tab', { name: 'Result 2', exact: true }).click();
  await expect(plan.getByRole('tab', { name: 'Plan tree', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await plan.getByRole('tab', { name: 'Raw JSON', exact: true }).click();
  await raw.getByText('SQL statement', { exact: true }).click();
  await expect(raw.locator('details pre')).toHaveText(next);
});

test('a mapped table containing plan-shaped JSON keeps its editable result grid', async ({
  page,
}) => {
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== 'execute_query') return invoke(command, args);
      return {
        durationMs: 1,
        notices: [],
        statements: [
          {
            command: 'Statement',
            columns: [
              { name: 'id', dataTypeId: 23 },
              { name: 'QUERY PLAN', dataTypeId: 114 },
            ],
            rows: [
              [
                '1',
                JSON.stringify([
                  { Plan: { 'Node Type': 'Result', 'Plan Rows': 1, 'Total Cost': 1 } },
                ]),
              ],
            ],
            rowCount: 1,
            truncated: false,
            edit: {
              token: 'plan-data-token',
              resultId: 'plan-data-result',
              schema: 'public',
              table: 'saved_plans',
              columns: [
                {
                  name: 'id',
                  nullable: false,
                  hasDefault: false,
                  generated: false,
                  primaryKey: true,
                },
                {
                  name: 'QUERY PLAN',
                  nullable: false,
                  hasDefault: false,
                  generated: false,
                  primaryKey: false,
                },
              ],
            },
          },
        ],
      };
    };
  });
  await editorText(page, 'SELECT * FROM public.saved_plans;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Query plan', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Record inspector', exact: true })).toBeEnabled();
  await expect(page.locator('td[data-column-index="1"]')).toContainText('Node Type');
});
