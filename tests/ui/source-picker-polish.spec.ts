import type { Page } from '@playwright/test';
import type { ConnectionConfig, ImportedSource } from '../../src/shared/types';
import { expect, test } from './fixture';

function profile(id: string, config: Partial<ConnectionConfig> = {}): ImportedSource {
  return {
    id,
    config: {
      name: `Source ${id}`,
      host: 'localhost',
      port: 5432,
      database: 'postgres',
      user: 'postgres',
      password: '',
      tls: 'prefer',
      ...config,
    },
    sourceId: null,
    sourcePath: null,
    warnings: [],
    requiresPassword: false,
  };
}

async function seed(page: Page, profiles: ImportedSource[]) {
  await page.evaluate((profiles) => {
    const sql = 'SELECT 1;';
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
            tabs: [
              {
                id: 'picker-query',
                name: 'Query 1',
                sql,
                savedSql: sql,
                path: null,
                dataSourceId: null,
                schemaName: null,
              },
            ],
            activeTabId: 'picker-query',
            history: [],
          },
        ],
      }),
    );
  }, profiles);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toBeEnabled();
}

async function calls(page: Page) {
  return page.evaluate(() => {
    const fixture = (
      window as unknown as { __fieldworkTest: { connected: unknown[]; executed: string[] } }
    ).__fieldworkTest;
    return { connections: fixture.connected.length, queries: fixture.executed };
  });
}

test('source search distinguishes identical labels by endpoint, database and user without connecting', async ({
  page,
}) => {
  await seed(page, [
    profile('production', {
      name: 'Shared warehouse',
      host: 'warehouse.production.example',
      user: 'report_reader',
      database: 'analytics',
    }),
    profile('staging', {
      name: 'Shared warehouse',
      host: 'warehouse.staging.example',
      port: 6432,
      user: 'staging_writer',
      database: 'analytics',
    }),
    profile('assets', { name: 'Media', database: 'asset_store' }),
  ]);
  const trigger = page.getByRole('button', { name: 'Choose data source', exact: true });
  await trigger.click();
  const menu = page.getByRole('menu', { name: 'Data source selector', exact: true });
  const search = menu.getByRole('textbox', { name: 'Search data sources', exact: true });
  await search.fill('Shared warehouse');
  await expect(menu.getByRole('menuitemcheckbox')).toHaveCount(2);
  await expect(menu.getByRole('menuitemcheckbox').first()).toContainText(
    'warehouse.production.example:5432',
  );
  await expect(menu.getByRole('menuitemcheckbox').last()).toContainText(
    'warehouse.staging.example:6432',
  );
  for (const term of ['warehouse.staging', '6432', ' staging_writer ']) {
    await search.fill(term);
    await expect(menu.getByRole('menuitemcheckbox')).toHaveCount(1);
    await expect(menu.getByRole('menuitemcheckbox')).toHaveAttribute(
      'title',
      'staging_writer@warehouse.staging.example:6432/analytics',
    );
  }
  await search.fill('asset_store');
  await expect(menu.getByRole('menuitemcheckbox')).toHaveCount(1);
  await expect(menu.getByRole('menuitemcheckbox')).toContainText('Media');
  await search.fill('report_reader');
  await search.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toContainText('Shared warehouse');
  await expect(trigger).toBeFocused();
  expect(await calls(page)).toEqual({ connections: 0, queries: [] });
  await trigger.click();
  await expect(menu.getByRole('menuitemcheckbox').first()).toHaveAttribute('aria-checked', 'true');
  await search.press('Escape');
  await expect(trigger).toBeFocused();
});

test('source search keeps the active keyboard result visible and exposes its association', async ({
  page,
}) => {
  await seed(
    page,
    Array.from({ length: 40 }, (_, index) => profile(String(index + 1).padStart(2, '0'))),
  );
  const trigger = page.getByRole('button', { name: 'Choose data source', exact: true });
  await trigger.click();
  const menu = page.getByRole('menu', { name: 'Data source selector', exact: true });
  const search = menu.getByRole('textbox', { name: 'Search data sources', exact: true });
  await expect(search).toBeFocused();
  await expect(search).toHaveAttribute('aria-controls', (await menu.getAttribute('id')) as string);
  await search.press('ArrowDown');
  await expect(menu.getByRole('menuitemcheckbox').nth(1)).toHaveClass(/keyboard-selected/);
  for (let index = 0; index < 28; index++) await search.press('ArrowDown');
  const active = menu.getByRole('menuitemcheckbox').nth(29);
  await expect(active).toHaveClass(/keyboard-selected/);
  await expect(search).toHaveAttribute(
    'aria-activedescendant',
    (await active.getAttribute('id')) as string,
  );
  await expect(search).toBeFocused();
  const listBounds = await menu.locator('.source-choices').boundingBox();
  const activeBounds = await active.boundingBox();
  expect(activeBounds!.y).toBeGreaterThanOrEqual(listBounds!.y - 1);
  expect(activeBounds!.y + activeBounds!.height).toBeLessThanOrEqual(
    listBounds!.y + listBounds!.height + 1,
  );
  await search.press('Enter');
  await expect(trigger).toContainText('Source 30');
  expect(await calls(page)).toEqual({ connections: 0, queries: [] });
  await trigger.click();
  await search.fill('nothing_matches');
  await expect(menu.getByRole('status')).toHaveText('No matching data sources.');
  await expect(search).not.toHaveAttribute('aria-activedescendant');
  await search.clear();
  await expect(search).toHaveAttribute(
    'aria-activedescendant',
    (await menu.getByRole('menuitemcheckbox').first().getAttribute('id')) as string,
  );
  await search.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('scrolling the keyboard choice past a stationary pointer does not replace that choice', async ({
  page,
}) => {
  await seed(
    page,
    Array.from({ length: 24 }, (_, index) => profile(String(index + 1).padStart(2, '0'))),
  );
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Data source selector', exact: true });
  const search = menu.getByRole('textbox', { name: 'Search data sources', exact: true });
  const options = menu.getByRole('menuitemcheckbox');
  const hovered = await options.nth(2).boundingBox();
  const point = {
    clientX: Math.floor(hovered!.x + hovered!.width / 2),
    clientY: Math.floor(hovered!.y + hovered!.height / 2),
  };
  await page.mouse.move(point.clientX, point.clientY);
  await expect(options.nth(2)).toHaveClass(/keyboard-selected/);
  await search.focus();
  for (let index = 0; index < 26; index++) {
    await search.press('ArrowDown');
    if (index === 0)
      await page.evaluate((point) => {
        const target = document.elementFromPoint(point.clientX, point.clientY)!;
        target.dispatchEvent(new MouseEvent('mousemove', { ...point, bubbles: true }));
      }, point);
    await expect(options.nth((index + 3) % 24)).toHaveClass(/keyboard-selected/);
  }
  await search.press('Enter');
  const trigger = page.getByRole('button', { name: 'Choose data source', exact: true });
  await expect(trigger).toContainText('Source 05');
  await trigger.click();
  await options.nth(1).hover();
  await expect(options.nth(1)).toHaveClass(/keyboard-selected/);
  await options.nth(1).click();
  await expect(trigger).toContainText('Source 02');
  expect(await calls(page)).toEqual({ connections: 0, queries: [] });
});

test('endpoint details and SSH status remain readable within the minimum viewport in both themes', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 900, height: 500 });
  const longName = 'Warehouse for customer analytics and operational reporting';
  const longHost = 'warehouse-europe-west-primary.internal.analytics.example.test';
  await seed(page, [
    profile('warehouse', {
      name: longName,
      host: longHost,
      database: 'customer_analytics_archive',
      user: 'readonly',
      password: 'secret-not-for-picker',
      ssh: {
        enabled: true,
        host: 'bastion.example.test',
        port: 22,
        user: 'tunnel',
        auth: 'key',
        privateKey: '/private/keys/secret-private-key',
        password: 'ssh-secret-not-for-picker',
        passphrase: 'passphrase-not-for-picker',
        knownHostsPath: null,
        hostKeyFingerprint: null,
      },
    }),
    profile('local', { name: 'Local development', host: '::1' }),
  ]);
  const trigger = page.getByRole('button', { name: 'Choose data source', exact: true });
  for (const theme of ['dark', 'light']) {
    if (theme === 'light')
      await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
    await trigger.click();
    const menu = page.getByRole('menu', { name: 'Data source selector', exact: true });
    const warehouse = menu.getByRole('menuitemcheckbox').first();
    await expect(warehouse.locator('.source-choice-ssh')).toHaveText('SSH');
    await expect(warehouse).toHaveAttribute(
      'title',
      `readonly@${longHost}:5432/customer_analytics_archive\nSSH via bastion.example.test:22`,
    );
    await expect(menu.getByRole('menuitemcheckbox').last()).toContainText('[::1]:5432');
    await expect(
      menu.getByRole('menuitemcheckbox').last().locator('.source-choice-ssh'),
    ).toHaveCount(0);
    for (const secret of [
      'secret-not-for-picker',
      'ssh-secret-not-for-picker',
      'passphrase-not-for-picker',
      '/private/keys/secret-private-key',
    ])
      expect(await menu.innerHTML()).not.toContain(secret);
    const bounds = await menu.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(8);
    expect(bounds!.y).toBeGreaterThanOrEqual(8);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(892);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(492);
    expect(await menu.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    for (const className of ['.source-choice-name', '.source-choice-endpoint']) {
      expect(
        await warehouse
          .locator(className)
          .evaluate((element) => element.scrollWidth > element.clientWidth),
      ).toBe(true);
      await expect(warehouse.locator(className)).toHaveCSS('text-overflow', 'ellipsis');
    }
    await expect(
      menu.getByRole('menuitem', { name: 'Data Sources…', exact: true }),
    ).toBeInViewport();
    await page.screenshot({
      path: testInfo.outputPath(`source-picker-${theme}.png`),
      animations: 'disabled',
    });
    await menu.getByRole('textbox', { name: 'Search data sources', exact: true }).press('Escape');
    await expect(trigger).toBeFocused();
  }
  expect(await calls(page)).toEqual({ connections: 0, queries: [] });
});

test('opening another top menu dismisses an open source selector menu', async ({ page }) => {
  await seed(page, [profile('local', { name: 'Local development', host: '127.0.0.1' })]);
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  const sourceMenu = page.getByRole('menu', { name: 'Data source selector', exact: true });
  await expect(sourceMenu).toBeVisible();
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(sourceMenu).toHaveCount(0);
  await expect(page.getByRole('menu', { name: 'Projects', exact: true })).toBeVisible();
});
