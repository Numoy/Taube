import { describe, expect, it } from 'vitest';
import { gridCellRectangle, gridClipboardText } from '../../src/renderer/grid/gridSelection';

describe('grid cell selection', () => {
  it('uses the displayed row order and visible source columns in both directions', () => {
    expect(
      gridCellRectangle(
        ['row-8', 'row-3', 'row-0'],
        [0, 2, 4],
        { row: 'row-0', column: 4 },
        { row: 'row-8', column: 2 },
      ),
    ).toEqual({ rows: ['row-8', 'row-3', 'row-0'], columns: [2, 4] });
  });
  it('rejects anchors from another server page or a hidden column', () => {
    expect(
      gridCellRectangle(
        ['row-0'],
        [0, 2],
        { row: 'row-1', column: 0 },
        { row: 'row-0', column: 2 },
      ),
    ).toEqual({ rows: [], columns: [] });
    expect(
      gridCellRectangle(
        ['row-0'],
        [0, 2],
        { row: 'row-0', column: 1 },
        { row: 'row-0', column: 2 },
      ),
    ).toEqual({ rows: [], columns: [] });
  });
  it('quotes clipboard fields so rectangular multiline data can be pasted back', () => {
    expect(
      gridClipboardText([
        ['a\tb', 'two\nlines'],
        ['"quoted"', 'plain'],
      ]),
    ).toBe('"a\tb"\t"two\nlines"\n"""quoted"""\tplain');
  });
});
