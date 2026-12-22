import type { GridColumn, QueryResult, SchemaInfo } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';
import { gridCell, installGridFixture } from './gridSupport';

test('JSONB tree viewer and bytea preview render in Record Inspector', async ({ page }) => {
  await installGridFixture(page);
  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = native.invoke;
    native.invoke = async (command, args) => {
      const result = await original(command, args);
      if (command !== 'execute_query') return result;
      const query = result as QueryResult;
      query.statements[0].columns = [
        { name: 'id', dataTypeId: 23, dataType: 'integer' },
        { name: 'meta', dataTypeId: 3802, dataType: 'jsonb' },
        { name: 'blob', dataTypeId: 17, dataType: 'bytea' },
      ];
      query.statements[0].rows = [
        [
          '1',
          '{"customer":{"tier":"gold","empty":null},"tags":["vip"]}',
          '\\x89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082',
        ],
      ];
      query.statements[0].edit!.columns = [
        {
          name: 'id',
          nullable: false,
          generated: false,
          hasDefault: false,
          primaryKey: true,
          dataType: 'integer',
        },
        {
          name: 'meta',
          nullable: true,
          generated: false,
          hasDefault: false,
          primaryKey: false,
          dataType: 'jsonb',
        },
        {
          name: 'blob',
          nullable: true,
          generated: false,
          hasDefault: false,
          primaryKey: false,
          dataType: 'bytea',
        },
      ] as GridColumn[];
      return query;
    };
  });
  await connect(page);
  await editorText(page, 'SELECT id, meta, blob FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await gridCell(page, 0, 1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Inspect Row', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Record inspector' });
  const jsonTree = inspector.getByLabel('JSON tree viewer', { exact: true });
  await expect(jsonTree).toBeVisible();
  await expect(jsonTree).toContainText('gold');
  await jsonTree.getByLabel('Filter JSON keys and values', { exact: true }).fill('vip');
  await expect(jsonTree).toContainText('vip');
  await jsonTree.getByLabel('Filter JSON keys and values', { exact: true }).fill('null');
  await expect(jsonTree).toContainText('empty');
  await jsonTree.getByLabel('Filter JSON keys and values', { exact: true }).fill('');
  await jsonTree.getByRole('button', { name: 'Collapse', exact: true }).click();
  await jsonTree.getByRole('button', { name: 'Expand', exact: true }).click();
  await jsonTree.getByRole('button', { name: 'Collapse customer', exact: true }).click();
  await jsonTree.getByRole('button', { name: 'Expand customer', exact: true }).click();
  await jsonTree.getByRole('button', { name: 'Copy JSON path for customer', exact: true }).click();
  await jsonTree.getByRole('button', { name: 'Copy JSON path for tier', exact: true }).click();
  await jsonTree.getByRole('button', { name: 'Copy value for tier', exact: true }).click();

  const bytea = inspector.getByLabel('Binary bytea preview', { exact: true });
  await expect(bytea).toBeVisible();
  await expect(bytea).toContainText('image/png');
  await bytea.getByRole('button', { name: 'Hex', exact: true }).click();
  await expect(bytea).toContainText('89 50 4e 47');
  await bytea.getByRole('button', { name: 'UTF-8', exact: true }).click();
  await expect(bytea).toContainText('PNG');
  await bytea.getByRole('button', { name: 'Image', exact: true }).click();
  await expect(bytea.locator('img')).toBeVisible();
  await bytea.getByRole('button', { name: 'Base64', exact: true }).click();
});

test('Schema Diagram and Create Table Designer open from File menu and generate DDL', async ({
  page,
}) => {
  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = native.invoke;
    native.invoke = async (command, args) => {
      if (command === 'get_schema' || command === 'introspect_source') {
        const schema: SchemaInfo = {
          schemas: ['public'],
          searchPath: ['public'],
          routines: [],
          tables: [
            {
              schema: 'public',
              name: 'users',
              kind: 'table',
              columns: [
                { name: 'id', dataType: 'bigint', nullable: false, primaryKey: true },
                { name: 'email', dataType: 'text', nullable: false, primaryKey: false },
                { name: 'name', dataType: 'text', nullable: true, primaryKey: false },
              ],
            },
            {
              schema: 'public',
              name: 'orders',
              kind: 'table',
              columns: [
                { name: 'id', dataType: 'bigint', nullable: false, primaryKey: true },
                { name: 'user_id', dataType: 'bigint', nullable: false, primaryKey: false },
                { name: 'total', dataType: 'numeric', nullable: false, primaryKey: false },
              ],
            },
          ],
          foreignKeys: [
            {
              schema: 'public',
              table: 'orders',
              columns: ['user_id'],
              referencedSchema: 'public',
              referencedTable: 'users',
              referencedColumns: ['id'],
            },
          ],
        };
        return schema;
      }
      if (command === 'schema_structure') {
        return {
          schema: 'public',
          database: 'app',
          serverVersion: '17.0',
          capturedAt: '2026-12-21T00:00:00Z',
          tables: [
            {
              schema: 'public',
              name: 'users',
              kind: 'r',
              columns: [
                {
                  name: 'id',
                  dataType: 'bigint',
                  nullable: false,
                  defaultExpression: null,
                  identity: 'a',
                  identityOptions: null,
                  generated: '',
                  collation: null,
                },
                {
                  name: 'email',
                  dataType: 'text',
                  nullable: false,
                  defaultExpression: null,
                  identity: '',
                  identityOptions: null,
                  generated: '',
                  collation: null,
                },
              ],
              constraints: [],
              indexes: [],
              warnings: [],
            },
            {
              schema: 'public',
              name: 'orders',
              kind: 'r',
              columns: [
                {
                  name: 'id',
                  dataType: 'bigint',
                  nullable: false,
                  defaultExpression: null,
                  identity: 'a',
                  identityOptions: null,
                  generated: '',
                  collation: null,
                },
                {
                  name: 'total',
                  dataType: 'numeric',
                  nullable: false,
                  defaultExpression: '0',
                  identity: '',
                  identityOptions: null,
                  generated: '',
                  collation: null,
                },
              ],
              constraints: [],
              indexes: [],
              warnings: [],
            },
          ],
          warnings: [],
        };
      }
      return original(command, args);
    };
  });
  await connect(page);
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Schema Diagram…', exact: true }).click();
  const diagram = page.getByRole('dialog', { name: 'Entity relationship diagram', exact: true });
  await expect(diagram).toBeVisible();
  await expect(diagram).toContainText('2 tables · 1 relationship');
  await diagram.getByLabel('Diagram schema', { exact: true }).selectOption('all');
  await diagram.getByLabel('Diagram schema', { exact: true }).selectOption('public');
  await diagram.getByLabel('Find table in diagram', { exact: true }).fill('email');
  await diagram.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await diagram.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await diagram.getByRole('button', { name: 'Copy SVG', exact: true }).click();
  const canvasBox = await diagram.locator('.er-canvas-shell').boundingBox();
  if (canvasBox) {
    await page.mouse.move(canvasBox.x + 8, canvasBox.y + 8);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + 28, canvasBox.y + 24);
    await page.mouse.up();
  }
  const firstNode = diagram.locator('.er-node').first();
  const nodeBox = await firstNode.boundingBox();
  if (nodeBox) {
    await page.mouse.move(nodeBox.x + 20, nodeBox.y + 15);
    await page.mouse.down();
    await page.mouse.move(nodeBox.x + 40, nodeBox.y + 30);
    await page.mouse.up();
  }
  await firstNode.click();
  await diagram.getByLabel('Neighborhood hops', { exact: true }).selectOption('1');
  await diagram.getByLabel('Neighborhood hops', { exact: true }).selectOption('0');
  await diagram.getByRole('button', { name: 'Reset diagram view', exact: true }).click();
  await firstNode.click();
  await diagram.getByRole('button', { name: 'Open table data', exact: true }).click();
  await expect(diagram).toHaveCount(0);

  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Create Table…', exact: true }).click();
  const designer = page.getByRole('dialog', { name: 'Table designer', exact: true });
  await expect(designer).toBeVisible();
  await designer.getByRole('button', { name: 'Edit existing table', exact: true }).click();
  await designer.getByLabel('Design table', { exact: true }).selectOption('orders');
  await designer.getByRole('button', { name: 'Create new table', exact: true }).click();
  await designer.getByLabel('Column 1 primary key', { exact: true }).uncheck();
  await designer.getByLabel('Column 1 primary key', { exact: true }).check();
  await designer.getByRole('tab', { name: 'Indexes', exact: true }).click();
  await designer.getByLabel('New index name', { exact: true }).fill('idx_id_active');
  await designer.getByLabel('New index method', { exact: true }).selectOption('hash');
  await designer.getByLabel('New index columns', { exact: true }).selectOption(['id']);
  await designer.getByLabel('New index predicate', { exact: true }).fill('id > 0');
  await designer.getByRole('button', { name: 'Add pending index', exact: true }).click();
  await designer.getByRole('tab', { name: 'Keys & constraints', exact: true }).click();
  await designer.getByLabel('Constraint name', { exact: true }).fill('chk_id_pos');
  await designer.getByLabel('Check expression', { exact: true }).fill('id > 0');
  await designer.getByRole('button', { name: 'Add pending constraint', exact: true }).click();
  await designer.getByLabel('Constraint name', { exact: true }).fill('uq_id_only');
  await designer.getByLabel('Constraint kind', { exact: true }).selectOption('u');
  await designer.getByLabel('Unique constraint columns', { exact: true }).selectOption(['id']);
  await designer.getByRole('button', { name: 'Add pending constraint', exact: true }).click();
  await designer
    .getByRole('button', { name: 'Remove pending constraint', exact: true })
    .first()
    .click();
  await designer.getByRole('button', { name: 'Reset changes', exact: true }).click();
  await designer.getByRole('tab', { name: 'Columns', exact: true }).click();
  await designer.getByLabel('New table name', { exact: true }).fill('invoices');
  await designer.getByLabel('Table comment', { exact: true }).fill('Billing records');
  await designer.getByRole('button', { name: 'Review SQL', exact: true }).click();
  await expect(designer.getByLabel('Table change SQL', { exact: true })).toHaveValue(
    /CREATE TABLE "public"\."invoices"[\s\S]*COMMENT ON TABLE "public"\."invoices" IS 'Billing records';/,
  );
  await designer.getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('MCP liveSync merges externally added profiles and SQL tabs into the active window', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(async () => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const testApi = (
      window as unknown as { __taubeTest: { emitEvent(event: string, payload?: unknown): void } }
    ).__taubeTest;
    const original = native.invoke;
    const workspace = (await original('load_workspace')) as {
      activeProjectId: string;
      projects: Array<{
        id: string;
        profiles: Array<Record<string, unknown>>;
        tabs: Array<Record<string, unknown>>;
      }>;
    };
    const active = workspace.projects.find((p) => p.id === workspace.activeProjectId)!;
    const updated = {
      ...workspace,
      projects: workspace.projects.map((p) =>
        p.id === active.id
          ? {
              ...p,
              profiles: [
                ...p.profiles,
                {
                  id: 'mcp-added-profile',
                  sourcePath: null,
                  sourceId: null,
                  warnings: [],
                  requiresPassword: false,
                  config: {
                    name: 'MCP Synced DB',
                    host: 'localhost',
                    port: 5432,
                    database: 'synced',
                    user: 'postgres',
                    password: '',
                    tls: 'disable',
                  },
                },
              ],
              tabs: [
                ...p.tabs,
                {
                  id: 'mcp-added-tab',
                  name: 'MCP Report.sql',
                  sql: 'SELECT 42 AS mcp_live;',
                  sourceId: 'mcp-added-profile',
                  sourceName: 'MCP Synced DB',
                  filePath: null,
                  dirty: false,
                  pinnedResultRecipes: [],
                },
              ],
            }
          : p,
      ),
    };
    native.invoke = async (command, args) => {
      if (command === 'load_workspace') return updated;
      return original(command, args);
    };
    testApi.emitEvent('projects-changed');
  });
  await expect(page.getByRole('tab', { name: /MCP Report\.sql/ })).toBeVisible();
});
