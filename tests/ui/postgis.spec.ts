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

test('map and globe views render all geometry types, interact via mouse and keyboard, reproject, and switch basemaps', async ({
  page,
}) => {
  const TINY_PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await installGridFixture(page);
  await page.evaluate(
    ([tinyPng]) => {
      const host = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
        __exports: ResultExportRequest[];
      };
      host.__exports = [];
      const original = host.__TAURI_INTERNALS__.invoke;
      host.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command === 'fetch_map_tile') return tinyPng;
        if (command === 'transform_postgis_geometries') {
          const geoms = (args?.geometries as string[]) ?? [];
          return geoms.map(() => 'SRID=4326;POINT(-122.4194 37.7749)');
        }
        if (command === 'export_result') {
          const req = args?.request as ResultExportRequest;
          host.__exports.push(req);
          return { path: '/synthetic/multi.geojson', rows: req.rows?.length ?? 0, bytes: 240 };
        }
        const result = await original(command, args);
        if (command !== 'execute_query') return result;
        const sql = String(args?.sql ?? '');
        const query = result as QueryResult;
        if (sql.includes('utm_layer')) {
          query.statements[0].columns = [
            { name: 'id', dataTypeId: 23, dataType: 'integer' },
            { name: 'geom', dataTypeId: 16400, dataType: 'geometry(Point,25833)' },
          ];
          query.statements[0].rows = [['1', 'SRID=25833;POINT(391000 5819000)']];
          query.statements[0].rowCount = 1;
          query.statements[0].edit = null;
          return query;
        }
        query.statements[0].columns = [
          { name: 'id', dataTypeId: 23, dataType: 'integer' },
          { name: 'title', dataTypeId: 25, dataType: 'text' },
          { name: 'geom', dataTypeId: 16400, dataType: 'geometry(Geometry,4326)' },
          { name: 'alt_geom', dataTypeId: 16400, dataType: 'geometry(Point,4326)' },
        ];
        query.statements[0].rows = [
          ['1', 'Point', 'SRID=4326;POINT(-122.4 37.7)', 'SRID=4326;POINT(-122.4 37.7)'],
          [
            '2',
            'MultiPoint',
            'SRID=4326;MULTIPOINT((-122.2 37.8),(-122.1 37.9))',
            'SRID=4326;POINT(-74.0 40.7)',
          ],
          ['3', 'Line', 'SRID=4326;LINESTRING(-122.4 37.7, -122.0 37.8)', null],
          [
            '4',
            'MultiLine',
            'SRID=4326;MULTILINESTRING((-122.3 37.6,-121.9 37.7),(-121.8 37.8,-121.6 37.9))',
            null,
          ],
          [
            '5',
            'Poly',
            'SRID=4326;POLYGON((-122.5 37.5,-122.0 37.5,-122.0 38.0,-122.5 38.0,-122.5 37.5))',
            null,
          ],
          [
            '6',
            'MultiPoly',
            'SRID=4326;MULTIPOLYGON(((-121.5 37.5,-121.2 37.5,-121.2 37.8,-121.5 37.5)))',
            null,
          ],
          [
            '7',
            'Collection',
            'SRID=4326;GEOMETRYCOLLECTION(POINT(-121.0 37.4),LINESTRING(-121.0 37.3,-120.8 37.4))',
            null,
          ],
        ];
        query.statements[0].rowCount = 7;
        query.statements[0].edit = null;
        return query;
      };
    },
    [TINY_PNG],
  );

  await connect(page);
  await editorText(page, 'SELECT id, title, geom, alt_geom FROM public.shapes;');
  await page.keyboard.press('Meta+Enter');

  await gridCell(page, 0, 2).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy As', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'EWKT', exact: true }).click();

  await page.getByRole('button', { name: 'Export data', exact: true }).click();
  const exportDialog = page.getByRole('dialog', { name: 'Export query results' });
  await exportDialog.getByLabel('Export format', { exact: true }).selectOption('geojson');
  await exportDialog.getByLabel('Geometry column', { exact: true }).selectOption('3');
  await exportDialog.getByRole('button', { name: 'Close', exact: true }).click();

  const viewSwitch = page.getByRole('group', { name: 'Result view' });
  await viewSwitch.getByRole('button', { name: 'Map', exact: true }).click();
  await page.getByLabel('Spatial column', { exact: true }).selectOption('3');
  await page.getByLabel('Spatial column', { exact: true }).selectOption('2');
  await page.getByLabel('Map basemap', { exact: true }).selectOption('osm');
  await expect(page.getByText('© OpenStreetMap contributors')).toBeVisible();

  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await page.getByRole('button', { name: 'Fit map to features', exact: true }).click();
  await page.getByRole('button', { name: 'Zoom to selected feature', exact: true }).click();

  const selectedBar = page.getByRole('region', { name: 'Selected feature' });
  await selectedBar.getByRole('button', { name: 'Zoom', exact: true }).click();
  await selectedBar.getByRole('button', { name: 'Copy WKT', exact: true }).click();
  await selectedBar.getByRole('button', { name: 'Copy GeoJSON', exact: true }).click();

  const mapCanvas = page.getByLabel('Spatial geometry canvas').first();
  const mapBox = (await mapCanvas.boundingBox())!;
  await mapCanvas.focus();
  await page.keyboard.press('+');
  await page.keyboard.press('-');
  await page.keyboard.press('0');
  await page.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
  await page.mouse.wheel(0, -120);
  await page.mouse.down();
  await page.mouse.move(mapBox.x + mapBox.width / 2 + 24, mapBox.y + mapBox.height / 2 + 16);
  await page.mouse.up();
  await page.mouse.dblclick(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);

  await page
    .getByRole('group', { name: 'Map projection' })
    .getByRole('button', { name: '3D Globe', exact: true })
    .click();
  const globeCanvas = page.getByLabel('Spatial globe canvas').first();
  const globeBox = (await globeCanvas.boundingBox())!;
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await page.getByRole('button', { name: 'Zoom to selected feature', exact: true }).click();
  await globeCanvas.focus();
  await page.keyboard.press('+');
  await page.keyboard.press('-');
  await page.keyboard.press('0');
  await page.mouse.move(globeBox.x + globeBox.width / 2, globeBox.y + globeBox.height / 2);
  await page.mouse.wheel(0, -120);
  await page.mouse.down();
  await page.mouse.move(
    globeBox.x + globeBox.width / 2 + 30,
    globeBox.y + globeBox.height / 2 + 20,
  );
  await page.mouse.up();
  await page.mouse.dblclick(globeBox.x + globeBox.width / 2, globeBox.y + globeBox.height / 2);

  await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page
    .getByRole('group', { name: 'Map projection' })
    .getByRole('button', { name: '2D Map', exact: true })
    .click();
  await page.getByLabel('Map basemap', { exact: true }).selectOption('offline');

  await editorText(page, 'SELECT id, geom FROM public.utm_layer;');
  await page.keyboard.press('Meta+Enter');
  await viewSwitch.getByRole('button', { name: 'Map', exact: true }).click();
  await expect(page.getByText('1 plotted · Cartesian plane')).toBeVisible();
  await page.getByRole('button', { name: 'Reproject to WGS84', exact: true }).click();
  await expect(page.getByText('1 plotted · WGS84 (reprojected)')).toBeVisible();
  await page.getByRole('button', { name: 'Native SRID', exact: true }).click();
  await expect(page.getByText('1 plotted · Cartesian plane')).toBeVisible();
});
