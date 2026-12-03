import { describe, expect, it } from 'vitest';
import { normalizeEditorView } from '../../src/renderer/editor/editorViewState';

describe('saved SQL editor views', () => {
  it('preserves reversed selections, multiple carets and their primary range', () => {
    const view = {
      ranges: [
        { anchor: 12, head: 4 },
        { anchor: 25, head: 25 },
      ],
      mainIndex: 1,
      scrollTop: 723.5,
      scrollLeft: 89,
    };
    expect(normalizeEditorView(view, 40)).toEqual(view);
  });

  it('clamps stale UTF-16 offsets to the restored SQL and merges overlapping ranges', () => {
    const sql = "SELECT '🦆';";
    expect(
      normalizeEditorView(
        {
          ranges: [
            { anchor: 99, head: 8 },
            { anchor: 9, head: 10 },
          ],
          mainIndex: 1,
          scrollTop: 0,
          scrollLeft: 0,
        },
        sql.length,
      ),
    ).toEqual({
      ranges: [{ anchor: 8, head: sql.length }],
      mainIndex: 0,
      scrollTop: 0,
      scrollLeft: 0,
    });
  });

  it('retains the intended primary range after sorting ranges', () => {
    const view = normalizeEditorView(
      {
        ranges: [
          { anchor: 20, head: 18 },
          { anchor: 2, head: 2 },
        ],
        mainIndex: 0,
        scrollTop: 0,
        scrollLeft: 0,
      },
      30,
    );
    expect(view.ranges).toEqual([
      { anchor: 2, head: 2 },
      { anchor: 20, head: 18 },
    ]);
    expect(view.mainIndex).toBe(1);
  });

  it('ignores malformed recovery metadata without losing the SQL editor', () => {
    for (const value of [
      undefined,
      null,
      'invalid',
      { ranges: [] },
      {
        ranges: [{ anchor: NaN, head: 1 }, null, { anchor: '5', head: 2 }],
        mainIndex: 9,
        scrollTop: Infinity,
        scrollLeft: -50,
      },
    ]) {
      expect(normalizeEditorView(value, 30)).toEqual({
        ranges: [{ anchor: 0, head: 0 }],
        mainIndex: 0,
        scrollTop: 0,
        scrollLeft: 0,
      });
    }
  });

  it('bounds selection count, scroll values and noninteger offsets', () => {
    const ranges = Array.from({ length: 100 }, (_, index) => ({
      anchor: index * 2 + 0.5,
      head: index * 2 + 0.5,
    }));
    const view = normalizeEditorView(
      { ranges, mainIndex: 99, scrollTop: 1e15, scrollLeft: 1e15 },
      1000,
    );
    expect(view.ranges).toHaveLength(64);
    expect(view.ranges.at(-1)).toEqual({ anchor: 126, head: 126 });
    expect(view.mainIndex).toBe(0);
    expect(view.scrollTop).toBe(10_000_000);
    expect(view.scrollLeft).toBe(10_000_000);
  });
});
