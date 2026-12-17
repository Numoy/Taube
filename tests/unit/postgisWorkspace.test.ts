import { describe, expect, it, vi } from 'vitest';
import {
  parsePostgisColumnType,
  parsePostgisValue,
} from '../../src/renderer/extensions/postgis/codec';
import {
  colorLayers,
  projectedFeatures,
  readLayers,
  reprojectLayers,
} from '../../src/renderer/extensions/postgis/mapLayers';
import {
  addVertex,
  boxBounds,
  insideBox,
  sketchGeometry,
  type Sketch,
} from '../../src/renderer/extensions/postgis/mapSketch';
import { formatWkt, parseWkt } from '../../src/renderer/extensions/postgis/wkt';

const layer = { index: 0, name: 'geom', info: parsePostgisColumnType('geometry(Point,25832)') };
const layers = [layer, { index: 1, name: 'second', info: null }];
const raw = 'SRID=25832;POINT(500000 5300000)';
const wgs = 'SRID=4326;POINT(9 47.853)';
const signal = new AbortController().signal;

describe('PostGIS layered results', () => {
  it('retains row and layer identity, skips empty cells, and separates invalid and unknown data', () => {
    const rows = [
      [raw, 'POINT(0 1)', 'Berlin'],
      [null, 'POINT EMPTY', 'Milan'],
      ['POINT(1 2)', 'x', 'Paris'],
      [45, '', 'Lyon'],
    ];
    const { features, empty, invalid, srids } = readLayers(rows, layers, 2);
    expect(features.map((f) => [f.rowIndex, f.label, f.layerIndex])).toEqual([
      [0, 'geom · Berlin', 0],
      [2, 'geom · Paris', 0],
      [0, 'second · Berlin', 1],
    ]);
    expect(parsePostgisValue(features[1].raw)?.geometry.srid).toBe(25832);
    expect(empty).toBe(3);
    expect(invalid).toBe(2);
    expect(srids).toEqual(new Set([25832, null]));
    expect(
      readLayers([['POINT(1 2)']], [{ ...layer, info: parsePostgisColumnType('geography') }], null)
        .srids,
    ).toEqual(new Set([4326]));
    expect(
      readLayers([['{"type":"Point","coordinates":[10,20]}']], [{ ...layer, info: null }], null)
        .srids,
    ).toEqual(new Set([4326]));
    const byLayer = colorLayers(features, rows, layers, null);
    expect(byLayer.legend.map((l) => [l.label, l.count])).toEqual([
      ['geom', 2],
      ['second', 1],
    ]);
    expect(byLayer.styled[0].color).not.toBe(byLayer.styled[2].color);
    const byName = colorLayers(features, rows, layers, 2);
    expect(byName.styled[0].color).toBe(byName.styled[2].color);
    expect(byName.styled[0].color).not.toBe(byName.styled[1].color);
  });

  it('keeps the legend bounded and treats empty and null categories separately', () => {
    const rows = [null, '', 1, 2, 3, 4, 5, 6, 7, 8].map((n) => [raw, n]);
    const { features } = readLayers(rows, [layer], null);
    const { legend } = colorLayers(features, rows, [layer], 1);
    expect(legend).toHaveLength(8);
    expect(legend[0].label).toBe('NULL');
    expect(legend[1].label).toBe('(empty)');
    expect(legend.at(-1)).toMatchObject({ label: 'Other values', count: 3 });
  });

  it('reprojects 501 distinct geometries, maps duplicates back, and invalidates incomplete lookups', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => [`SRID=25832;POINT(${500000 + i} 5300000)`]);
    rows.push([raw]);
    const { features } = readLayers(rows, [layer], null);
    const transform = vi.fn(async (batch: string[]) => batch.map(() => wgs));
    const mapping = await reprojectLayers(features, transform, signal);
    expect(transform.mock.calls.map(([batch]) => batch.length)).toEqual([500, 1]);
    expect(mapping.size).toBe(501);
    const converted = projectedFeatures(features, mapping)!;
    expect(converted).toHaveLength(502);
    expect(converted.every((f) => f.geometry.srid === 4326)).toBe(true);
    expect(converted[500].rowIndex).toBe(500);
    expect(features.every((f) => f.geometry.srid === 25832)).toBe(true);
    mapping.delete(raw);
    expect(projectedFeatures(features, mapping)).toBeNull();
    expect(projectedFeatures(features, null)).toBeNull();
  });

  it('respects the byte limit, refuses oversized inputs, and stops when the result changes', async () => {
    const { features } = readLayers([[raw], [raw]], [layer], null);
    features[0].raw = 'a'.repeat(2 * 1024 * 1024);
    const transform = vi.fn(async () => [wgs]);
    await reprojectLayers(features, transform, signal);
    expect(transform).toHaveBeenCalledTimes(2);
    const cancel = new AbortController();
    const interrupted = vi.fn(async () => {
      cancel.abort();
      return [wgs];
    });
    await expect(reprojectLayers(features, interrupted, cancel.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(interrupted).toHaveBeenCalledOnce();
    features[0].raw += 'a';
    await expect(reprojectLayers(features, transform, signal)).rejects.toThrow('2 MiB');
  });

  it('refuses partial, unsupported, or invalid projection results', async () => {
    const { features } = readLayers([[raw], [raw.replace('500000', '500001')]], [layer], null);
    for (const result of [
      null,
      [wgs],
      [wgs, null],
      [wgs, raw],
      [wgs, 'SRID=4326;POINT(500000 5300000)'],
      [wgs, 'bad'],
      [wgs, 'SRID=4326;POINT EMPTY'],
    ]) {
      await expect(reprojectLayers(features, async () => result, signal)).rejects.toThrow(
        'unchanged',
      );
    }
  });
});

describe('PostGIS sketches and local filters', () => {
  it('previews partial shapes, replaces points, and closes polygons once', () => {
    const first = addVertex({ kind: 'Point', points: [] }, [1, 2]);
    expect(sketchGeometry(addVertex(first, [3, 4]), 4326)).toMatchObject({
      type: 'Point',
      coordinates: [3, 4],
      srid: 4326,
    });
    const poly: Sketch = { kind: 'Polygon', points: [] };
    expect(sketchGeometry(poly, 4326)).toBeNull();
    const one = addVertex(poly, [0, 0]);
    expect(sketchGeometry(one, 4326)).toBeNull();
    expect(sketchGeometry(one, 4326, true)?.type).toBe('Point');
    const two = addVertex(one, [1, 0]);
    expect(addVertex(two, [1, 0])).toEqual(two);
    expect(sketchGeometry(two, 4326)).toBeNull();
    expect(sketchGeometry(two, 4326, true)?.type).toBe('LineString');
    expect(sketchGeometry({ ...two, kind: 'Line' }, null)?.type).toBe('LineString');
    const three = addVertex(two, [1, 1]);
    const finished = sketchGeometry(three, 4326)!;
    expect(formatWkt(finished, { includeSrid: true })).toBe(
      'SRID=4326;POLYGON((0 0, 1 0, 1 1, 0 0))',
    );
    expect(sketchGeometry(addVertex(three, [0, 0]), 4326)).toEqual(finished);
  });

  it('filters whole shapes inclusively by opposite corners in either order', () => {
    const sketch: Sketch = {
      kind: 'Filter box',
      points: [
        [5, 6],
        [1, 2],
      ],
    };
    const box = boxBounds(sketch.points)!;
    expect(box).toEqual([1, 2, 5, 6]);
    expect(
      boxBounds([
        [2, 3],
        [2, 4],
      ]),
    ).toBeNull();
    expect(boxBounds([])).toBeNull();
    expect(sketchGeometry(sketch, null)).toMatchObject({ type: 'Polygon', bbox: box });
    expect(sketchGeometry(addVertex(sketch, [0, 0]), null)).toBeNull();
    expect(insideBox(parseWkt('LINESTRING(1 2, 5 6)'), box)).toBe(true);
    expect(insideBox(parseWkt('LINESTRING(1 2, 5 7)'), box)).toBe(false);
    expect(insideBox(parseWkt('POINT EMPTY'), box)).toBe(false);
  });
});
