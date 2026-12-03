import { chooseRightPane, connect, editorText, expect, test } from './fixture';

test('database explorer selection preserves editor SQL and keyboard opening matches object actions', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT current_user;');
  const publicNode = page.getByRole('treeitem', { name: 'public', exact: true });
  await page.getByRole('button', { name: 'public', exact: true }).click();
  await expect(publicNode).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: 'Expand public.customers' }).click();
  await page.getByRole('button', { name: 'id: integer', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'SELECT current_user;',
  );
  const customers = page.getByRole('treeitem', { name: 'customers', exact: true });
  await customers.focus();
  await page.keyboard.press('F4');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'FROM "public"."customers"',
  );
  await expect(page.locator('.result-grid')).toBeVisible();
  await page.screenshot({ path: 'BirdSQL-parity-workbench.png' });
  await page.getByRole('button', { name: 'public', exact: true }).click();
  await page.keyboard.press('Shift+Escape');
  await expect(
    page.getByRole('tree', { name: 'Default database objects', exact: true }),
  ).toHaveCount(0);
});

test('compact tool windows and connection controls remain visible in both themes at minimum window size', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await page.screenshot({ path: 'BirdSQL-parity-light.png' });
  await page.setViewportSize({ width: 900, height: 680 });
  await expect(page.getByRole('button', { name: 'Explorer', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport();
  await page.screenshot({ path: 'BirdSQL-parity-connections.png' });
  await page.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeInViewport();
  await page.screenshot({ path: 'BirdSQL-parity-ssh.png' });
});

test('native macOS chrome uses the pane switcher and system-menu fallback', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'isTauri', { value: true });
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Main menu', exact: true })).toBeVisible();
  await expect(
    page.getByRole('menubar', { name: 'Application menu', exact: true }),
  ).not.toBeVisible();
  await connect(page);
  await chooseRightPane(page, 'Files');
  await expect(
    page.getByRole('complementary', { name: 'Files tool window', exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: 'BirdSQL-parity-native-chrome.png' });
  await page.getByRole('button', { name: 'Find Action', exact: true }).click();
  await page.getByLabel('Search actions', { exact: true }).fill('Reformat');
  await expect(page.getByRole('option', { name: /Reformat Code/ })).toBeInViewport();
  await page.screenshot({ path: 'BirdSQL-parity-find-action.png' });
});
