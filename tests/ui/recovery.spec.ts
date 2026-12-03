import { expect, test } from './coverage';

for (const message of ['Owned startup failure', ''])
  test(`a rendering failure shows a recoverable workspace error (${message || 'empty message'})`, async ({
    page,
  }) => {
    await page.addInitScript((message) => {
      Object.defineProperty(crypto, 'randomUUID', {
        value: () => {
          throw new Error(message);
        },
      });
    }, message);
    await page.goto('/');
    await expect(page.getByRole('alert')).toContainText('BirdSQL could not open this workspace');
    await expect(page.getByRole('alert')).toContainText(
      message || 'The workspace could not be rendered.',
    );
    await expect(page.getByRole('button', { name: 'Reload workspace', exact: true })).toBeVisible();
  });
