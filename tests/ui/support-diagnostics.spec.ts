import type { Page } from '@playwright/test';
import { expect, test } from './fixture';

async function prepare(page: Page) {
  await page.evaluate(() => {
    const native = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __fieldworkTest: { emitMenuAction(id: string): void };
      __supportTest: {
        fail: boolean;
        outcome: 'saved' | 'canceled' | 'failed';
        calls: { command: string; args?: Record<string, unknown> }[];
      };
    };
    const invoke = native.__TAURI_INTERNALS__.invoke;
    native.__supportTest = { fail: false, outcome: 'saved', calls: [] };
    native.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (!['support_diagnostics', 'export_support_diagnostics'].includes(command))
        return invoke(command, args);
      native.__supportTest.calls.push({ command, args });
      if (command === 'export_support_diagnostics') {
        if (native.__supportTest.outcome === 'failed') throw 'private failure data';
        return native.__supportTest.outcome === 'saved';
      }
      if (native.__supportTest.fail) throw 'private failure data';
      return {
        format: 'birdsql-diagnostics',
        version: 1,
        appVersion: '0.3.6',
        revision: 'a'.repeat(40),
        sourceHash: 'b'.repeat(64),
        modifiedBuild: false,
        buildMode: 'release',
        credentialStorage: 'signed-helper',
        operatingSystem: 'macos',
        operatingSystemVersion: '27.0.1',
        architecture: 'aarch64',
        memoryGb: 32,
        localAiAvailable: true,
        localAiBusy: false,
        models: [
          {
            id: 'qwen-coder-7b',
            ready: true,
            present: true,
            downloadedBytes: 4683073536,
            totalBytes: 4683073536,
          },
        ],
      };
    };
    native.__fieldworkTest.emitMenuAction('help.diagnostics');
  });
  return page.getByRole('dialog', { name: 'Support diagnostics', exact: true });
}

test('diagnostics previews technical data and saves only after an explicit action', async ({
  page,
}) => {
  const editor = page.getByRole('textbox', { name: 'SQL editor', exact: true });
  const originalSql = await editor.innerText();
  const dialog = await prepare(page);
  await expect(dialog).toContainText('0.3.6 · aaaaaaa');
  await expect(dialog).toContainText('No database is contacted and nothing is uploaded.');
  await dialog.getByText('Preview report', { exact: true }).click();
  const report = JSON.parse(await dialog.getByLabel('Diagnostic report preview').innerText());
  expect(report.models[0].id).toBe('qwen-coder-7b');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __supportTest: { calls: { command: string }[] } }
        ).__supportTest.calls.map((call) => call.command),
      ),
    )
    .toEqual(['support_diagnostics']);
  await dialog.getByRole('button', { name: 'Save report…' }).click();
  await expect(dialog.getByRole('status')).toHaveText(
    'Diagnostic report saved. Nothing was sent automatically.',
  );
  const calls = await page.evaluate(
    () =>
      (window as unknown as { __supportTest: { calls: { command: string; args?: unknown }[] } })
        .__supportTest.calls,
  );
  expect(calls).toEqual([
    { command: 'support_diagnostics', args: {} },
    { command: 'export_support_diagnostics', args: {} },
  ]);
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(editor).toHaveText(originalSql);
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as {
            __fieldworkTest: {
              connected: unknown[];
              credentialLoads: unknown[];
              executed: unknown[];
            };
          }
        ).__fieldworkTest.connected.length,
    ),
  ).toBe(0);
});

test('diagnostic load and save failures remain retryable and cancel never claims success', async ({
  page,
}) => {
  const dialog = await prepare(page);
  await expect(dialog.getByRole('button', { name: 'Save report…' })).toBeEnabled();
  await page.evaluate(() => {
    (window as unknown as { __supportTest: { fail: boolean } }).__supportTest.fail = true;
  });
  await dialog.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('could not be loaded');
  await expect(dialog).not.toContainText('private failure data');
  await page.evaluate(() => {
    const state = (window as unknown as { __supportTest: { fail: boolean; outcome: string } })
      .__supportTest;
    state.fail = false;
    state.outcome = 'canceled';
  });
  await dialog.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(dialog.getByRole('alert')).not.toBeVisible();
  await dialog.getByRole('button', { name: 'Save report…' }).click();
  await expect(dialog.getByRole('button', { name: 'Save report…' })).toBeEnabled();
  await expect(dialog.getByRole('status')).not.toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __supportTest: { outcome: string } }).__supportTest.outcome = 'failed';
  });
  await dialog.getByRole('button', { name: 'Save report…' }).click();
  await expect(dialog.getByRole('alert')).toContainText('could not be saved');
  await expect(dialog).not.toContainText('private failure data');
  await dialog.getByRole('button', { name: 'Close diagnostics' }).click();
  await expect(dialog).not.toBeVisible();
});

test('diagnostics respects modal ownership and fits the minimum window', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 650 });
  const dialog = await prepare(page);
  await expect(dialog.getByRole('button', { name: 'Save report…' })).toBeEnabled();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('run.statement'),
  );
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: unknown[] } }).__fieldworkTest.executed
          .length,
    ),
  ).toBe(0);
  await dialog.getByText('Preview report', { exact: true }).click();
  const box = await dialog.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(650);
  await dialog.getByRole('button', { name: 'Save report…' }).focus();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Close diagnostics' })).toBeFocused();
});
