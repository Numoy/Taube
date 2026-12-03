import type { AiChatResponse } from '../../src/shared/ai';
import { connect, expect, test } from './fixture';
import { editGridCell, gridCell, gridSnapshot, installGridFixture } from './gridSupport';

const sql = 'SELECT id, display_name, email\nFROM public.customers\nORDER BY id;';

for (const [width, height, theme] of [
  [900, 650, 'light'],
  [1380, 850, 'dark'],
] as const) {
  test(`Staging console goes from an AI answer to an explicitly committed edit at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await installGridFixture(page);
    await connect(page, 'Customer analytics', 'staging');
    const source = page.getByRole('button', { name: 'Choose data source', exact: true });
    await expect(source).toContainText('Customer analytics');
    await expect(source).toContainText('Staging');
    if ((await page.locator('html').getAttribute('data-theme')) !== theme)
      await page.getByRole('button', { name: `Switch to ${theme} theme`, exact: true }).click();
    const editor = page.getByRole('textbox', { name: 'SQL editor' });
    await editor.click();
    await editor.press('Meta+a');
    await editor.press('Backspace');
    const chat = page.getByRole('region', { name: 'AI chat', exact: true });
    const chatToggle = page.getByRole('button', { name: 'AI chat', exact: true });
    if (!(await chat.isVisible())) await chatToggle.click();
    if (width === 1380) {
      const alias = source.getByText('Customer analytics', { exact: true });
      await expect
        .poll(() => alias.evaluate((label) => label.scrollWidth <= label.clientWidth))
        .toBe(true);
    }
    await page.evaluate((sql) => {
      const fixture = (
        window as unknown as {
          __fieldworkTest: {
            setAssistantReady(): void;
            setAiChatResponse(answer: Partial<AiChatResponse>): void;
          };
        }
      ).__fieldworkTest;
      fixture.setAssistantReady();
      fixture.setAiChatResponse({
        text: 'The customer name is stored in `public.customers.display_name`. This query also returns the ID and email.',
        sql,
      });
    }, sql);
    await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeDisabled();
    await expect(page.locator('.services-dock')).not.toBeVisible();
    const evidence = `verification/execution-workspace/${width}-${theme}`;
    await page.screenshot({ path: `${evidence}-empty.png` });

    const draft = chat.getByRole('textbox', { name: 'AI chat message' });
    await draft.fill('Write a query to list customers with their name and email.');
    await draft.press('Meta+Enter');
    await chat.getByRole('button', { name: 'Go to public.customers.display_name' }).click();
    await expect(
      page.getByRole('treeitem', { selected: true, name: /display_name/ }),
    ).toBeFocused();
    if (!(await chat.isVisible())) await chatToggle.click();
    await chat.getByRole('button', { name: 'Apply changes', exact: true }).click();
    await expect(editor.locator('.cm-line')).toHaveText(sql.split('\n'));
    expect((await gridSnapshot(page)).executions).toEqual([]);
    await editor.press('Meta+a');
    await expect(page.getByRole('button', { name: 'Run selection', exact: true })).toContainText(
      'Run selection',
    );
    await editor.press('Meta+Enter');
    await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
    await expect(page.locator('.services-dock')).toBeVisible();
    expect((await gridSnapshot(page)).executions).toEqual([sql]);

    await editGridCell(page, 0, 1, 'display_name', 'Ada Byron');
    const tx = page.getByRole('group', { name: 'Transaction', exact: true });
    await expect(tx.getByRole('status')).toContainText('Staged locally');
    await expect(tx.getByText('1 pending row', { exact: true })).toBeInViewport();
    await tx.getByRole('button', { name: 'Submit changes' }).click();
    await expect(tx.getByRole('status')).toContainText('Uncommitted transaction');
    expect((await gridSnapshot(page)).committed[0][1]).toBe('Ada Lovelace');
    const commit = tx.getByRole('button', { name: 'Commit transaction' });
    await expect(commit).toBeInViewport();
    await page.screenshot({ path: `${evidence}-pending.png` });
    await commit.click();
    await expect(tx.getByRole('status')).toHaveText('No pending changes');
    expect((await gridSnapshot(page)).committed[0][1]).toBe('Ada Byron');
  });
}
