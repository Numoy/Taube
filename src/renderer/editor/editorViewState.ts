import { EditorSelection } from '@codemirror/state';
import type { EditorViewState } from '../../shared/types';

const maxRanges = 64;
const maxScroll = 10_000_000;

function scrollPosition(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(maxScroll, value))
    : 0;
}

export function normalizeEditorView(value: unknown, documentLength: number): EditorViewState {
  const source = value && typeof value === 'object' ? (value as Partial<EditorViewState>) : {};
  const savedRanges = Array.isArray(source.ranges) ? source.ranges.slice(0, maxRanges) : [];
  const ranges = savedRanges.flatMap((range, index) =>
    range &&
    typeof range === 'object' &&
    Number.isFinite(range.anchor) &&
    Number.isFinite(range.head)
      ? [
          {
            range: EditorSelection.range(
              Math.max(0, Math.min(documentLength, Math.trunc(range.anchor))),
              Math.max(0, Math.min(documentLength, Math.trunc(range.head))),
            ),
            index,
          },
        ]
      : [],
  );
  const primary = Math.max(
    0,
    ranges.findIndex((range) => range.index === source.mainIndex),
  );
  const selection = ranges.length
    ? EditorSelection.create(
        ranges.map((value) => value.range),
        primary,
      )
    : EditorSelection.single(0);
  return {
    ranges: selection.ranges.map((range) => ({ anchor: range.anchor, head: range.head })),
    mainIndex: selection.mainIndex,
    scrollTop: scrollPosition(source.scrollTop),
    scrollLeft: scrollPosition(source.scrollLeft),
  };
}
