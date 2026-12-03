import { mkdir } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import {
  chooseExplorerEntry,
  chooseRightPane,
  connect,
  editorText,
  expect,
  newProject,
  test,
} from './fixture';
import { editGridCell, gridCell, gridSnapshot, openEditableGrid } from './gridSupport';

const screenshots = 'verification/modern-ui/after';

async function nativeWorkspace(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'isTauri', { value: true });
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Main menu', exact: true })).toBeVisible();
}

async function theme(page: Page, value: 'dark' | 'light') {
  if ((await page.locator('html').getAttribute('data-theme')) !== value) {
    await page.getByRole('button', { name: `Switch to ${value} theme`, exact: true }).click();
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme', value);
}

async function contrasts(page: Page) {
  return page.evaluate(() => {
    const context = document.createElement('canvas').getContext('2d')!;
    const luminance = (value: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const channels = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      });
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const ratio = (foreground: string, background: string) => {
      const values = [luminance(foreground), luminance(background)].sort(
        (left, right) => left - right,
      );
      return (values[1] + 0.05) / (values[0] + 0.05);
    };
    const tokens = getComputedStyle(document.documentElement);
    const results = ['--text', '--strong', '--muted'].flatMap((foreground) =>
      [
        '--chrome',
        '--editor',
        '--side',
        '--surface-raised',
        '--selection',
        '--selection-inactive',
      ].map((background) => ({
        name: `${foreground} on ${background}`,
        ratio: ratio(tokens.getPropertyValue(foreground), tokens.getPropertyValue(background)),
      })),
    );
    const run = getComputedStyle(document.querySelector('.run-button')!);
    results.push({ name: 'Enabled Run label', ratio: ratio(run.color, run.backgroundColor) });
    return results;
  });
}

test.beforeAll(async () => {
  await mkdir(screenshots, { recursive: true });
});

test('native header keeps long project names and every action separate at laptop and desktop sizes', async ({
  page,
}) => {
  await nativeWorkspace(page);
  await newProject(page, 'Commerce analytics and customer reporting workspace');
  for (const viewport of [
    { width: 900, height: 650 },
    { width: 1512, height: 890 },
  ]) {
    await page.setViewportSize(viewport);
    for (const appearance of ['dark', 'light'] as const) {
      await theme(page, appearance);
      const header = await page.locator('.titlebar').evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const items = [...element.querySelectorAll('button, .brand')].flatMap((item) => {
          const box = item.getBoundingClientRect();
          const style = getComputedStyle(item);
          if (
            !box.width ||
            !box.height ||
            style.visibility === 'hidden' ||
            style.display === 'none'
          )
            return [];
          return [
            {
              name: item.getAttribute('aria-label') ?? item.textContent?.trim() ?? 'Brand',
              left: box.left,
              right: box.right,
              top: box.top,
              bottom: box.bottom,
            },
          ];
        });
        return {
          left: bounds.left,
          right: bounds.right,
          top: bounds.top,
          bottom: bounds.bottom,
          items,
        };
      });
      for (const [index, item] of header.items.entries()) {
        expect(item.left, item.name).toBeGreaterThanOrEqual(header.left);
        expect(item.right, item.name).toBeLessThanOrEqual(header.right);
        expect(item.top, item.name).toBeGreaterThanOrEqual(header.top);
        expect(item.bottom, item.name).toBeLessThanOrEqual(header.bottom);
        for (const other of header.items.slice(index + 1)) {
          const overlap =
            Math.min(item.right, other.right) > Math.max(item.left, other.left) &&
            Math.min(item.bottom, other.bottom) > Math.max(item.top, other.top);
          expect(overlap, `${item.name} overlaps ${other.name} at ${viewport.width}px`).toBe(false);
        }
      }
      await page.screenshot({
        path: `${screenshots}/native-header-${viewport.width}-${appearance}.png`,
      });
    }
    await page.keyboard.press('Meta+Shift+a');
    const search = page.getByRole('textbox', { name: 'Search actions', exact: true });
    await expect(search).toBeFocused();
    await search.fill('Reformat');
    await expect(page.getByRole('option', { name: /Reformat Code/ })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Find Action', exact: true })).toHaveCount(0);
  }
});

test('visible Run labels still execute the exact selection and support the keyboard shortcut', async ({
  page,
}) => {
  await nativeWorkspace(page);
  await connect(page);
  for (const viewport of [
    { width: 900, height: 650 },
    { width: 1512, height: 890 },
  ]) {
    await page.setViewportSize(viewport);
    await editorText(page, 'SELECT 101;\nSELECT 202;');
    await page.keyboard.press('Shift+Home');
    const run = page.getByRole('button', { name: 'Run selection', exact: true });
    await expect(run).toBeEnabled();
    const label = await run.evaluate((button) => {
      const node = [...button.childNodes].find(
        (child) => child.nodeType === Node.TEXT_NODE && child.textContent?.includes('Run'),
      )!;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      const bounds = button.getBoundingClientRect();
      return {
        width: text.width,
        height: text.height,
        inside:
          text.left >= bounds.left &&
          text.right <= bounds.right &&
          text.top >= bounds.top &&
          text.bottom <= bounds.bottom,
      };
    });
    expect(label.width).toBeGreaterThan(10);
    expect(label.height).toBeGreaterThan(8);
    expect(label.inside).toBe(true);
    await run.click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as { __fieldworkTest: { executed: string[] } }
          ).__fieldworkTest.executed.at(-1),
        ),
      )
      .toBe('SELECT 202;');
    await editorText(page, `SELECT ${viewport.width};`);
    await page.keyboard.press('Meta+Enter');
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as { __fieldworkTest: { executed: string[] } }
          ).__fieldworkTest.executed.at(-1),
        ),
      )
      .toBe(`SELECT ${viewport.width};`);
  }
});

test('the source selector stays in place as the execution target changes', async ({ page }) => {
  await connect(page, 'Alpha');
  const source = page.getByRole('button', { name: 'Choose data source', exact: true });
  const editor = page.getByRole('textbox', { name: 'SQL editor' });
  for (const viewport of [
    { width: 900, height: 650 },
    { width: 1380, height: 850 },
  ]) {
    await page.setViewportSize(viewport);
    await editorText(page, 'SELECT 1;\n\n');
    await expect(page.getByRole('button', { name: 'Run query', exact: true })).toContainText(
      'No statement',
    );
    const original = (await source.boundingBox())!;
    await editor.press('Meta+a');
    await expect(page.getByRole('button', { name: 'Run selection' })).toBeEnabled();
    expect((await source.boundingBox())!.x).toBeCloseTo(original.x);
    await editor.press('ArrowLeft');
    await expect(page.getByRole('button', { name: 'Run query', exact: true })).toContainText(
      'Run statement',
    );
    expect((await source.boundingBox())!.x).toBeCloseTo(original.x);
    await source.click();
    await expect(page.getByRole('menu', { name: 'Data source selector' })).toBeVisible();
    await page.keyboard.press('Escape');
  }
});

test('normal text and enabled primary labels meet readable contrast in both themes', async ({
  page,
}) => {
  await connect(page);
  const run = page.getByRole('button', { name: 'Run query', exact: true });
  await expect(run).toBeEnabled();
  for (const appearance of ['dark', 'light'] as const) {
    await theme(page, appearance);
    await page.mouse.move(0, 0);
    for (const result of await contrasts(page))
      expect(result.ratio, `${appearance}: ${result.name}`).toBeGreaterThanOrEqual(4.5);
    await run.hover();
    await expect
      .poll(
        async () =>
          (await contrasts(page)).find((result) => result.name === 'Enabled Run label')!.ratio,
        { message: `${appearance}: hovered Run label` },
      )
      .toBeGreaterThanOrEqual(4.5);
  }
});

test('modern native results keep explicit transaction controls and pending edits across themes and tabs', async ({
  page,
}) => {
  await nativeWorkspace(page);
  await page.setViewportSize({ width: 1512, height: 890 });
  await newProject(page, 'Commerce analytics');
  await openEditableGrid(page, false, 1203);
  const originalTab = page.getByRole('tab', { name: 'Query 1.sql', exact: true });
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(
    page,
    'SELECT id, display_name, email\nFROM public.customers\nWHERE id > 20\nORDER BY id;',
  );
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('treeitem', { name: 'Session Query 2', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(
    page,
    'SELECT customer_id, sum(total) AS revenue\nFROM public.orders\nGROUP BY customer_id\nORDER BY revenue DESC;',
  );
  await originalTab.click();
  await page.getByRole('button', { name: 'Expand public.customers', exact: true }).click();
  await expect(page.getByRole('button', { name: 'display_name: text', exact: true })).toBeVisible();
  await editGridCell(page, 0, 1, 'display_name', 'Ada Lovelace · reviewed');
  for (const appearance of ['dark', 'light'] as const) {
    await theme(page, appearance);
    await expect(
      page
        .getByRole('button', { name: 'Commit transaction', exact: true })
        .getByText('Commit', { exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole('button', { name: 'Rollback transaction', exact: true })
        .getByText('Roll back', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText('1 pending row', { exact: true })).toBeVisible();
    await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace · reviewed');
    await page.screenshot({ path: `${screenshots}/native-workspace-${appearance}.png` });
    await gridCell(page, 0, 1).click({ button: 'right' });
    await expect(
      page.getByRole('menu', { name: 'Result cell actions', exact: true }),
    ).toBeInViewport();
    await page.screenshot({ path: `${screenshots}/grid-context-${appearance}.png` });
    await page.keyboard.press('Escape');
  }
  await originalTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(originalTab).toHaveAttribute('aria-selected', 'true');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace · reviewed');
  await page.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  expect((await gridSnapshot(page)).committed[0][1]).toBe('Ada Lovelace');
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open…', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Open Project', exact: true })).toBeInViewport();
  await page.screenshot({ path: `${screenshots}/project-dialog-light.png` });
  await page.keyboard.press('Escape');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setAssistantReady(): void } }
    ).__fieldworkTest.setAssistantReady(),
  );
  await page.getByRole('button', { name: 'Build query with local AI', exact: true }).click();
  const assistant = page.getByRole('dialog', { name: 'Build Query with Local AI', exact: true });
  await assistant.getByLabel('Query request', { exact: true }).fill('List customer names.');
  await assistant.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(assistant.getByLabel('Generated SQL', { exact: true })).toHaveValue(
    'SELECT display_name FROM public.customers;',
  );
  await page.screenshot({ path: `${screenshots}/query-assistant-light.png` });
});

test('export dialogs cover the whole viewport instead of inheriting result pane containment', async ({
  page,
}) => {
  await nativeWorkspace(page);
  await openEditableGrid(page);
  for (const viewport of [
    { width: 900, height: 650 },
    { width: 1512, height: 890 },
  ]) {
    await page.setViewportSize(viewport);
    await page.getByRole('button', { name: 'Export data', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export query results', exact: true });
    await expect(dialog).toBeInViewport();
    const backdrop = await dialog.evaluate((element) => {
      const bounds = element.closest('.modal-backdrop')!.getBoundingClientRect();
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    });
    expect(backdrop).toEqual({ x: 0, y: 0, ...viewport });
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeInViewport();
    await page.screenshot({ path: `${screenshots}/export-dialog-${viewport.width}.png` });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  }
});

test('pane controls switch and reopen tools without executing or changing SQL', async ({
  page,
}) => {
  await nativeWorkspace(page);
  await page.setViewportSize({ width: 900, height: 650 });
  await connect(page);
  await editorText(page, 'SELECT id FROM public.customers;');
  const explorer = page.getByRole('button', { name: 'Explorer', exact: true });
  const navigator = page.getByRole('button', { name: 'Choose explorer view', exact: true });
  const tools = page.getByRole('button', { name: 'Choose right pane', exact: true });
  const chat = page.getByRole('button', { name: 'AI chat', exact: true });
  const openDock = page
    .getByRole('contentinfo')
    .getByRole('button', { name: 'Services', exact: true });
  for (const control of [explorer, navigator, tools, chat, openDock])
    await expect(control).toBeInViewport({ ratio: 1 });
  await chooseExplorerEntry(page, 'Query History');
  await expect(navigator).toContainText('Query History');
  await explorer.click();
  await expect(navigator).toHaveCount(0);
  await explorer.click();
  await expect(navigator).toContainText('Query History');
  await chooseExplorerEntry(page, 'Database Explorer');
  await expect(
    page.getByRole('tree', { name: 'Default database objects', exact: true }),
  ).toBeVisible();
  await tools.press('ArrowDown');
  const menu = page.getByRole('menu', { name: 'Choose right pane', exact: true });
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Files', exact: true })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(tools).toBeFocused();
  for (const tool of ['Files', 'Structure'] as const) {
    await chooseRightPane(page, tool);
    await expect(
      page.getByRole('complementary', { name: tool + ' tool window', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('tree', { name: 'Default database objects', exact: true }),
    ).toBeVisible();
  }
  await chat.click();
  await expect(page.getByRole('region', { name: 'AI chat', exact: true })).toBeVisible();
  await expect(explorer).toHaveAttribute('aria-pressed', 'false');
  await explorer.click();
  await expect(page.getByRole('region', { name: 'AI chat', exact: true })).toBeHidden();
  await openDock.click();
  const dock = page.getByRole('region', { name: 'Services', exact: true });
  await expect(dock).toBeVisible();
  await expect(openDock).toHaveCount(0);
  await dock.getByRole('button', { name: 'Hide Services', exact: true }).click();
  await expect(dock).toHaveCount(0);
  await expect(openDock).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.cm-content')).toHaveText('SELECT id FROM public.customers;');
  await page.getByRole('button', { name: 'Search database objects', exact: true }).click();
  const filter = page.getByRole('textbox', { name: 'Filter database objects', exact: true });
  await expect(filter).toBeFocused();
  await filter.fill('customers');
  await page.getByRole('button', { name: 'Search database objects', exact: true }).click();
  await expect(filter).toHaveValue('customers');
  await expect(filter).toBeFocused();
  await expect(page.getByRole('treeitem', { name: 'customers', exact: true })).toBeVisible();
  await filter.press('Escape');
  await expect(filter).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
});

test('all explorer tools remain reachable at the minimum sidebar width', async ({ page }) => {
  await nativeWorkspace(page);
  await page.setViewportSize({ width: 900, height: 650 });
  await expect(page.getByRole('button', { name: 'Explorer', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  const splitter = page.getByRole('separator', { name: 'Resize database explorer', exact: true });
  await splitter.focus();
  for (let index = 0; index < 8; index++) await page.keyboard.press('ArrowLeft');
  await expect(splitter).toHaveAttribute('aria-valuenow', '210');
  const layout = await page
    .getByRole('toolbar', { name: 'Database Explorer toolbar', exact: true })
    .evaluate((toolbar) => {
      const bounds = toolbar.getBoundingClientRect();
      return [...toolbar.querySelectorAll('button')].map((button) => {
        const rect = button.getBoundingClientRect();
        return {
          name: button.getAttribute('aria-label'),
          inside:
            rect.left >= bounds.left &&
            rect.right <= bounds.right &&
            rect.top >= bounds.top &&
            rect.bottom <= bounds.bottom,
        };
      });
    });
  for (const button of layout) expect(button.inside, button.name ?? '').toBe(true);
  await page.getByRole('button', { name: 'Database view options', exact: true }).click();
  await expect(
    page.getByRole('menu', { name: 'Database view options', exact: true }),
  ).toBeInViewport();
});
