import { connect, editorText, expect, test } from './fixture';
import type { Page } from '@playwright/test';

async function sqlDocument(page: Page) {
  return (await page.locator('.cm-content .cm-line').allTextContents()).join('\n');
}

async function cutSelectedSql(page: Page) {
  await page
    .locator('.cm-line')
    .nth(1)
    .click({ button: 'right', position: { x: 32, y: 8 } });
  await page
    .getByRole('menu', { name: 'SQL editor actions', exact: true })
    .getByRole('menuitem', { name: 'Cut', exact: true })
    .click();
}

test('right-clicking selected SQL preserves the selection for copy and Execute', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT 1;\nSELECT 2;');
  await page.keyboard.press('Shift+Home');
  await expect(page.getByRole('button', { name: /Run selection/ })).toBeVisible();
  const line = page.locator('.cm-line').nth(1);
  await line.click({ button: 'right', position: { x: 32, y: 8 } });
  await page
    .getByRole('menu', { name: 'SQL editor actions', exact: true })
    .getByRole('menuitem', { name: 'Copy', exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('SELECT 2;');
  await line.click({ button: 'right', position: { x: 32, y: 8 } });
  await page
    .getByRole('menu', { name: 'SQL editor actions', exact: true })
    .getByRole('menuitem', { name: 'Execute', exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    )
    .toEqual(['SELECT 2;']);
});

test('toolbar execution keeps an exact SQL fragment selected after editor focus changes', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT 1;\nSELECT 2;');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.getByRole('button', { name: /Run selection/ }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    )
    .toEqual(['\nSELECT 2;']);
  await page.getByRole('textbox', { name: 'SQL editor' }).focus();
  await page.keyboard.press('Meta+Enter');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    )
    .toEqual(['\nSELECT 2;', '\nSELECT 2;']);
});

test('SQL selection remains visible with distinct focused and inactive highlights', async ({
  page,
}) => {
  await editorText(page, 'SELECT 1;');
  await page.keyboard.press('Meta+A');
  const highlight = page.locator('.cm-selectionBackground').first();
  await expect(highlight).toBeVisible();
  const focused = await highlight.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(focused).not.toBe('rgba(0, 0, 0, 0)');
  await page.getByRole('button', { name: 'Find Action', exact: true }).click();
  await expect
    .poll(() => highlight.evaluate((element) => getComputedStyle(element).backgroundColor))
    .not.toBe(focused);
  expect(await highlight.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
    'rgba(0, 0, 0, 0)',
  );
  await page.getByRole('button', { name: 'Close Find Action', exact: true }).click();
  await page.getByRole('textbox', { name: 'SQL editor' }).focus();
  await expect
    .poll(() => highlight.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe(focused);
  await expect(page.getByRole('button', { name: 'Run selection', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('SELECT 1;');
});

test('native focus restores a partial SQL selection while pointer focus still moves the caret', async ({
  page,
}) => {
  const sql = 'SELECT 1;\nSELECT 2;';
  await editorText(page, sql);
  await page.keyboard.press('Shift+Home');
  await expect(page.getByRole('button', { name: 'Run selection', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Find Action', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search actions', exact: true }).fill('Format');
  await page.getByRole('button', { name: 'Close Find Action', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'SQL editor' })
    .evaluate((element) => (element as HTMLElement).focus());
  await expect(page.getByRole('button', { name: 'Run selection', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('SELECT 2;');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('edit.copy'),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied,
      ),
    )
    .toEqual(['SELECT 2;']);
  await page.getByRole('textbox', { name: 'AI chat message' }).focus();
  await page
    .locator('.cm-line')
    .first()
    .click({ position: { x: 30, y: 8 } });
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('');
  expect(await sqlDocument(page)).toBe(sql);
});

test('SQL selections stay visible on the caret line in both themes', async ({ page }) => {
  for (const theme of ['dark', 'light']) {
    if (theme === 'light')
      await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
    const sql = 'SELECT 123;';
    await editorText(page, sql);
    const line = page.locator('.cm-activeLine');
    const caretBackground = await line.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    expect(caretBackground).not.toBe('rgba(0, 0, 0, 0)');
    await page.keyboard.press('Meta+a');
    await expect(page.getByRole('button', { name: 'Run selection', exact: true })).toBeVisible();
    await expect
      .poll(() => line.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe('rgba(0, 0, 0, 0)');
    await page.getByRole('button', { name: 'Find Action', exact: true }).click();
    await expect
      .poll(() => line.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe('rgba(0, 0, 0, 0)');
    await page.getByRole('button', { name: 'Close Find Action', exact: true }).click();
    await page.getByRole('textbox', { name: 'SQL editor', exact: true }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect
      .poll(() => line.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe(caretBackground);
    await editorText(page, 'SELECT 1;\nSELECT 2;');
    await page.keyboard.press('Shift+Home');
    await expect
      .poll(() => line.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe('rgba(0, 0, 0, 0)');
    await page.evaluate(() => document.execCommand('selectAll'));
    await expect
      .poll(() => line.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe('rgba(0, 0, 0, 0)');
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
      ).__fieldworkTest.emitMenuAction('edit.copy'),
    );
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as { __fieldworkTest: { copied: string[] } }
          ).__fieldworkTest.copied.at(-1),
        ),
      )
      .toBe('SELECT 1;\nSELECT 2;');
  }
});

test('failed clipboard writes leave selected SQL intact and expose the actual error', async ({
  page,
}) => {
  const sql = 'SELECT 1;\nSELECT 2;';
  await editorText(page, sql);
  await page.keyboard.press('Shift+Home');
  await page.evaluate(() => {
    const state = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = state.__TAURI_INTERNALS__.invoke;
    state.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'copy_text') throw { message: 'Owned fixture clipboard write failed' };
      return original(command, args);
    };
  });
  await cutSelectedSql(page);
  await expect(page.getByRole('alert')).toContainText('Owned fixture clipboard write failed');
  expect(await sqlDocument(page)).toBe(sql);
  await expect(page.getByRole('button', { name: /^Run selection/ })).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied,
    ),
  ).toEqual([]);
});

test('successful Cut writes exact selection then removes it as one undoable edit', async ({
  page,
}) => {
  const sql = 'SELECT 1;\nSELECT 2;';
  await editorText(page, sql);
  await page.keyboard.press('Shift+Home');
  await cutSelectedSql(page);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied,
      ),
    )
    .toEqual(['SELECT 2;']);
  await expect.poll(() => sqlDocument(page)).toBe('SELECT 1;\n');
  await page.keyboard.press('Meta+Z');
  await expect.poll(() => sqlDocument(page)).toBe(sql);
});

test('changing consoles during a held clipboard write does not cut either console', async ({
  page,
}) => {
  const sql = 'SELECT 1;\nSELECT 2;';
  await editorText(page, sql);
  await page.keyboard.press('Shift+Home');
  await page.evaluate(() => {
    const state = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __clipboardHold?: { release(): void };
    };
    const original = state.__TAURI_INTERNALS__.invoke;
    state.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'copy_text')
        await new Promise<void>((resolve) => {
          state.__clipboardHold = { release: resolve };
        });
      return original(command, args);
    };
  });
  await cutSelectedSql(page);
  await expect
    .poll(() =>
      page.evaluate(() => !!(window as unknown as { __clipboardHold?: unknown }).__clipboardHold),
    )
    .toBe(true);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, 'SELECT 99;');
  await page.evaluate(() =>
    (window as unknown as { __clipboardHold: { release(): void } }).__clipboardHold.release(),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied,
      ),
    )
    .toEqual(['SELECT 2;']);
  expect(await sqlDocument(page)).toBe('SELECT 99;');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  expect(await sqlDocument(page)).toBe(sql);
});

test('Copy without a selection copies the caret line with its line break', async ({ page }) => {
  await editorText(page, 'SELECT 1;\nSELECT 2;');
  await page
    .locator('.cm-line')
    .nth(1)
    .click({ button: 'right', position: { x: 32, y: 8 } });
  await page
    .getByRole('menu', { name: 'SQL editor actions', exact: true })
    .getByRole('menuitem', { name: 'Copy', exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied,
      ),
    )
    .toEqual(['SELECT 2;\n']);
  expect(await sqlDocument(page)).toBe('SELECT 1;\nSELECT 2;');
});
