import { connect, editorText, expect, test } from './fixture';

test('a focused datasource row follows the highlighted keyboard choice', async ({ page }) => {
  await connect(page);
  await page.evaluate(() => {
    const workspace = JSON.parse(localStorage.getItem('test-workspace')!);
    workspace.projects[0].profiles = ['Alpha', 'Beta'].map((name, index) => ({
      id: `keyboard-source-${index}`,
      config: {
        name,
        host: 'localhost',
        port: 5432,
        database: 'postgres',
        user: 'postgres',
        password: '',
        tls: 'disable',
      },
      sourcePath: null,
      sourceId: null,
      warnings: [],
      requiresPassword: false,
    }));
    localStorage.setItem('test-workspace', JSON.stringify(workspace));
  });
  await page.reload();
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Data source selector', exact: true });
  await menu.getByRole('menuitemcheckbox').first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitemcheckbox').nth(1)).toHaveClass(/keyboard-selected/);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Beta',
  );
});

test('a focused statement option executes the highlighted keyboard choice', async ({ page }) => {
  await connect(page);
  const query = 'SELECT (SELECT 2) AS nested;\nSELECT 3;';
  await editorText(page, query, query.indexOf('2') + 1);
  await page.getByRole('button', { name: 'Choose statements to execute', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Statements', exact: true });
  const choices = dialog.getByRole('option');
  await choices.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(choices.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    )
    .toEqual(['SELECT (SELECT 2) AS nested;']);
});
