import { connect, editorText, expect, test } from './fixture';
import { gridCell, menuAction, openEditableGrid } from './gridSupport';

for (const density of ['compact', 'comfortable'] as const)
  test(`large wide results keep scrolling work bounded in both directions (${density})`, async ({
    page,
  }) => {
    await page.keyboard.press('Meta+,');
    const preferences = page.getByRole('dialog', { name: 'Preferences', exact: true });
    await preferences.getByLabel('Interface density', { exact: true }).selectOption(density);
    await preferences.getByRole('button', { name: 'Done', exact: true }).click();
    await connect(page);
    await page.evaluate(() => {
      const host = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      };
      const invoke = host.__TAURI_INTERNALS__.invoke;
      host.__TAURI_INTERNALS__.invoke = async (command, args) =>
        command === 'execute_query'
          ? {
              statements: [
                {
                  command: 'SELECT',
                  columns: Array.from({ length: 40 }, (_, column) => ({
                    name: `field_${column}`,
                    dataTypeId: 25,
                  })),
                  rows: Array.from({ length: 1000 }, (_, row) =>
                    Array.from(
                      { length: 40 },
                      (_, column) => `${row}:${column} ${'synthetic value '.repeat(8)}`,
                    ),
                  ),
                  rowCount: 1000,
                  truncated: false,
                },
              ],
              durationMs: 1,
              notices: [],
            }
          : invoke(command, args);
    });
    await editorText(page, 'SELECT synthetic_scroll_fixture;');
    await menuAction(page, 'run.all');
    await page
      .getByRole('combobox', { name: 'Loaded result page size', exact: true })
      .selectOption('all');
    const viewport = page.locator('.result-grid.editable-grid');
    await expect
      .poll(() =>
        gridCell(page, 0, 0).evaluate((element) => element.getBoundingClientRect().height),
      )
      .toBe(density === 'comfortable' ? 32 : 27);
    const profile = await viewport.evaluate(async (element) => {
      const runs = [];
      for (const axis of ['vertical', 'horizontal']) {
        const gaps: number[] = [];
        let previous = performance.now();
        for (let frame = 0; frame < 20; frame++) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          const now = performance.now();
          gaps.push(now - previous);
          previous = now;
          const progress = frame < 10 ? frame / 9 : (19 - frame) / 9;
          if (axis === 'vertical')
            element.scrollTop = progress * (element.scrollHeight - element.clientHeight);
          else element.scrollLeft = progress * (element.scrollWidth - element.clientWidth);
        }
        runs.push({
          axis,
          maxMs: Math.max(...gaps),
          averageMs: gaps.reduce((sum, value) => sum + value, 0) / gaps.length,
        });
      }
      return { runs, cells: element.querySelectorAll('tbody td[data-column-index]').length };
    });
    console.log(JSON.stringify(profile));
    expect(profile.cells).toBeLessThan(3000);
    await viewport.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      element.scrollLeft = element.scrollWidth;
    });
    await expect(gridCell(page, 999, 39)).toBeInViewport();
    await gridCell(page, 999, 39).click();
    await page.keyboard.press('Control+Home');
    await expect(gridCell(page, 0, 0)).toBeFocused();
    await page.keyboard.press('Control+End');
    await expect(gridCell(page, 999, 39)).toBeFocused();
    const position = await viewport.evaluate((element) => ({
      top: element.scrollTop,
      left: element.scrollLeft,
    }));
    await page.getByRole('button', { name: 'New query', exact: true }).click();
    await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
    await expect
      .poll(() =>
        viewport.evaluate((element) => ({ top: element.scrollTop, left: element.scrollLeft })),
      )
      .toEqual(position);
    await expect(gridCell(page, 999, 39)).toBeInViewport();
    const extent = await viewport.evaluate((element) => ({
      width: element.scrollWidth,
      height: element.scrollHeight,
    }));
    await viewport.evaluate((element) => {
      element.scrollTop = 0;
      element.scrollLeft = 0;
    });
    await expect(gridCell(page, 0, 0)).toBeInViewport();
    expect(
      await viewport.evaluate((element) => ({
        width: element.scrollWidth,
        height: element.scrollHeight,
      })),
    ).toEqual(extent);
  });

test('keyboard navigation, editing and copy reach unmounted result rows', async ({ page }) => {
  await openEditableGrid(page, false, 1203);
  await gridCell(page, 0, 1).click();
  await page.keyboard.press('Control+End');
  await expect(gridCell(page, 499, 2)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await page
    .getByRole('textbox', { name: 'Edit display_name', exact: true })
    .fill('Edited after scrolling');
  await page.keyboard.press('Enter');
  await expect(gridCell(page, 499, 1)).toHaveText('Edited after scrolling');
  await page.keyboard.press('Control+Home');
  await expect(gridCell(page, 0, 0)).toBeFocused();
  await page.keyboard.press('Control+Shift+End');
  await menuAction(page, 'edit.copy');
  const copied = await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(-1),
  );
  expect(copied?.split(/\r?\n/)).toHaveLength(500);
  expect(copied).toContain('Edited after scrolling');
});
