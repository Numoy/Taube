import type { GridColumn, QueryResult, ResultExportRequest } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';
import { gridCell, gridSnapshot, installGridFixture, menuAction } from './gridSupport';

const SF_POINT_EWKB = '0101000020E610000016FBCBEEC99A5EC0D0D556EC2FE34240';
const NYC_POINT_EWKB = '0101000020E61000006ABC7493188052C0DF4F8D976E5A4440';

test('spatial views release keyboard focus and keep clipboard actions away from hidden cells', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __releasePaste(): void;
      __clipboardCalls: string[];
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__clipboardCalls = [];
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'copy_text' || command === 'read_text') host.__clipboardCalls.push(command);
      if (command === 'read_text')
        return new Promise((resolve) => {
          host.__releasePaste = () => resolve('stale paste');
        });
      const result = await original(command, args);
      if (command === 'execute_query') {
        const statement = (result as QueryResult).statements[0];
        const dataType = 'geometry(Point,4326)';
        statement.columns[2] = { name: 'geom', dataTypeId: 16400, dataType };
        Object.assign(statement.edit!.columns[2], { name: 'geom', dataType });
        statement.rows[0][2] = 'SRID=4326;POINT(8 48)';
      }
      return result;
    };
  });
  await connect(page);
  await editorText(page, 'SELECT id, display_name, geom FROM public.customers;');
  await page.keyboard.press('Meta+Enter');
  const name = gridCell(page, 0, 1);
  await name.click();
  await menuAction(page, 'edit.paste');
  const views = page.getByRole('group', { name: 'Result view' });
  await views.getByRole('button', { name: 'Map', exact: true }).click();
  const map = page.getByLabel('PostGIS map view');
  const canvas = map.getByLabel('Spatial geometry canvas');
  await canvas.focus();
  await page.evaluate(() => (window as unknown as { __releasePaste(): void }).__releasePaste());
  await page.keyboard.press('Tab');
  await expect(canvas).not.toBeFocused();
  await canvas.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(canvas).not.toBeFocused();
  await canvas.focus();
  await menuAction(page, 'edit.copy');
  await menuAction(page, 'edit.paste');
  expect(
    await canvas.evaluate((element) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', 'unintended edit');
      return ['copy', 'paste'].map((type) =>
        element.dispatchEvent(
          new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }),
        ),
      );
    }),
  ).toEqual([true, true]);
  await page.keyboard.press('Meta+Backspace');
  await map.getByRole('button', { name: '3D Globe' }).click();
  const globe = map.getByLabel('Spatial globe canvas');
  await globe.focus();
  await page.keyboard.press('Tab');
  await expect(globe).not.toBeFocused();
  await views.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(name).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Submit changes', exact: true })).toBeDisabled();
  const clipboardCalls = () =>
    page.evaluate(() => (window as unknown as { __clipboardCalls: string[] }).__clipboardCalls);
  expect(await clipboardCalls()).toEqual(['read_text']);
  await name.click();
  await menuAction(page, 'edit.copy');
  await expect.poll(clipboardCalls).toEqual(['read_text', 'copy_text']);
});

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

test('reprojection covers the whole visible page and refuses a partial second batch', async ({
  page,
}) => {
  await installGridFixture(page, true);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __batches: number[];
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__batches = [];
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'transform_postgis_geometries') {
        const inputs = args?.geometries as string[];
        host.__batches.push(inputs.length);
        if (host.__batches.length === 2) return [null];
        return inputs.map((_, i) => 'SRID=4326;POINT(' + (9 + i * 0.00001) + ' 47.853)');
      }
      const result = await original(command, args);
      if (command === 'execute_query') {
        const statement = (result as QueryResult).statements[0];
        statement.edit = null;
        statement.columns = [
          { name: 'id', dataTypeId: 23, dataType: 'integer' },
          { name: 'geom', dataTypeId: 16400, dataType: 'geometry(Point,25832)' },
        ];
        statement.rows = Array.from({ length: 501 }, (_, index) => [
          String(index),
          'SRID=25832;POINT(' + (500000 + index) + ' 5300000)',
        ]);
        statement.rowCount = statement.rows.length;
      }
      return result;
    };
  });
  await connect(page);
  await editorText(page, 'SELECT id, geom FROM public.samples;');
  await page.keyboard.press('Meta+Enter');
  await page.getByLabel('Loaded result page size', { exact: true }).selectOption('1000');
  await gridCell(page, 0, 1).click();
  await page
    .getByRole('group', { name: 'Result view' })
    .getByRole('button', { name: 'Map', exact: true })
    .click();
  const map = page.getByLabel('PostGIS map view');
  const summary = map.getByText('501 plotted · Cartesian plane');
  const selected = map.getByRole('region', { name: 'Selected feature' });
  await expect(summary).toBeVisible();
  const reproject = map.getByRole('button', { name: 'Reproject to WGS84' });
  await reproject.click();
  await expect(map.getByRole('alert')).toContainText('original coordinates are unchanged');
  await expect(summary).toBeVisible();
  await expect(selected).toContainText('SRID 25832');
  await expect(map.getByRole('button', { name: 'Native SRID' })).toHaveCount(0);
  await expect(selected.getByRole('button', { name: 'Copy GeoJSON' })).toBeDisabled();
  await reproject.click();
  await expect(map.getByText('501 plotted · WGS84 (reprojected)')).toBeVisible();
  await expect(map.getByRole('alert')).toHaveCount(0);
  await expect(selected).toContainText('SRID 4326');
  await expect(selected.getByRole('button', { name: 'Copy GeoJSON' })).toBeEnabled();
  expect(
    await page.evaluate(() => (window as unknown as { __batches: number[] }).__batches),
  ).toEqual([500, 1, 500, 1]);
  await map.getByRole('button', { name: 'Native SRID' }).click();
  await expect(selected).toContainText('SRID 25832');
});

test('overlaid layers support color, local box filtering and sketch copies alongside vector results', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 1050 });
  await installGridFixture(page, true);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const result = await original(command, args);
      if (command === 'execute_query') {
        const statement = (result as QueryResult).statements[0];
        statement.edit = null;
        statement.columns = [
          { name: 'city', dataTypeId: 25, dataType: 'text' },
          { name: 'origin', dataTypeId: 16400, dataType: 'geometry(Point,4326)' },
          { name: 'destination', dataTypeId: 16400, dataType: 'geometry(Point,4326)' },
          { name: 'embedding', dataTypeId: 16401, dataType: 'vector(2)' },
        ];
        statement.rows = [
          ['West', 'SRID=4326;POINT(8 48)', 'SRID=4326;POINT(9 48)', '[1,0]'],
          ['East', 'SRID=4326;POINT(11 48)', 'SRID=4326;POINT(10 48)', '[0,1]'],
        ];
      }
      return result;
    };
  });
  await connect(page);
  await editorText(page, 'SELECT * FROM public.routes;');
  await page.keyboard.press('Meta+Enter');
  const views = page.getByRole('group', { name: 'Result view' });
  await views.getByRole('button', { name: 'Map', exact: true }).click();
  const map = page.getByLabel('PostGIS map view');
  await map.getByRole('button', { name: 'Map tools' }).click();
  const tools = map.getByRole('complementary', { name: 'Map tools' });
  const origin = tools.getByRole('checkbox', { name: 'origin' });
  await expect(origin).toBeDisabled();
  await tools.getByRole('checkbox', { name: 'destination' }).check();
  await expect(map.getByText('4 plotted · WGS84 (4326)')).toBeVisible();
  const legend = tools.getByRole('list', { name: 'Map legend' });
  await expect(legend).toContainText('origin');
  await expect(legend).toContainText('destination');
  await tools.getByLabel('Color by').selectOption('0');
  await expect(legend).toContainText('West');
  await expect(legend).toContainText('East');
  const drawing = tools.getByLabel('Drawing tool');
  const canvas = map.getByLabel('Spatial geometry canvas');
  const { width, height } = (await canvas.boundingBox())!;
  const place = (x: number, y: number) =>
    canvas.click({ position: { x: width * x, y: height * y } });
  const copy = tools.getByRole('button', { name: 'Copy EWKT' });
  const clipboard = () =>
    page.evaluate(() =>
      (window as unknown as { __taubeTest: { copied: string[] } }).__taubeTest.copied.at(-1),
    );
  for (const [kind, expected, count] of [
    ['Point', 'POINT', 1],
    ['Line', 'LINESTRING', 2],
    ['Polygon', 'POLYGON', 3],
  ] as const) {
    await drawing.selectOption({ label: kind });
    await place(0.35, 0.25);
    if (count > 1) await place(0.65, 0.25);
    if (count > 2) await place(0.5, 0.75);
    await copy.click();
    await expect.poll(clipboard).toContain('SRID=4326;' + expected + '(');
    await tools.getByRole('button', { name: 'Undo' }).click();
    await expect(copy).toHaveCount(0);
    await tools.getByRole('button', { name: 'Clear' }).click();
  }
  await drawing.selectOption({ label: 'Filter box' });
  await place(0.01, 0.1);
  await place(0.5, 0.9);
  await tools.getByRole('button', { name: 'Filter loaded shapes' }).click();
  await expect(map.getByText('2 plotted of 4 · WGS84 (4326)')).toBeVisible();
  await expect(legend).not.toContainText('East');
  await map.getByRole('button', { name: 'Clear map filter' }).click();
  await expect(legend).toContainText('East');
  await origin.uncheck();
  await expect(map.getByText('2 plotted · WGS84 (4326)')).toBeVisible();
  await views.getByRole('button', { name: 'Neighbors' }).click();
  await expect(page.getByRole('region', { name: 'Vector neighbors' })).toBeVisible();
  await views.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(gridCell(page, 1, 0)).toContainText('East');
  const snapshot = await gridSnapshot(page);
  expect(snapshot.executions).toHaveLength(1);
  expect(snapshot.submits).toHaveLength(0);
});
