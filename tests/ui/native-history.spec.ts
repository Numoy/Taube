import type { Page } from '@playwright/test';
import { editorText, expect, test } from './fixture';
import { editGridCell, gridCell, menuAction, openEditableGrid } from './gridSupport';

interface HistoryHost {
  __fieldworkTest: {
    emitMenuAction(id: string): void;
    setAssistantReady(): void;
    setAiChatResponse(response: { text: string; sql: string }): void;
    executed: string[];
  };
}

async function nativeHistory(page: Page, action: 'undo' | 'redo') {
  await page.evaluate(
    (action) => (window as unknown as HistoryHost).__fieldworkTest.emitMenuAction(`edit.${action}`),
    action,
  );
}

test('native history commands undo and redo an AI application in the SQL editor', async ({
  page,
}) => {
  await editorText(page, 'SELECT 1;');
  const panel = page.getByRole('region', { name: 'AI chat', exact: true });
  await page.evaluate(() => {
    const fixture = (window as unknown as HistoryHost).__fieldworkTest;
    fixture.setAssistantReady();
    fixture.setAiChatResponse({ text: 'Use the requested value.', sql: 'SELECT 22;' });
  });
  await panel.getByRole('textbox', { name: 'AI chat message' }).fill('Use 22 instead.');
  await panel.getByRole('button', { name: 'Send AI message' }).click();
  await panel.getByRole('button', { name: 'Apply changes', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'SQL editor' });
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText('SELECT 22;');
  await nativeHistory(page, 'undo');
  await expect(editor).toHaveText('SELECT 1;');
  await nativeHistory(page, 'redo');
  await expect(editor).toHaveText('SELECT 22;');
  await expect(panel.getByRole('textbox', { name: 'AI chat message' })).toHaveValue('');
  expect(
    await page.evaluate(() => (window as unknown as HistoryHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('native history commands preserve ordinary chat typing and leave SQL unchanged', async ({
  page,
}) => {
  await editorText(page, 'SELECT 123;');
  const input = page.getByRole('textbox', { name: 'AI chat message' });
  await input.click();
  await page.keyboard.insertText('Explain this query.');
  await nativeHistory(page, 'undo');
  await expect(input).toHaveValue('');
  await nativeHistory(page, 'redo');
  await expect(input).toHaveValue('Explain this query.');
  await expect(input).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 123;');
});

test('native history commands operate on connection fields while the editor is blocked by a dialog', async ({
  page,
}) => {
  await editorText(page, 'SELECT 123;');
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  const input = page.getByLabel('Connection name', { exact: true });
  await input.click();
  await page.keyboard.insertText('Synthetic connection');
  await nativeHistory(page, 'undo');
  await expect(input).toHaveValue('');
  await nativeHistory(page, 'redo');
  await expect(input).toHaveValue('Synthetic connection');
  await expect(input).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 123;');
});

test('native history commands undo action-search text without reaching the SQL editor', async ({
  page,
}) => {
  await editorText(page, 'SELECT 123;');
  await page.getByRole('button', { name: 'Find Action', exact: true }).click();
  const input = page
    .getByRole('dialog', { name: 'Find Action' })
    .getByRole('textbox', { name: 'Search actions' });
  await input.click();
  await page.keyboard.insertText('query');
  await nativeHistory(page, 'undo');
  await expect(input).toHaveValue('');
  await nativeHistory(page, 'redo');
  await expect(input).toHaveValue('query');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 123;');
});

test('workspace Edit menu restores the focused composer for ordinary undo', async ({ page }) => {
  await editorText(page, 'SELECT 123;');
  const input = page.getByRole('textbox', { name: 'AI chat message' });
  await input.click();
  await page.keyboard.insertText('Keep SQL unchanged.');
  await page
    .getByRole('menubar', { name: 'Application menu' })
    .getByRole('menuitem', { name: 'Edit', exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Undo', exact: true }).click();
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 123;');
});

test('native undo retains grid draft ownership instead of changing the editor', async ({
  page,
}) => {
  await openEditableGrid(page);
  const sql = await page.getByRole('textbox', { name: 'SQL editor' }).innerText();
  await editGridCell(page, 0, 1, 'display_name', 'Edited Ada');
  await gridCell(page, 0, 1).focus();
  await menuAction(page, 'edit.undo');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await menuAction(page, 'edit.redo');
  await expect(gridCell(page, 0, 1)).toHaveText('Edited Ada');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText(sql);
});

test('history commands do not fall through from an unrelated focused control to SQL', async ({
  page,
}) => {
  await editorText(page, 'SELECT 123;');
  await page.getByRole('button', { name: 'Run query', exact: false }).focus();
  await nativeHistory(page, 'undo');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 123;');
  expect(
    await page.evaluate(() => (window as unknown as HistoryHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('paired keyboard and native history delivery performs one edit', async ({ page }) => {
  await editorText(page, 'SELECT 123;');
  const editor = page.getByRole('textbox', { name: 'SQL editor' });
  await page.evaluate(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'z',
        code: 'KeyZ',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    (window as unknown as HistoryHost).__fieldworkTest.emitMenuAction('edit.undo');
  });
  await expect(editor).toHaveText('SELECT current_database(), current_user;');
  await page.evaluate(() => {
    (window as unknown as HistoryHost).__fieldworkTest.emitMenuAction('edit.redo');
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'z',
        code: 'KeyZ',
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(editor).toHaveText('SELECT 123;');
});
