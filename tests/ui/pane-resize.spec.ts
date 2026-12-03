import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixture';
import { openEditableGrid } from './gridSupport';

async function dragDivider(page: Page, divider: Locator, target: { x: number; y: number }) {
  const box = await divider.boundingBox();
  if (!box) throw new Error('Expected a visible pane divider');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 5 });
  await page.mouse.up();
}

test('dragging the right-hand divider persists the AI width and stops resizing on release', async ({
  page,
}) => {
  const divider = page.getByRole('separator', { name: 'Resize AI chat' });
  const bounds = await divider.evaluate((el) => el.parentElement!.getBoundingClientRect().toJSON());
  await dragDivider(page, divider, { x: bounds.right - 410, y: bounds.top + 55 });
  await expect(divider).toHaveAttribute('aria-valuenow', '410');
  await page.mouse.move(bounds.right - 300, bounds.top + 55);
  await expect(divider).toHaveAttribute('aria-valuenow', '410');
  await divider.press('ArrowLeft');
  await expect(divider).toHaveAttribute('aria-valuenow', '430');
  await page.reload();
  await expect(divider).toHaveAttribute('aria-valuenow', '430');
});

test('dragging the horizontal query results divider respects its upper and lower limits', async ({
  page,
}) => {
  await openEditableGrid(page);
  const divider = page.getByRole('separator', { name: 'Resize query results' });
  await expect(divider).toHaveAttribute('aria-orientation', 'horizontal');
  const bounds = await divider.evaluate((el) => el.parentElement!.getBoundingClientRect().toJSON());
  const x = bounds.left + bounds.width / 2;
  await dragDivider(page, divider, { x, y: bounds.bottom - 3 });
  await expect(divider).toHaveAttribute('aria-valuenow', '75');
  await dragDivider(page, divider, { x, y: bounds.top + 3 });
  await expect(divider).toHaveAttribute('aria-valuenow', '22');
  await divider.press('ArrowDown');
  await expect(divider).toHaveAttribute('aria-valuenow', '27');
});
