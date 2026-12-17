import type { QueryResult, SchemaInfo } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';
import { gridCell, gridSnapshot, installGridFixture, menuAction } from './gridSupport';

test('inspect and compare displayed pgvector rows without sending another query', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await installGridFixture(page, true, 6);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const result = await original(command, args);
      if (command !== 'execute_query') return result;
      const statement = (result as QueryResult).statements[0];
      statement.edit = null;
      statement.columns = [
        { name: 'title', dataTypeId: 25, dataType: 'text' },
        { name: 'embedding', dataTypeId: 16431, dataType: 'extensions.vector' },
        { name: 'secondary', dataTypeId: 16432, dataType: 'sparsevec(2)' },
        { name: 'missing', dataTypeId: 16433, dataType: 'halfvec(2)' },
      ];
      statement.rows = [
        ['Bird', '[1,0]', '{1:1}/2', null],
        ['Leaf', '[0,1]', '{1:1}/2', null],
        ['Wing', '[2,0]', '{2:1}/2', null],
        ['Origin', '[0,0]', '{}/2', null],
        ['Other', '[1]', '{1:2}/2', null],
        ['Empty', null, '{2:3}/2', null],
      ];
      return result;
    };
  });

  await connect(page);
  await editorText(page, 'SELECT * FROM public.documents;');
  await page.keyboard.press('Meta+Enter');
  await expect(gridCell(page, 0, 1)).toContainText('2D · norm 1');
  await gridCell(page, 0, 1).click();
  const views = page.getByRole('group', { name: 'Result view' });
  await views.getByRole('button', { name: 'Neighbors' }).click();
  const view = page.getByRole('region', { name: 'Vector neighbors' });
  await expect(view.getByRole('status')).toContainText('2 of 2 neighbors');
  await expect(view.getByRole('status')).toContainText('1 zero norm');
  await expect(view.getByRole('status')).toContainText('1 different dimensions');
  await expect(view.getByRole('status')).toContainText('1 null or unreadable');
  await expect(view.getByRole('listitem').first()).toContainText('Wing');
  await view.getByLabel('Show').selectOption('25');
  await view.getByLabel('Rank by').selectOption('l2');
  await expect(view.getByRole('listitem')).toHaveCount(3);
  await view.getByRole('button', { name: /Use Row 4/ }).click();
  await view.getByLabel('Rank by').selectOption('cosine');
  await expect(view.getByText(/Cosine similarity is undefined/)).toBeVisible();
  await view.getByLabel('Rank by').selectOption('inner');
  await view.getByRole('button', { name: /Use Row 3/ }).click();
  const copied = () =>
    page.evaluate(
      () => (window as unknown as { __taubeTest: { copied: string[] } }).__taubeTest.copied,
    );
  await view.getByRole('button', { name: 'Copy reference vector' }).click();
  await expect.poll(copied).toEqual(['[2,0]']);
  await view.getByRole('button', { name: 'Inspect reference row' }).click();
  const inspector = page.getByRole('complementary', { name: 'Record inspector' });
  const embedding = inspector.getByRole('textbox', { name: 'embedding value' });
  await expect(embedding).toHaveValue('[2,0]');
  await embedding.focus();
  await embedding.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(1, 2));
  await menuAction(page, 'edit.copy');
  await expect.poll(copied).toEqual(['[2,0]', '2']);
  await menuAction(page, 'edit.paste');
  await menuAction(page, 'edit.undo');
  await menuAction(page, 'edit.redo');
  await menuAction(page, 'edit.selectAll');
  await menuAction(page, 'edit.copy');
  await expect.poll(copied).toEqual(['[2,0]', '2', '[2,0]']);
  await expect(embedding).toHaveValue('[2,0]');
  await expect(inspector.getByText('L2 norm 2')).toBeVisible();
  await view.getByLabel('Vector column').selectOption('2');
  await expect(view.getByRole('listitem').first()).toContainText('Empty');
  await view.getByLabel('Vector column').selectOption('3');
  await expect(view.getByText('No readable embeddings on this page.')).toBeVisible();
  await views.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(gridCell(page, 2, 1)).toHaveAttribute('aria-selected', 'true');
  expect((await gridSnapshot(page)).executions).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('native pgvector discovery and SQL helpers use the installed extension schema', async ({
  page,
}) => {
  await installGridFixture(page);
  await connect(page);
  await page.evaluate(() => {
    const mock = (window as unknown as { __taubeMock: { metadata: SchemaInfo } }).__taubeMock;
    mock.metadata = {
      ...mock.metadata,
      extensions: [{ name: 'vector', schema: 'extensions', version: '0.8.0' }],
      tables: [
        ...mock.metadata.tables,
        {
          schema: 'public',
          name: 'documents',
          kind: 'table',
          columns: [
            {
              name: 'embedding',
              dataType: 'extensions.vector(1024)',
              primaryKey: false,
              nullable: true,
            },
          ],
        },
      ],
    };
  });
  await page.getByRole('treeitem', { name: 'postgres', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Refresh', exact: true }).click();
  await expect(page.getByText('3 tables / 7 columns available for completion')).toBeVisible();
  for (const name of ['postgres', 'extensions']) {
    await page.getByRole('treeitem', { name, exact: name === 'postgres' }).click();
    await page.keyboard.press('ArrowRight');
  }
  await expect(page.getByRole('treeitem', { name: /vector/ })).toContainText('Native');
  for (const name of ['public', 'tables', 'documents']) {
    await page.getByRole('treeitem', { name }).click();
    await page.keyboard.press('ArrowRight');
  }
  await page.getByRole('treeitem', { name: /embedding/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'pgvector', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Nearest by cosine distance' }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toContainText(
    'OPERATOR("extensions".<=>) :query_vector',
  );
});
