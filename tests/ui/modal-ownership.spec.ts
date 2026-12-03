import { connect, editorText, expect, test } from './fixture';

for (const mode of ['Analyze query', 'Compare schemas'] as const) {
  test(`${mode} blocks native menu execution and tab changes until its review closes`, async ({
    page,
  }) => {
    await connect(page);
    await editorText(page, 'SELECT captured_review;');
    await page
      .getByRole('menuitem', { name: mode === 'Analyze query' ? 'Run' : 'File', exact: true })
      .click();
    await page
      .getByRole('menuitem', {
        name: mode === 'Analyze query' ? 'Analyze Query…' : 'Compare Schemas…',
        exact: true,
      })
      .click();
    const dialog = page.getByRole('dialog', { name: mode, exact: true });
    await expect(dialog).toBeVisible();
    const tabs = page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab');
    const originalCount = await tabs.count();
    await page.evaluate(() => {
      const host = window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } };
      for (const id of [
        'run.statement',
        'run.all',
        'file.newQuery',
        'file.newSession',
        'file.closeTab',
        'tools.dataSources',
      ])
        host.__fieldworkTest.emitMenuAction(id);
    });
    await expect(dialog).toBeVisible();
    await expect(tabs).toHaveCount(originalCount);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    ).toEqual([]);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
      ).__fieldworkTest.emitMenuAction('file.newQuery'),
    );
    await expect(tabs).toHaveCount(originalCount + 1);
  });
}
