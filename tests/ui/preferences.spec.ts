import { connect, editorText, expect, test } from './fixture';

test('font size supports sequential typing while incomplete and invalid drafts never replace valid preferences', async ({
  page,
}) => {
  await page.keyboard.press('Meta+,');
  const dialog = page.getByRole('dialog', { name: 'Preferences', exact: true });
  const fontSize = dialog.getByLabel('Editor font size', { exact: true });
  const storedSize = () =>
    page.evaluate(
      () => JSON.parse(localStorage.getItem('birdsql-preferences')!).editorFontSize as number,
    );
  await fontSize.click();
  await fontSize.press('Meta+A');
  await fontSize.pressSequentially('15');
  await expect(fontSize).toHaveValue('15');
  await expect.poll(storedSize).toBe(15);
  await fontSize.press('Meta+A');
  await fontSize.press('Backspace');
  await expect(fontSize).toHaveValue('');
  expect(await storedSize()).toBe(15);
  await fontSize.press('Tab');
  await expect(fontSize).toHaveValue('15');
  for (const invalid of ['1', '25', '9']) {
    await fontSize.click();
    await fontSize.press('Meta+A');
    await fontSize.pressSequentially(invalid);
    await expect(fontSize).toHaveValue(invalid);
    expect(await storedSize()).toBe(15);
    await fontSize.press('Tab');
    await expect(fontSize).toHaveValue('15');
  }
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toBeVisible();
  await page.keyboard.press('Meta+,');
  await expect(fontSize).toHaveValue('15');
  await fontSize.click();
  await fontSize.press('Meta+A');
  await fontSize.pressSequentially('2');
  await dialog.getByRole('button', { name: 'Reset workspace preferences', exact: true }).click();
  await expect(fontSize).toHaveValue('13');
  await expect.poll(storedSize).toBe(13);
});

test('workspace preferences persist and restore the editor and interface after restart', async ({
  page,
}) => {
  await page.keyboard.press('Meta+,');
  const dialog = page.getByRole('dialog', { name: 'Preferences', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Theme', { exact: true }).selectOption('light');
  await dialog.getByLabel('Editor font size', { exact: true }).fill('18');
  await dialog.getByLabel('Interface density', { exact: true }).selectOption('comfortable');
  await dialog.getByLabel('Default rows per page', { exact: true }).selectOption('1000');
  await dialog.getByLabel('Run with no SQL selected', { exact: true }).selectOption('statement');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
  await page.keyboard.press('Meta+,');
  await expect(dialog.getByLabel('Editor font size', { exact: true })).toHaveValue('18');
  await expect(dialog.getByLabel('Default rows per page', { exact: true })).toHaveValue('1000');
  await expect(dialog.getByLabel('Run with no SQL selected', { exact: true })).toHaveValue(
    'statement',
  );
  await dialog.getByRole('button', { name: 'SQL completion', exact: true }).click();
  await expect(dialog.getByLabel('Learn from selected suggestions')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('explicit SQL selection takes priority over the whole-script preference', async ({ page }) => {
  await connect(page);
  await page.keyboard.press('Meta+,');
  const dialog = page.getByRole('dialog', { name: 'Preferences', exact: true });
  await dialog.getByLabel('Run with no SQL selected', { exact: true }).selectOption('script');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await editorText(page, 'SELECT 101;\nSELECT 202;');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Meta+Enter');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { executed: string[] } }
        ).__fieldworkTest.executed.at(-1),
      ),
    )
    .toBe('SELECT 202;');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Meta+Enter');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { executed: string[] } }
        ).__fieldworkTest.executed.at(-1),
      ),
    )
    .toBe('SELECT 101;\nSELECT 202;');
});

test('connection policy and environment travel with the connection and remain visible', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database' }).click();
  const manager = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await manager.getByLabel('Connection name', { exact: true }).fill('Protected production');
  await manager.getByLabel('Connection environment', { exact: true }).selectOption('production');
  await expect(manager.getByLabel('Read-only connection', { exact: true })).toBeChecked();
  await manager.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            __fieldworkTest: { connected: { environment?: string; readOnly?: boolean }[] };
          }
        ).__fieldworkTest.connected.at(-1),
      ),
    )
    .toMatchObject({ environment: 'production', readOnly: true });
  const source = page.getByRole('button', { name: 'Choose data source', exact: true });
  await expect(source).toContainText('Prod');
  await source.click();
  await page.getByRole('textbox', { name: 'Search data sources', exact: true }).fill('production');
  await expect(page.getByRole('menuitemcheckbox', { name: /Protected production/ })).toContainText(
    'Read only',
  );
});

test('saved read-only changes do not label an existing writable session as protected', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Data Sources…', exact: true }).click();
  const manager = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await manager.getByLabel('Read-only connection', { exact: true }).check();
  await manager.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(manager.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await manager.getByRole('button', { name: 'Cancel', exact: true }).click();
  const source = page.getByRole('button', { name: 'Choose data source', exact: true });
  await expect(source.locator('.readonly-badge')).toHaveCount(0);
  await source.click();
  await expect(
    page.getByRole('menuitemcheckbox', { name: /Verification workspace/ }),
  ).toContainText('Read only');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { connected: unknown[] } }).__fieldworkTest
          .connected.length,
    ),
  ).toBe(1);
});

test('MCP database access is off by default and saved only when enabled in Data Sources', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Data Sources…', exact: true }).click();
  const manager = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  const access = manager.getByLabel('Allow MCP clients to read this database', { exact: true });
  await expect(access).not.toBeChecked();
  await access.check();
  await manager.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(manager.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await expect
    .poll(() =>
      page
        .evaluate(() => JSON.stringify(localStorage))
        .then((saved) => saved.includes('mcpAccess')),
    )
    .toBe(true);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { connected: unknown[] } }).__fieldworkTest
          .connected.length,
    ),
  ).toBe(1);
});
