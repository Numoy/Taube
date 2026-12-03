import { connect, editorText, expect, test } from './fixture';

test('inline syntax hints clear when SQL is repaired and never leak across query tabs', async ({
  page,
}) => {
  await editorText(page, 'SELECT (1');
  await expect(page.locator('.cm-sql-warning')).toHaveAttribute('title', 'Unclosed (. Add ).');
  await page.keyboard.type(')');
  await expect(page.locator('.cm-sql-warning')).toHaveCount(0);
  await editorText(page, "SELECT 'unfinished");
  await expect(page.locator('.cm-sql-warning')).toHaveAttribute(
    'title',
    'Unterminated string literal.',
  );
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await expect(page.locator('.cm-sql-warning')).toHaveCount(0);
  await editorText(page, "SELECT $$literal ( ' $$;");
  await expect(page.locator('.cm-sql-warning')).toHaveCount(0);
});

test('server error underline points into the executed selection and disappears after edits', async ({
  page,
}) => {
  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = native.invoke;
    native.invoke = async (command, args) => {
      if (command === 'execute_query')
        throw { message: 'Synthetic diagnostic error', code: '42601', position: 8 };
      return invoke(command, args);
    };
  });
  await connect(page);
  await editorText(page, 'SELECT 1;\nSELECT broken;');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Meta+Enter');
  await expect(page.locator('.cm-sql-error')).toHaveText('b');
  await page.keyboard.type('x');
  await expect(page.locator('.cm-sql-error')).toHaveCount(0);
});

test('loaded schema marks missing alias columns and ambiguous references without executing SQL', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT c.missing FROM customers c;');
  await expect(page.locator('.cm-sql-warning')).toHaveText('missing');
  await expect(page.locator('.cm-sql-warning')).toHaveAttribute(
    'title',
    'Column “missing” does not exist on “c” in the loaded schema.',
  );
  await editorText(page, 'SELECT id FROM customers c JOIN orders o ON o.customer_id = c.id;');
  await expect(page.locator('.cm-sql-warning')).toHaveText('id');
  await expect(page.locator('.cm-sql-warning')).toHaveAttribute(
    'title',
    'Column “id” is ambiguous. Qualify it with “c” or “o”.',
  );
  await editorText(page, 'SELECT c.id FROM customers c JOIN orders o ON o.customer_id = c.id;');
  await expect(page.locator('.cm-sql-warning')).toHaveCount(0);
  await editorText(page, 'WITH q AS (SELECT * FROM unknown_source) SELECT q.title FROM q;');
  await expect(page.locator('.cm-sql-warning')).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
});

test('schema arrival refreshes diagnostics and valid function signatures clear warnings', async ({
  page,
}) => {
  await editorText(page, 'SELECT c.missing FROM customers c;');
  await expect(page.locator('.cm-sql-warning')).toHaveCount(0);
  await connect(page);
  await expect(page.locator('.cm-sql-warning')).toHaveText('missing');
  await editorText(page, 'SELECT lower()');
  await expect(page.locator('.cm-sql-warning')).toHaveAttribute(
    'title',
    '“lower” expects 1 argument; this call has 0.',
  );
  await editorText(page, 'SELECT lower(display_name) FROM customers');
  await expect(page.locator('.cm-sql-warning')).toHaveCount(0);
});
