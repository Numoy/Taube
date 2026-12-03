export interface GridViewportSlot {
  index: number;
  count: number;
  size: number;
  gap: boolean;
}

export function gridViewportSlots(
  offsets: number[],
  offset: number,
  size: number,
  overscan: number,
  keep = -1,
): GridViewportSlot[] {
  const count = offsets.length - 1;
  if (!count) return [];
  let start = 0;
  while (start < count && offsets[start + 1] <= offset) start++;
  let end = start;
  while (end < count && offsets[end] < offset + size) end++;
  start = Math.max(0, start - overscan);
  end = Math.min(count, end + overscan);
  const indices = Array.from({ length: end - start }, (_, index) => start + index);
  if (keep >= 0 && keep < count && (keep < start || keep >= end)) indices.push(keep);
  indices.sort((a, b) => a - b);
  const slots: GridViewportSlot[] = [];
  let cursor = 0;
  for (const index of indices) {
    if (cursor < index)
      slots.push({
        index: cursor,
        count: index - cursor,
        size: offsets[index] - offsets[cursor],
        gap: true,
      });
    slots.push({ index, count: 1, size: offsets[index + 1] - offsets[index], gap: false });
    cursor = index + 1;
  }
  if (cursor < count)
    slots.push({
      index: cursor,
      count: count - cursor,
      size: offsets[count] - offsets[cursor],
      gap: true,
    });
  return slots;
}
