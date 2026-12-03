import { connect, editorText, expect, test } from './fixture';
import type { Page } from '@playwright/test';
import type { InstalledAssistantStatus } from '../../src/shared/ai';

type Args = Record<string, unknown>;
interface Host {
  __TAURI_INTERNALS__: { invoke(name: string, args?: Args): Promise<unknown> };
  __fieldworkTest: {
    emitMenuAction(action: string): void;
    copied: string[];
    executed: string[];
    aiChatRequests: unknown[];
  };
  pty: {
    starts: Args[];
    writes: number[];
    sizes: Args[];
    closes: number[];
    emit(value: string | null): void;
    release(): void;
  };
}
const panel = (page: Page) => page.getByRole('region', { name: 'AI chat', exact: true });

async function prepare(page: Page, delayed = false) {
  await connect(page);
  await editorText(page, "SELECT 'private fixture literal';");
  await page.evaluate((delayStart) => {
    const host = window as unknown as Host;
    const original = host.__TAURI_INTERNALS__.invoke;
    let pending: ((bytes: number[] | null) => void) | undefined;
    const backlog: (number[] | null)[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pty: Host['pty'] = {
      starts: [],
      writes: [],
      sizes: [],
      closes: [],
      release,
      emit(text) {
        const bytes = text === null ? null : Array.from(new TextEncoder().encode(text));
        if (pending) {
          const respond = pending;
          pending = undefined;
          respond(bytes);
        } else backlog.push(bytes);
      },
    };
    host.pty = pty;
    host.__TAURI_INTERNALS__.invoke = async (name, args = {}) => {
      if (name === 'claude_terminal_start') {
        pty.starts.push(args);
        if (delayStart) await held;
        pty.emit('\u001b[31mREADY\u001b[0m\r\n');
        return 81;
      }
      if (name === 'claude_terminal_write') {
        pty.writes.push(...(args.bytes as number[]));
        return;
      }
      if (name === 'claude_terminal_read')
        return backlog.length
          ? backlog.shift()
          : new Promise((resolve) => {
              pending = resolve;
            });
      if (name === 'claude_terminal_resize') {
        pty.sizes.push(args);
        return;
      }
      if (name === 'claude_terminal_close') {
        pty.closes.push(args.session as number);
        pty.emit(null);
        return;
      }
      return original(name, args);
    };
    host.__fieldworkTest.emitMenuAction('ai.settings');
  }, delayed);
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await settings.getByLabel('AI provider', { exact: true }).selectOption('claude');
  await settings.getByRole('button', { name: 'Allow Claude Code' }).click();
  await settings.getByRole('button', { name: 'Done' }).click();
  return panel(page);
}

test('terminal accepts explicit input, renders control sequences, resizes and survives hiding', async ({
  page,
}) => {
  const chat = await prepare(page);
  await expect(chat.getByRole('button', { name: 'Start session' })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as Host).pty.starts.length)).toBe(0);
  await chat.getByRole('button', { name: 'Start session' }).click();
  await expect(chat.getByText('Session active')).toBeVisible();
  await expect(chat.locator('.xterm-accessibility-tree')).toContainText('READY');
  const starts = await page.evaluate(() => (window as unknown as Host).pty.starts);
  expect(starts).toHaveLength(1);
  expect(Object.keys(starts[0]).sort()).toEqual(['cols', 'expectedRevision', 'rows']);
  await page.evaluate(async () => {
    const host = window as unknown as Host;
    const status = (await host.__TAURI_INTERNALS__.invoke(
      'installed_assistant_status',
    )) as InstalledAssistantStatus;
    await host.__TAURI_INTERNALS__.invoke('configure_installed_assistant', {
      provider: 'codex',
      approved: true,
      expectedRevision: status.revision,
    });
  });
  await chat.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('manual input');
  await page.keyboard.press('Enter');
  await expect
    .poll(() =>
      page.evaluate(() =>
        new TextDecoder().decode(Uint8Array.from((window as unknown as Host).pty.writes)),
      ),
    )
    .toContain('manual input\r');
  await page.keyboard.press('Control+z');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Host).pty.writes.includes(26)))
    .toBe(true);
  await page.getByRole('separator', { name: 'Resize AI chat' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Host).pty.sizes.length))
    .toBeGreaterThan(0);
  await chat.getByRole('button', { name: 'Hide AI chat' }).click();
  await page.getByRole('button', { name: 'AI chat', exact: true }).click();
  await expect(chat.getByText('Session active')).toBeVisible();
  await chat.getByRole('button', { name: 'End session' }).click();
  await expect(chat.getByText('Session ended')).toBeVisible();
  const log = await page.evaluate(() => {
    const { pty, __fieldworkTest: app } = window as unknown as Host;
    return {
      starts: pty.starts.length,
      closes: pty.closes,
      executed: app.executed,
      ai: app.aiChatRequests,
    };
  });
  expect(log).toEqual({ starts: 1, closes: [81], executed: [], ai: [] });
});

test('revoking permission during a delayed start closes the late terminal without writing input', async ({
  page,
}) => {
  const chat = await prepare(page, true);
  await chat.getByRole('button', { name: 'Start session' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Host).pty.starts.length))
    .toBe(1);
  await page.evaluate(async () => {
    const host = window as unknown as Host;
    const status = (await host.__TAURI_INTERNALS__.invoke(
      'installed_assistant_status',
    )) as InstalledAssistantStatus;
    await host.__TAURI_INTERNALS__.invoke('configure_installed_assistant', {
      provider: 'claude',
      approved: false,
      expectedRevision: status.revision,
    });
  });
  await expect(chat.getByRole('button', { name: 'Start session' })).toBeDisabled();
  await page.evaluate(() => (window as unknown as Host).pty.release());
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Host).pty.closes))
    .toEqual([81]);
  expect(await page.evaluate(() => (window as unknown as Host).pty.writes)).toEqual([]);
});

test('terminal Edit menu copies and pastes without sending a delayed paste after focus moves', async ({
  page,
}) => {
  const chat = await prepare(page);
  await chat.getByRole('button', { name: 'Start session' }).click();
  await expect(chat.locator('.xterm-accessibility-tree')).toContainText('READY');
  const input = chat.locator('.xterm-helper-textarea');
  await input.focus();
  const menu = (action: string) =>
    page.evaluate(
      (value) => (window as unknown as Host).__fieldworkTest.emitMenuAction(value),
      action,
    );
  await menu('edit.selectAll');
  await menu('edit.copy');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Host).__fieldworkTest.copied.at(-1)))
    .toContain('READY');
  await page.evaluate(() =>
    (window as unknown as Host).__fieldworkTest.copied.push('explicit paste'),
  );
  await menu('edit.paste');
  const written = () =>
    page.evaluate(() =>
      new TextDecoder().decode(Uint8Array.from((window as unknown as Host).pty.writes)),
    );
  await expect.poll(written).toContain('explicit paste');
  const before = await written();
  await page.evaluate(() => {
    const host = window as unknown as Host;
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (name, args) =>
      name === 'read_text'
        ? new Promise((resolve) => {
            host.pty.release = () => resolve('discard this late paste');
          })
        : invoke(name, args);
  });
  await menu('edit.paste');
  await page.getByRole('textbox', { name: 'SQL editor' }).click();
  await page.evaluate(async () => {
    (window as unknown as Host).pty.release();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  expect(await written()).toBe(before);
});

test('End during launch finishes closing before allowing a fresh start', async ({ page }) => {
  const chat = await prepare(page, true);
  await chat.getByRole('button', { name: 'Start session' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Host).pty.starts.length))
    .toBe(1);
  await chat.getByRole('button', { name: 'End session' }).click();
  await expect(chat.getByText('Ending…')).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Start new session' })).toHaveCount(0);
  await page.evaluate(() => (window as unknown as Host).pty.release());
  await expect(chat.getByRole('button', { name: 'Start new session' })).toBeEnabled();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Host).pty.closes))
    .toEqual([81]);
});
