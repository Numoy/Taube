import type { Page } from '@playwright/test';
import { chooseRightPane, editorText, expect, test } from './fixture';

async function expectAssistantTarget(
  page: Page,
  expected: string,
  restore: 'none' | 'files' | 'explorer' = 'none',
) {
  if (restore !== 'none') await chooseRightPane(page, 'AI chat');
  const inspect = page.getByRole('button', { name: 'Review what will be sent' });
  await inspect.click();
  await expect(page.locator('.assistant-chat-context-header code')).toHaveText(expected);
  await inspect.click();
  if (restore === 'files') await chooseRightPane(page, 'Files');
  if (restore === 'explorer')
    await page.getByRole('button', { name: 'Explorer', exact: true }).click();
}

test('pane controls stay reachable without consuming a navigation column', async ({ page }) => {
  for (const [width, height] of [
    [900, 650],
    [1380, 850],
  ]) {
    await page.setViewportSize({ width, height });
    for (const theme of ['light', 'dark']) {
      await page.getByRole('button', { name: `Switch to ${theme} theme`, exact: true }).click();
      const header = page.getByRole('banner');
      const controls = await Promise.all(
        ['Projects', 'Explorer', 'Find Action', 'AI chat', 'Choose right pane'].map(
          async (name) => {
            const control = header.getByRole('button', { name, exact: true });
            await expect(control).toBeInViewport({ ratio: 1 });
            const bounds = (await control.boundingBox())!;
            expect(bounds.height, name).toBeGreaterThanOrEqual(24);
            return bounds;
          },
        ),
      );
      for (let index = 1; index < controls.length; index++) {
        expect(controls[index].x).toBeGreaterThanOrEqual(
          controls[index - 1].x + controls[index - 1].width - 1,
        );
      }
      await expect(
        page.getByRole('contentinfo').getByRole('button', { name: 'Services', exact: true }),
      ).toBeInViewport({ ratio: 1 });
      const workspace = (await page.locator('.workspace-panels').boundingBox())!;
      expect(workspace.x).toBe(0);
      expect(workspace.width).toBe(width);
      if (width === 900) {
        await expect(page.getByRole('region', { name: 'AI chat', exact: true })).toBeVisible();
        expect((await page.getByRole('main').boundingBox())!.width).toBeGreaterThanOrEqual(510);
      } else {
        const title = page
          .getByRole('button', { name: 'Choose explorer view', exact: true })
          .getByText('Database Explorer', { exact: true });
        await expect
          .poll(() => title.evaluate((element) => element.scrollWidth <= element.clientWidth))
          .toBe(true);
      }
      await page.screenshot({
        path: `verification/pane-navigation/workspace-${width}-${theme}.png`,
      });
    }
  }
});

test('the initial workspace keeps AI and SQL usable and can reveal database objects', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await expect(page.getByRole('region', { name: 'AI chat', exact: true })).toBeVisible();
  expect((await page.locator('.editor-panel').boundingBox())!.width).toBeGreaterThan(320);
  await expect(page.getByRole('button', { name: 'Explorer', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Connect your database', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.services-dock')).toHaveCount(0);
  expect((await page.locator('.editor-panel').boundingBox())!.height).toBeGreaterThan(400);
  await page.getByRole('button', { name: 'Services', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Ready for your first query', exact: true }),
  ).toBeVisible();
  const layout = await page.evaluate(() => {
    const editor = document.querySelector('.editor-panel')!.getBoundingClientRect();
    const explorer = document.querySelector('.explorer-tree')!.getBoundingClientRect();
    const help = document.querySelector('.editor-help')!.getBoundingClientRect();
    const dock = document.querySelector('.services-dock')!.getBoundingClientRect();
    const status = document.querySelector('.statusbar')!.getBoundingClientRect();
    return {
      editorHeight: editor.height,
      explorerHeight: explorer.height,
      editorBottom: editor.bottom,
      helpTop: help.top,
      dockHeight: dock.height,
      dockBottom: dock.bottom,
      statusTop: status.top,
    };
  });
  expect(layout.editorHeight).toBeGreaterThan(200);
  expect(layout.explorerHeight).toBeGreaterThan(200);
  expect(layout.helpTop).toBeGreaterThanOrEqual(layout.editorBottom);
  expect(layout.dockHeight).toBeGreaterThanOrEqual(210);
  expect(layout.dockBottom).toBeLessThanOrEqual(layout.statusTop);
  await page.getByRole('button', { name: 'Add data source', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toBeVisible();
});

test('long source names and a right tool window keep editor actions reachable at minimum size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await expect(page.getByRole('button', { name: 'Explorer', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  const name = 'Production reporting database with a deliberately long connection name';
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  await page.getByLabel('Connection name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  await expect(page.locator('.schema-target-label strong')).toHaveText('Default');
  await expectAssistantTarget(page, 'Connection default', 'explorer');
  for (const filesOpen of [false, true]) {
    if (filesOpen) {
      await chooseRightPane(page, 'Files');
      await page.getByRole('separator', { name: 'Resize database explorer', exact: true }).focus();
      for (let step = 0; step < 12; step++) await page.keyboard.press('ArrowRight');
      const clampedWidth = (await page.locator('.sidebar').boundingBox())!.width;
      await page.keyboard.press('ArrowLeft');
      expect((await page.locator('.sidebar').boundingBox())!.width).toBe(clampedWidth - 20);
      await page.keyboard.press('ArrowRight');
    }
    for (const theme of ['light', 'dark']) {
      await page.getByRole('button', { name: `Switch to ${theme} theme`, exact: true }).click();
      const layout = await page.locator('.editor-toolbar').evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const run = element.querySelector('.run-actions')!.getBoundingClientRect();
        const context = element.querySelector('.editor-context')!.getBoundingClientRect();
        return {
          groupsOverlap:
            run.top < context.bottom && context.top < run.bottom && run.right > context.left,
          left: bounds.left,
          right: bounds.right,
          top: bounds.top,
          bottom: bounds.bottom,
          controls: [...element.querySelectorAll('button')]
            .filter((button) => getComputedStyle(button).display !== 'none')
            .map((button) => {
              const box = button.getBoundingClientRect();
              return {
                name: button.getAttribute('aria-label'),
                left: box.left,
                right: box.right,
                top: box.top,
                bottom: box.bottom,
              };
            }),
        };
      });
      expect(layout.groupsOverlap).toBe(false);
      for (const control of layout.controls) {
        expect(control.left, control.name ?? '').toBeGreaterThanOrEqual(layout.left);
        expect(control.right, control.name ?? '').toBeLessThanOrEqual(layout.right);
        expect(control.top, control.name ?? '').toBeGreaterThanOrEqual(layout.top);
        expect(control.bottom, control.name ?? '').toBeLessThanOrEqual(layout.bottom);
      }
      await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
      await expect(
        page.getByRole('menuitemcheckbox', {
          name: `${name} postgres · localhost:5432`,
          exact: true,
        }),
      ).toBeInViewport();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Choose schema', exact: true }).click();
      await expect(
        page.getByRole('menu', { name: 'Schema selector', exact: true }),
      ).toBeInViewport();
      await page.keyboard.press('Escape');
    }
  }
  await editorText(page, 'SELECT 1;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.locator('.result-grid')).toBeVisible();
});

test('long source and schema menus stay above the workspace and allow their final items to be chosen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 650 });
  const configuredPath = '"tenant, primary", "$user", public';
  await page.evaluate((configuredPath) => {
    const profiles = Array.from({ length: 20 }, (_, index) => ({
      id: `source-${index + 1}`,
      config: {
        name: `Synthetic source ${index + 1}`,
        host: 'localhost',
        port: 5432,
        database: 'postgres',
        user: 'postgres',
        password: '',
        tls: 'prefer',
        searchPath: index === 19 ? configuredPath : null,
      },
      sourceId: null,
      sourcePath: null,
      warnings: [],
      requiresPassword: false,
    }));
    const sql = 'SELECT 1;';
    const tab = {
      id: 'menu-query',
      name: 'Query 1',
      sql,
      savedSql: sql,
      path: null,
      dataSourceId: null,
      schemaName: null,
    };
    const other = { ...tab, id: 'default-path', name: 'Query 2', dataSourceId: 'source-20' };
    localStorage.setItem(
      'test-workspace',
      JSON.stringify({
        version: 1,
        activeProjectId: 'default',
        projects: [
          {
            id: 'default',
            name: 'Default',
            profiles,
            tabs: [tab, other],
            activeTabId: tab.id,
            history: [],
          },
        ],
      }),
    );
  }, configuredPath);
  await page.reload();
  await chooseRightPane(page, 'Files');
  const dataSource = page.getByRole('button', { name: 'Choose data source', exact: true });
  await dataSource.click();
  const sources = page.getByRole('menu', { name: 'Data source selector', exact: true });
  await expect(
    sources.getByRole('menuitem', { name: 'Data Sources…', exact: true }),
  ).toBeInViewport();
  await sources.getByRole('menuitemcheckbox', { name: /^Synthetic source 20 / }).click();
  await expect(dataSource).toContainText('Synthetic source 20');
  await expect(dataSource).toBeFocused();
  const schemaLabel = page.locator('.schema-target-label strong');
  await expect(schemaLabel).toHaveText(configuredPath);
  await expectAssistantTarget(page, configuredPath, 'files');
  await page.evaluate(() => {
    const internal = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = internal.invoke;
    internal.invoke = async (command, args) => {
      if (command === 'get_schema') {
        const metadata = (await invoke(command, args)) as Record<string, unknown>;
        return {
          ...metadata,
          schemas: Array.from({ length: 40 }, (_, index) => `synthetic_schema_${index + 1}`),
        };
      }
      if (command === 'set_search_path') return [String(args?.searchPath).replaceAll('"', '')];
      return invoke(command, args);
    };
  });
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  const schema = page.getByRole('button', { name: 'Choose schema', exact: true });
  await schema.click();
  const schemas = page.getByRole('menu', { name: 'Schema selector', exact: true });
  const bounds = await schemas.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(8);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(892);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(642);
  await schemas.getByRole('menuitemcheckbox', { name: 'synthetic_schema_40', exact: true }).click();
  await expect(schemaLabel).toHaveText('synthetic_schema_40');
  await expect(schema).toBeFocused();
  await expectAssistantTarget(page, 'synthetic_schema_40', 'files');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.locator('.result-grid')).toBeVisible();
  const tabs = page.getByRole('tablist', { name: 'SQL files', exact: true });
  await tabs.getByRole('tab', { name: 'Query 2.sql', exact: true }).click();
  await expect(schemaLabel).toHaveText(configuredPath);
  await expectAssistantTarget(page, configuredPath, 'files');
  await tabs.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(schemaLabel).toHaveText('synthetic_schema_40');
  await schema.click();
  await schemas.getByRole('menuitemcheckbox', { name: 'Connection default', exact: true }).click();
  await expect(schemaLabel).toHaveText(configuredPath);
  await expectAssistantTarget(page, configuredPath, 'files');
  await schema.click();
  await page.keyboard.press('Escape');
  await expect(schema).toBeFocused();
  await dataSource.click();
  await page.getByRole('textbox', { name: 'Search data sources', exact: true }).fill('source 20');
  await expect(sources.getByRole('menuitemcheckbox')).toHaveCount(1);
  await page.locator('.statusbar').click();
  await expect(sources).toHaveCount(0);
  for (const picker of [schema, dataSource]) {
    await picker.click();
    await expect(page.getByRole('menu')).toHaveCount(1);
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
      ).__fieldworkTest.emitMenuAction('navigate.gotoLine'),
    );
    const dialog = page.getByRole('dialog', { name: 'Go to Line:Column', exact: true });
    await expect(dialog.getByRole('textbox', { name: 'Line:Column' })).toBeFocused();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button', { name: 'Go', exact: true })).toBeFocused();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(picker).toBeEnabled();
  }
});
