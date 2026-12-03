import { describe, expect, it } from 'vitest';
import { gridViewportSlots } from '../../src/renderer/grid/gridViewport';

describe('grid viewport slots', () => {
  it('keeps complete scroll extents while bounding rendered rows and retaining the active row', () => {
    const offsets = Array.from({ length: 1001 }, (_, index) => index * 27);
    for (const top of [0, 2700, 26730]) {
      const slots = gridViewportSlots(offsets, top, 270, 12, 0);
      expect(slots.reduce((total, slot) => total + slot.size, 0)).toBe(27000);
      expect(slots.filter((slot) => !slot.gap).length).toBeLessThanOrEqual(35);
      expect(slots.some((slot) => !slot.gap && slot.index === 0)).toBe(true);
      expect(slots.filter((slot) => !slot.gap).map((slot) => slot.index)).toContain(
        Math.floor(top / 27),
      );
    }
  });

  it('preserves hidden-column spans and variable widths on both sides of a horizontal viewport', () => {
    const slots = gridViewportSlots([0, 90, 210, 810, 1010, 1100, 1500], 820, 100, 0, 0);
    expect(slots).toEqual([
      { index: 0, count: 1, size: 90, gap: false },
      { index: 1, count: 2, size: 720, gap: true },
      { index: 3, count: 1, size: 200, gap: false },
      { index: 4, count: 2, size: 490, gap: true },
    ]);
    expect(gridViewportSlots([0], 0, 100, 2)).toEqual([]);
  });
});
