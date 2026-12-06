import type { Page } from '@playwright/test';
import type { SchemaInfo } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';

const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL editor', exact: true });
const popup = (page: Page) => page.locator('.cm-tooltip-autocomplete');
const selected = (page: Page) =>
  popup(page).locator('li[aria-selected="true"] .cm-completionLabel');
async function completeAt(page: Page, marked: string) {
  const sql = marked.replace('|', '');
  await editorText(page, sql, marked.indexOf('|'));
  await page.keyboard.press('Control+Space');
  await expect(popup(page)).toBeVisible();
  return sql;
}
async function records(page: Page) {
  return page.evaluate(
    () => (window as unknown as { insertionRecords: unknown[] }).insertionRecords,
  );
}
async function noExecution(page: Page) {
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
}
async function quotedSchema(page: Page) {
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const value = await invoke(command, args);
      if (!['get_schema', 'introspect_source'].includes(command)) return value;
      const schema = value as SchemaInfo;
      return {
        ...schema,
        schemas: [...schema.schemas, 'Work " Space'],
        tables: schema.tables.map((table) =>
          table.name === 'customers'
            ? { ...table, schema: 'Work " Space', name: 'Order Lines' }
            : table,
        ),
      };
    };
  });
  await page.getByRole('button', { name: 'Refresh schema', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const project = JSON.parse(localStorage.getItem('test-workspace')!).projects[0];
        return Object.values(project.schemaCache ?? {}).some((value) =>
          (value as { schema: SchemaInfo }).schema.schemas.includes('Work " Space'),
        );
      }),
    )
    .toBe(true);
}

test.beforeEach(async ({ page }) => {
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      insertionRecords: unknown[];
    };
    host.insertionRecords = [];
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'record_completion_selection')
        host.insertionRecords.push(structuredClone(args));
      return invoke(command, args);
    };
  });
  await connect(page);
});

test('Control-period accepts a schema, opens its tables and creates one undoable learned choice', async ({
  page,
}) => {
  const sql = await completeAt(page, 'SELECT * FROM pub|; SELECT 9;');
  await expect(selected(page)).toHaveText('public');
  await page.keyboard.press('Control+.');
  await expect(editor(page)).toHaveText('SELECT * FROM public.; SELECT 9;');
  await expect(popup(page)).toBeVisible();
  await expect(popup(page)).toContainText('customers');
  await expect(popup(page)).toContainText('orders');
  await expect.poll(async () => (await records(page)).length).toBe(1);
  await page.keyboard.press('Escape');
  expect(await records(page)).toHaveLength(1);
  await page.keyboard.press('Meta+z');
  await expect(editor(page)).toHaveText(sql);
  await noExecution(page);
});

test('typing a period accepts a selected schema and leaves the next completion unaccepted', async ({
  page,
}) => {
  await completeAt(page, 'SELECT * FROM pub|');
  await expect(selected(page)).toHaveText('public');
  await page.keyboard.type('.');
  await expect(editor(page)).toHaveText('SELECT * FROM public.');
  await expect(popup(page)).toBeVisible();
  await expect(popup(page)).toContainText('customers');
  await expect.poll(async () => (await records(page)).length).toBe(1);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  expect(await records(page)).toHaveLength(1);
  await noExecution(page);
});

test('alias and unaliased table qualifiers chain to only their own columns', async ({ page }) => {
  for (const scenario of [
    {
      marked: 'SELECT c| FROM public.customers c;',
      label: 'c',
      expected: 'SELECT c. FROM public.customers c;',
    },
    {
      marked: 'SELECT cust| FROM public.customers;',
      label: 'customers',
      expected: 'SELECT customers. FROM public.customers;',
    },
  ]) {
    await completeAt(page, scenario.marked);
    await expect(selected(page)).toHaveText(scenario.label);
    await page.keyboard.press('Control+.');
    await expect(editor(page)).toHaveText(scenario.expected);
    await expect(popup(page)).toBeVisible();
    await expect(popup(page)).toContainText('display_name');
    await expect(popup(page)).not.toContainText('customer_id');
    await page.keyboard.press('Escape');
  }
  expect(await records(page)).toEqual([]);
  await noExecution(page);
});

test('accept-with-period reuses an existing dot and preserves the following identifier', async ({
  page,
}) => {
  await completeAt(page, 'SELECT c|.id FROM public.customers c; SELECT 7;');
  await expect(selected(page)).toHaveText('c');
  await page.keyboard.press('Control+.');
  await expect(editor(page)).toHaveText('SELECT c.id FROM public.customers c; SELECT 7;');
  await expect(popup(page)).toBeVisible();
  await expect(popup(page)).toContainText('display_name');
  await page.keyboard.press('ArrowDown');
  await expect(selected(page)).toHaveText('display_name');
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveText('SELECT c.display_name FROM public.customers c; SELECT 7;');
  await noExecution(page);
});

test('a quoted schema closes and escapes its identifier before the period and keeps the follow-up popup usable', async ({
  page,
}) => {
  await quotedSchema(page);
  const sql = await completeAt(page, 'SELECT * FROM "Work|";');
  for (
    let count = 0;
    count < 24 && (await selected(page).textContent()) !== 'Work " Space';
    count++
  )
    await page.keyboard.press('ArrowDown');
  await expect(selected(page)).toHaveText('Work " Space');
  await page.keyboard.press('Control+.');
  await expect(editor(page)).toHaveText('SELECT * FROM "Work "" Space".;');
  await expect(popup(page)).toBeVisible();
  await expect(selected(page)).toHaveText('Order Lines');
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveText('SELECT * FROM "Work "" Space"."Order Lines";');
  await expect.poll(async () => (await records(page)).length).toBe(2);
  await page.keyboard.press('Meta+z');
  await expect(editor(page)).toHaveText('SELECT * FROM "Work "" Space".;');
  await page.keyboard.press('Meta+z');
  await expect(editor(page)).toHaveText(sql);
  const existing = await completeAt(page, 'SELECT * FROM "Work|"."Old Name";');
  for (
    let count = 0;
    count < 24 && (await selected(page).textContent()) !== 'Work " Space';
    count++
  )
    await page.keyboard.press('ArrowDown');
  await expect(selected(page)).toHaveText('Work " Space');
  await page.keyboard.press('Control+.');
  await expect(editor(page)).toHaveText('SELECT * FROM "Work "" Space"."Old Name";');
  await expect(popup(page)).toBeVisible();
  await expect(selected(page)).toHaveText('Order Lines');
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveText('SELECT * FROM "Work "" Space"."Order Lines";');
  await expect.poll(async () => (await records(page)).length).toBe(4);
  await page.keyboard.press('Meta+z');
  await expect(editor(page)).toHaveText('SELECT * FROM "Work "" Space"."Old Name";');
  await page.keyboard.press('Meta+z');
  await expect(editor(page)).toHaveText(existing);
  const incomplete = await completeAt(page, 'SELECT * FROM "Work|TAIL";');
  for (
    let count = 0;
    count < 24 && (await selected(page).textContent()) !== 'Work " Space';
    count++
  )
    await page.keyboard.press('ArrowDown');
  await expect(selected(page)).toHaveText('Work " Space');
  await page.keyboard.press('Control+.');
  await expect(editor(page)).toHaveText(incomplete);
  expect(await records(page)).toHaveLength(4);
  await noExecution(page);
});

test('typing a period never accepts a function, column, numeric expression, string or comment suggestion', async ({
  page,
}) => {
  for (const scenario of [
    { marked: 'SELECT low|', expected: 'SELECT low.' },
    {
      marked: 'SELECT dis| FROM public.customers;',
      expected: 'SELECT dis. FROM public.customers;',
    },
    { marked: 'SELECT 1|', expected: 'SELECT 1.' },
    { marked: "SELECT 'pub|'", expected: "SELECT 'pub.'" },
    { marked: 'SELECT 1; -- pub|', expected: 'SELECT 1; -- pub.' },
  ]) {
    const sql = scenario.marked.replace('|', '');
    await editorText(page, sql, scenario.marked.indexOf('|'));
    await page.keyboard.press('Control+Space');
    if (scenario.marked.startsWith('SELECT low') || scenario.marked.startsWith('SELECT dis'))
      await expect(popup(page)).toBeVisible();
    await page.keyboard.type('.');
    await expect(editor(page)).toHaveText(scenario.expected);
    await page.keyboard.press('Escape');
  }
  expect(await records(page)).toEqual([]);
  await noExecution(page);
});

test('Control-period with no popup leaves SQL intact and returning to a console keeps its chained popup closed', async ({
  page,
}) => {
  await editorText(page, 'SELECT 1;');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+.');
  await expect(editor(page)).toHaveText('SELECT 1;');
  await expect(popup(page)).not.toBeVisible();
  await completeAt(page, 'SELECT * FROM pub|');
  await page.keyboard.press('Control+.');
  await expect(editor(page)).toHaveText('SELECT * FROM public.');
  await expect(popup(page)).toBeVisible();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await expect(popup(page)).not.toBeVisible();
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(editor(page)).toHaveText('SELECT * FROM public.');
  await page.clock.install();
  await page.clock.runFor(300);
  await expect(popup(page)).not.toBeVisible();
  await page.clock.resume();
  await page.keyboard.press('Control+Space');
  await expect(popup(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await records(page)).length).toBe(1);
  await noExecution(page);
});

test('typing a period accepts only the matching schema segment of a qualified table suggestion without training that table', async ({
  page,
}) => {
  await quotedSchema(page);
  await completeAt(page, 'SELECT * FROM Wor|');
  await expect(selected(page)).toHaveText('Work " Space.Order Lines');
  await page.keyboard.type('.');
  await expect(editor(page)).toHaveText('SELECT * FROM "Work "" Space".');
  await expect(popup(page)).toBeVisible();
  await expect(selected(page)).toHaveText('Order Lines');
  await page.keyboard.press('Escape');
  expect(await records(page)).toEqual([]);
  await noExecution(page);
});

test('Control-period preserves a plain identifier tail and Tab replaces it in the follow-up popup', async ({
  page,
}) => {
  const sql = await completeAt(page, 'SELECT * FROM pub|TAIL; SELECT 9;');
  await expect(selected(page)).toHaveText('public');
  await page.keyboard.press('Control+.');
  await expect(editor(page)).toHaveText('SELECT * FROM public.TAIL; SELECT 9;');
  await expect(popup(page)).toBeVisible();
  await expect(selected(page)).toHaveText('customers');
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveText('SELECT * FROM public.customers; SELECT 9;');
  await expect.poll(async () => (await records(page)).length).toBe(2);
  await page.keyboard.press('Meta+z');
  await expect(editor(page)).toHaveText('SELECT * FROM public.TAIL; SELECT 9;');
  await page.keyboard.press('Meta+z');
  await expect(editor(page)).toHaveText(sql);
  await noExecution(page);
});

async function foreignKeySchema(
  page: Page,
  mode: 'simple' | 'quoted-composite' | 'missing-column' | 'wrong-schema' = 'simple',
) {
  await page.evaluate((kind) => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const value = await invoke(command, args);
      if (!['get_schema', 'introspect_source'].includes(command)) return value;
      const schema = value as SchemaInfo;
      const composite = kind === 'quoted-composite';
      const tables = schema.tables.map((table) => ({
        ...table,
        name: composite
          ? table.name === 'customers'
            ? 'Client Records'
            : table.name === 'orders'
              ? 'Order Lines'
              : table.name
          : table.name,
        columns: table.columns.map((column, index) =>
          composite &&
          ((table.name === 'customers' && index === 1) || (table.name === 'orders' && index === 2))
            ? { ...column, name: 'tenant_id', dataType: 'integer' }
            : column,
        ),
      }));
      const knownTables =
        kind === 'wrong-schema'
          ? [
              ...tables,
              { ...tables.find((table) => table.name === 'customers')!, schema: 'archive' },
            ]
          : tables;
      return {
        ...schema,
        schemas: kind === 'wrong-schema' ? [...schema.schemas, 'archive'] : schema.schemas,
        tables: knownTables,
        foreignKeys: [
          {
            schema: 'public',
            table: composite ? 'Order Lines' : 'orders',
            columns: composite ? ['tenant_id', 'customer_id'] : ['customer_id'],
            referencedSchema: kind === 'wrong-schema' ? 'archive' : 'public',
            referencedTable: composite ? 'Client Records' : 'customers',
            referencedColumns: composite
              ? ['tenant_id', 'id']
              : [kind === 'missing-column' ? 'missing' : 'id'],
          },
        ],
      };
    };
  }, mode);
  await page.getByRole('button', { name: 'Refresh schema', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate((kind) => {
        const project = JSON.parse(localStorage.getItem('test-workspace')!).projects[0];
        return Object.values(project.schemaCache ?? {}).some((value) => {
          const key = (value as { schema: SchemaInfo }).schema.foreignKeys?.[0];
          return (
            key?.table === (kind === 'quoted-composite' ? 'Order Lines' : 'orders') &&
            key.referencedSchema === (kind === 'wrong-schema' ? 'archive' : 'public') &&
            key.referencedColumns[0] ===
              (kind === 'quoted-composite'
                ? 'tenant_id'
                : kind === 'missing-column'
                  ? 'missing'
                  : 'id')
          );
        });
      }, mode),
    )
    .toBe(true);
}
async function smartCompleteAt(page: Page, marked: string) {
  const sql = marked.replace('|', '');
  await editorText(page, sql, marked.indexOf('|'));
  await page.keyboard.press('Control+Shift+Space');
  await expect(popup(page)).toBeVisible();
  return sql;
}

test('smart JOIN accepts a linked table with its alias and ON predicate while normal completion inserts only the table', async ({
  page,
}) => {
  await foreignKeySchema(page);
  const marked = 'SELECT * FROM public.customers c JOIN |; SELECT 9;';
  await completeAt(page, marked);
  await expect(selected(page)).toHaveText('orders');
  await expect(
    popup(page).locator('li[aria-selected="true"] .cm-completionDetail'),
  ).not.toContainText(' ON ');
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveText('SELECT * FROM public.customers c JOIN orders; SELECT 9;');
  const sql = await smartCompleteAt(page, marked);
  await expect(selected(page)).toHaveText('orders');
  await expect(popup(page).locator('li[aria-selected="true"] .cm-completionDetail')).toHaveText(
    'AS o ON o.customer_id = c.id',
  );
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveText(
    'SELECT * FROM public.customers c JOIN orders AS o ON o.customer_id = c.id; SELECT 9;',
  );
  await expect.poll(async () => (await records(page)).length).toBe(2);
  await page.keyboard.press('Meta+z');
  await expect(editor(page)).toHaveText(sql);
  await noExecution(page);
});

test('smart JOIN quotes composite FK identifiers and chooses a collision-free generated alias', async ({
  page,
}) => {
  await foreignKeySchema(page, 'quoted-composite');
  for (const scenario of [
    { alias: '"Client Alias"', generated: 'ol' },
    { alias: 'ol', generated: 'ol2' },
  ]) {
    const marked = `SELECT * FROM public."Client Records" AS ${scenario.alias} JOIN Ord|;`;
    const sql = await smartCompleteAt(page, marked);
    await expect(selected(page)).toHaveText('Order Lines');
    const condition = `${scenario.generated}.tenant_id = ${scenario.alias}.tenant_id AND ${scenario.generated}.customer_id = ${scenario.alias}.id`;
    await expect(popup(page).locator('li[aria-selected="true"] .cm-completionDetail')).toHaveText(
      `AS ${scenario.generated} ON ${condition}`,
    );
    await page.keyboard.press('Tab');
    await expect(editor(page)).toHaveText(
      `SELECT * FROM public."Client Records" AS ${scenario.alias} JOIN "Order Lines" AS ${scenario.generated} ON ${condition};`,
    );
    await page.keyboard.press('Meta+z');
    await expect(editor(page)).toHaveText(sql);
  }
  await noExecution(page);
});

test('smart JOIN preserves existing aliases and ON clauses and does not append predicates to CROSS or NATURAL joins', async ({
  page,
}) => {
  await foreignKeySchema(page);
  for (const marked of [
    'SELECT * FROM public.customers c JOIN ord| o ON o.customer_id = c.id;',
    'SELECT * FROM public.customers c JOIN ord| ON orders.customer_id = c.id;',
    'SELECT * FROM public.customers c CROSS JOIN ord|;',
    'SELECT * FROM public.customers c NATURAL JOIN ord|;',
  ]) {
    await smartCompleteAt(page, marked);
    await expect(selected(page)).toHaveText('orders');
    await expect(
      popup(page).locator('li[aria-selected="true"] .cm-completionDetail'),
    ).not.toContainText(' ON ');
    await page.keyboard.press('Tab');
    await expect(editor(page)).toHaveText(marked.replace('ord|', 'orders'));
  }
  await noExecution(page);
});

test('FK predicates complete an empty ON expression but never duplicate an equality RHS or escape a shadowed alias', async ({
  page,
}) => {
  await foreignKeySchema(page);
  const condition = 'o.customer_id = c.id';
  const sql = await smartCompleteAt(
    page,
    'SELECT * FROM public.orders o JOIN public.customers c ON |; SELECT 9;',
  );
  await expect(selected(page)).toHaveText(condition);
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveText(
    `SELECT * FROM public.orders o JOIN public.customers c ON ${condition}; SELECT 9;`,
  );
  await page.keyboard.press('Meta+z');
  await expect(editor(page)).toHaveText(sql);
  await smartCompleteAt(
    page,
    'SELECT * FROM public.orders o JOIN public.customers c ON o.customer_id = |;',
  );
  await expect(
    popup(page).locator('.cm-completionLabel', {
      hasText: new RegExp(`^${condition.replaceAll('.', '\\.')}$`),
    }),
  ).toHaveCount(0);
  await popup(page)
    .locator('li[role="option"]')
    .filter({ has: page.locator('.cm-completionLabel', { hasText: /^c\.id$/ }) })
    .click();
  await expect(editor(page)).toHaveText(
    `SELECT * FROM public.orders o JOIN public.customers c ON ${condition};`,
  );
  await smartCompleteAt(
    page,
    'SELECT * FROM public.customers c WHERE EXISTS (SELECT * FROM public.orders c JOIN public.orders o ON |);',
  );
  await expect(
    popup(page)
      .locator('.cm-completionDetail')
      .filter({ hasText: /foreign key/ }),
  ).toHaveCount(0);
  await noExecution(page);
});

test('stale FK columns and same-name tables in another schema never create a smart JOIN or ON predicate', async ({
  page,
}) => {
  for (const mode of ['missing-column', 'wrong-schema'] as const) {
    await foreignKeySchema(page, mode);
    await smartCompleteAt(page, 'SELECT * FROM public.customers c JOIN ord|;');
    await expect(selected(page)).toHaveText('orders');
    await expect(
      popup(page).locator('li[aria-selected="true"] .cm-completionDetail'),
    ).not.toContainText(' ON ');
    await page.keyboard.press('Escape');
    await smartCompleteAt(page, 'SELECT * FROM public.orders o JOIN public.customers c ON |;');
    await expect(
      popup(page)
        .locator('.cm-completionDetail')
        .filter({ hasText: /foreign key/ }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  expect(await records(page)).toEqual([]);
  await noExecution(page);
});
