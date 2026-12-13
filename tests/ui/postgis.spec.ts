import type { GridColumn, QueryResult, ResultExportRequest } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';
import { gridCell, gridSnapshot, installGridFixture } from './gridSupport';

const SF_POINT_EWKB = '0101000020E610000016FBCBEEC99A5EC0D0D556EC2FE34240';
const NYC_POINT_EWKB = '0101000020E61000006ABC7493188052C0DF4F8D976E5A4440';

test('explorer shows installed extensions and spatial results support map view, inspector preview, and GeoJSON export', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(
    ([sf, nyc]) => {
      const mock = (
        window as unknown as {
          __taubeMock: {
            metadata: {
              extensions?: { name: string; schema: string; version: string }[];
              tables: {
                schema: string;
                name: string;
                kind: string;
                columns: {
                  name: string;
                  dataType: string;
                  primaryKey: boolean;
                  nullable: boolean;
                }[];
              }[];
            };
          };
        }
      ).__taubeMock;
      mock.metadata.extensions = [
        { name: 'postgis', schema: 'public', version: '3.4.2' },
        { name: 'plpgsql', schema: 'pg_catalog', version: '1.0' },
      ];

      const host = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
        __exports: ResultExportRequest[];
      };
      const original = host.__TAURI_INTERNALS__.invoke;
      host.__exports = [];
      host.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command === 'export_result') {
          const req = args?.request as ResultExportRequest;
          host.__exports.push(req);
          return { path: '/synthetic/places.geojson', rows: req.rows?.length ?? 0, bytes: 180 };
        }
        const result = await original(command, args);
        if (command !== 'execute_query') return result;
        const sql = String(args?.sql ?? '');
        if (!sql.includes('places')) return result;
        const query = result as QueryResult;
        query.statements[0].columns = [
          { name: 'id', dataTypeId: 23, dataType: 'integer' },
          { name: 'name', dataTypeId: 25, dataType: 'text' },
          { name: 'geom', dataTypeId: 16400, dataType: 'geometry(Point,4326)' },
        ];
        query.statements[0].rows = [
          ['1', 'San Francisco', sf],
          ['2', 'New York', nyc],
        ];
        query.statements[0].edit!.schema = 'public';
        query.statements[0].edit!.table = 'places';
        query.statements[0].edit!.columns = [
          {
            name: 'id',
            nullable: false,
            generated: true,
            hasDefault: false,
            primaryKey: true,
            dataType: 'integer',
          },
          {
            name: 'name',
            nullable: false,
            generated: false,
            hasDefault: false,
            primaryKey: false,
            dataType: 'text',
          },
          {
            name: 'geom',
            nullable: true,
            generated: false,
            hasDefault: false,
            primaryKey: false,
            dataType: 'geometry(Point,4326)',
          },
        ] as GridColumn[];
        return query;
      };
    },
    [SF_POINT_EWKB, NYC_POINT_EWKB],
  );

  await connect(page);
  await page.getByRole('treeitem', { name: 'postgres', exact: true }).click();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('treeitem', { name: 'extensions' }).click();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('treeitem', { name: 'postgis' })).toContainText('3.4.2 · public');
  await expect(page.getByRole('treeitem', { name: 'postgis' })).toContainText('Native');

  await editorText(page, 'SELECT id, name, geom FROM public.places;');
  await page.keyboard.press('Meta+Enter');
  await expect(gridCell(page, 0, 2)).toContainText('POINT(-122.418575 37.7749) · SRID 4326');

  await gridCell(page, 0, 2).click();
  await page.getByRole('button', { name: 'Record inspector', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Record inspector' });
  await expect(inspector.getByText('Point · SRID 4326')).toBeVisible();
  await expect(inspector.getByText('1 vertex')).toBeVisible();
  await inspector.getByRole('tab', { name: 'GEOJSON', exact: true }).click();
  await expect(inspector.getByLabel('geom GEOJSON representation')).toContainText('"Point"');

  const viewSwitch = page.getByRole('group', { name: 'Result view' });
  await viewSwitch.getByRole('button', { name: 'Map', exact: true }).click();
  await expect(page.getByLabel('PostGIS map view')).toBeVisible();
  await expect(page.getByText('2 plotted · WGS84 (4326)')).toBeVisible();
  await expect(page.getByLabel('Spatial geometry canvas').first()).toBeVisible();
  await expect(page.getByLabel('Map scale')).toBeVisible();
  const selectedBar = page.getByRole('region', { name: 'Selected feature' });
  await expect(selectedBar).toContainText(
    'Row 1 · San Francisco · POINT(-122.418575 37.7749) · SRID 4326',
  );
  await expect(selectedBar.getByRole('button', { name: 'Zoom', exact: true })).toBeVisible();
  await expect(
    selectedBar.getByRole('button', { name: 'Copy GeoJSON', exact: true }),
  ).toBeVisible();

  const projectionSwitch = page.getByRole('group', { name: 'Map projection' });
  await projectionSwitch.getByRole('button', { name: '3D Globe', exact: true }).click();
  await expect(page.getByText('2 plotted · 3D Globe (WGS84)')).toBeVisible();
  await expect(page.getByLabel('Spatial globe canvas').first()).toBeVisible();
  await expect(page.getByLabel('Map scale')).toBeVisible();
  await expect(selectedBar).toContainText('Row 1 · San Francisco');
  await projectionSwitch.getByRole('button', { name: '2D Map', exact: true }).click();
  await expect(page.getByLabel('Spatial geometry canvas').first()).toBeVisible();

  await viewSwitch.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(gridCell(page, 0, 2)).toBeVisible();

  await page.getByRole('button', { name: 'Export data', exact: true }).click();
  const exportDialog = page.getByRole('dialog', { name: 'Export query results' });
  await exportDialog.getByLabel('Export format', { exact: true }).selectOption('geojson');
  await exportDialog.getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(
    exportDialog.getByText('Exported 1 rows to /synthetic/places.geojson'),
  ).toBeVisible();
  await exportDialog.getByRole('button', { name: 'Close', exact: true }).click();

  const exported = await page.evaluate(
    () => (window as unknown as { __exports: ResultExportRequest[] }).__exports,
  );
  expect(exported[0]).toMatchObject({
    format: 'geojson',
    geometryColumn: 2,
  });
});

test('spatial cell dialog validates geometry subtypes and converts formats while preferences persist basemap', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(
    ([sf]) => {
      const host = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      };
      const original = host.__TAURI_INTERNALS__.invoke;
      host.__TAURI_INTERNALS__.invoke = async (command, args) => {
        const result = await original(command, args);
        if (command !== 'execute_query') return result;
        const query = result as QueryResult;
        query.statements[0].columns = [
          { name: 'id', dataTypeId: 23, dataType: 'integer' },
          { name: 'geom', dataTypeId: 16400, dataType: 'geometry(Point,4326)' },
        ];
        query.statements[0].rows = [['1', sf]];
        query.statements[0].edit!.columns = [
          {
            name: 'id',
            nullable: false,
            generated: true,
            hasDefault: false,
            primaryKey: true,
            dataType: 'integer',
          },
          {
            name: 'geom',
            nullable: true,
            generated: false,
            hasDefault: false,
            primaryKey: false,
            dataType: 'geometry(Point,4326)',
          },
        ] as GridColumn[];
        return query;
      };
    },
    [SF_POINT_EWKB],
  );

  await connect(page);
  await editorText(page, 'SELECT id, geom FROM places;');
  await page.keyboard.press('Meta+Enter');
  await gridCell(page, 0, 1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit in Dialog…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit geom value' });
  await expect(dialog.getByLabel('Edit geom', { exact: true })).toHaveValue(
    /SRID=4326;POINT\(-122\.418575 37\.7749\)/,
  );
  await dialog.getByLabel('Edit geom', { exact: true }).fill('POLYGON((0 0, 1 0, 1 1, 0 0))');
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('expects Point');

  await dialog
    .getByLabel('Edit geom', { exact: true })
    .fill('{"type":"Point","coordinates":[-73.98,40.75]}');
  await dialog.getByRole('tab', { name: 'GEOJSON', exact: true }).click();
  await dialog.getByRole('button', { name: 'Format GeoJSON', exact: true }).click();
  await expect(dialog.getByLabel('Edit geom', { exact: true })).toContainText('\n');

  const canvas = dialog.getByLabel('Spatial geometry canvas');
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.25);
  await expect(dialog.getByLabel('Edit geom', { exact: true })).not.toHaveValue(/-73\.98/);

  await dialog.getByRole('tab', { name: 'EWKT', exact: true }).click();
  await dialog.getByLabel('Edit geom', { exact: true }).fill('SRID=4326;POINT(-73.98 40.75)');
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toContainText('POINT(-73.98 40.75) · SRID 4326');

  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  expect((await gridSnapshot(page)).committed[0][1]).toBe('SRID=4326;POINT(-73.98 40.75)');

  await page.keyboard.press('Meta+,');
  const prefs = page.getByRole('dialog', { name: 'Preferences' });
  await prefs.getByRole('button', { name: 'Extensions', exact: true }).click();
  await expect(prefs.getByText('Map view')).toBeVisible();
  await expect(prefs.getByLabel('Default spatial view', { exact: true })).toHaveValue('map');
  await prefs.getByLabel('Default spatial view', { exact: true }).selectOption('globe');
  await expect(prefs.getByLabel('Spatial map basemap', { exact: true })).toHaveValue('offline');
  await prefs.getByLabel('Spatial map basemap', { exact: true }).selectOption('carto-dark');
  await prefs.getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toBeVisible();
  await page.keyboard.press('Meta+,');
  const prefsAfter = page.getByRole('dialog', { name: 'Preferences' });
  await prefsAfter.getByRole('button', { name: 'Extensions', exact: true }).click();
  await expect(prefsAfter.getByLabel('Default spatial view', { exact: true })).toHaveValue('globe');
  await expect(prefsAfter.getByLabel('Spatial map basemap', { exact: true })).toHaveValue(
    'carto-dark',
  );
});

test('explorer column context menu offers PostGIS SQL helper queries', async ({ page }) => {
  await installGridFixture(page);
  await connect(page);
  await page.evaluate(() => {
    const mock = (
      window as unknown as {
        __taubeMock: {
          metadata: {
            extensions?: { name: string; schema: string; version: string }[];
            tables: {
              schema: string;
              name: string;
              kind: string;
              columns: {
                name: string;
                dataType: string;
                primaryKey: boolean;
                nullable: boolean;
              }[];
            }[];
          };
        };
      }
    ).__taubeMock;
    mock.metadata = {
      ...mock.metadata,
      extensions: [{ name: 'postgis', schema: 'public', version: '3.4.2' }],
      tables: [
        ...mock.metadata.tables,
        {
          schema: 'public',
          name: 'places',
          kind: 'table',
          columns: [
            { name: 'id', dataType: 'integer', primaryKey: true, nullable: false },
            { name: 'geom', dataType: 'geometry(Point,4326)', primaryKey: false, nullable: true },
          ],
        },
      ],
    };
  });

  await page.getByRole('treeitem', { name: 'postgres', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Refresh', exact: true }).click();
  await page.getByRole('treeitem', { name: 'postgres', exact: true }).click();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('treeitem', { name: 'public' }).click();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('treeitem', { name: 'tables' }).click();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('treeitem', { name: 'places' }).click();
  await page.keyboard.press('ArrowRight');

  await page.getByRole('treeitem', { name: /geom/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'PostGIS', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Preview as GeoJSON & SRID', exact: true }).click();

  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toContainText(
    'ST_AsGeoJSON(geom)',
  );
});
