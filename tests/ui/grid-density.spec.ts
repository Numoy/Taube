import { expect, test } from './fixture';
import { gridCell, openEditableGrid } from './gridSupport';

test('resizing the grid keeps the row-number gutter fixed before viewport measurements update', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  const width = await page.locator('.editable-grid').evaluate((element) => {
    const grid = element as HTMLElement;
    const previous = grid.style.width;
    grid.style.width = `${grid.clientWidth + 200}px`;
    const width = grid.querySelector('tbody .row-number')!.getBoundingClientRect().width;
    grid.style.width = previous;
    return width;
  });
  expect(width).toBe(40);
});

test('result grid keeps its row density and a single compact editing strip in both themes', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await page.setViewportSize({ width: 1512, height: 890 });
  for (const theme of ['dark', 'light']) {
    if (theme === 'light')
      await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
    const metrics = await page.locator('.editable-results').evaluate((element) => {
      const rect = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
      return {
        row: rect('tbody tr').height,
        rowNumberWidth: rect('tbody .row-number').width,
        rowPitch: rect('tbody tr:nth-child(2)').top - rect('tbody tr').top,
        header: rect('thead tr').height,
        toolbar: rect('.grid-edit-toolbar').height,
        pagination: rect('.pagination').height,
        toolbarBottom: rect('.grid-edit-toolbar').bottom,
        headerTop: rect('thead tr').top,
        filterTop: rect('.result-search').top,
        toolbarTop: rect('.grid-edit-toolbar').top,
        cornerLayer: Number(getComputedStyle(element.querySelector('thead .row-number')!).zIndex),
        rowNumberLayer: Number(
          getComputedStyle(element.querySelector('tbody .row-number')!).zIndex,
        ),
      };
    });
    expect(metrics.row).toBe(27);
    expect(metrics.rowNumberWidth).toBe(40);
    expect(metrics.rowPitch).toBe(27);
    expect(metrics.header).toBe(27);
    expect(metrics.toolbar).toBe(34);
    expect(metrics.pagination).toBe(27);
    expect(metrics.cornerLayer).toBeGreaterThan(metrics.rowNumberLayer);
    expect(metrics.headerTop).toBe(metrics.toolbarBottom);
    expect(metrics.filterTop).toBeGreaterThanOrEqual(metrics.toolbarTop);
    expect(metrics.filterTop).toBeLessThan(metrics.toolbarBottom);
    await expect(page.locator('.grid-cell-actions')).toHaveCount(0);
    await gridCell(page, 0, 1).click();
    await expect(page.getByRole('button', { name: 'Set NULL', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    await expect(page.locator('.grid-cell-actions')).toHaveCount(0);
  }
  await page.setViewportSize({ width: 900, height: 680 });
  const pagination = page.getByRole('toolbar', { name: 'Result pagination', exact: true });
  await expect(
    pagination.getByText('1,203 rows · Server sorting/paging', { exact: true }),
  ).toBeInViewport();
  await expect(
    page.getByRole('button', { name: 'Commit transaction', exact: true }),
  ).toBeInViewport();
  await expect(
    page.getByRole('textbox', { name: 'Filter result rows', exact: true }),
  ).toBeInViewport();
});
