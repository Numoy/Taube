import type { SchemaInfo } from '../../shared/types';

export type ExplorerTreeState = {
  sources: string[];
  databases: string[];
  schemas: string[];
  folders: string[];
  tables: string[];
  initialized: string[];
  selection: string[];
  scrollTop: number;
};

export function parseExplorerTreeState(text: string | null): ExplorerTreeState {
  const empty: ExplorerTreeState = {
    sources: [],
    databases: [],
    schemas: [],
    folders: [],
    tables: [],
    initialized: [],
    selection: [],
    scrollTop: 0,
  };
  try {
    const value: unknown = JSON.parse(text ?? 'null');
    if (!value || typeof value !== 'object') return empty;
    const candidate = value as Partial<ExplorerTreeState>;
    for (const key of [
      'sources',
      'databases',
      'schemas',
      'folders',
      'tables',
      'initialized',
      'selection',
    ] as const) {
      const items = candidate[key];
      if (Array.isArray(items))
        empty[key] = [
          ...new Set(
            items.filter((item): item is string => typeof item === 'string' && item.length <= 8192),
          ),
        ].slice(0, 100000);
    }
    if (typeof candidate.scrollTop === 'number' && Number.isFinite(candidate.scrollTop))
      empty.scrollTop = Math.max(0, candidate.scrollTop);
    return empty;
  } catch {
    return empty;
  }
}

export function indexExplorerSchema(info: SchemaInfo) {
  const schemas = new Map<
    string,
    {
      tables: SchemaInfo['tables'];
      routines: SchemaInfo['routines'];
      types: NonNullable<SchemaInfo['types']>;
      sequences: NonNullable<SchemaInfo['sequences']>;
    }
  >();
  const schema = (name: string) => {
    let entry = schemas.get(name);
    if (!entry) {
      entry = { tables: [], routines: [], types: [], sequences: [] };
      schemas.set(name, entry);
    }
    return entry;
  };
  for (const name of info.schemas) schema(name);
  for (const table of info.tables) schema(table.schema).tables.push(table);
  for (const routine of info.routines) schema(routine.schema).routines.push(routine);
  for (const type of info.types ?? []) schema(type.schema).types.push(type);
  for (const sequence of info.sequences ?? []) schema(sequence.schema).sequences.push(sequence);
  return schemas;
}

export function explorerWindow(
  offsets: number[],
  scrollTop: number,
  height: number,
  retained: number[] = [],
) {
  const count = Math.max(0, offsets.length - 1);
  const locate = (position: number) => {
    let start = 0;
    let end = count;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if (offsets[middle + 1] < position) start = middle + 1;
      else end = middle;
    }
    return start;
  };
  const start = Math.max(0, locate(scrollTop) - 8);
  const end = Math.min(count, locate(scrollTop + Math.max(height, 24)) + 9);
  return [
    ...new Set([
      ...Array.from({ length: Math.max(0, end - start) }, (_, index) => start + index),
      ...retained.filter((index) => index >= 0 && index < count),
    ]),
  ].sort((a, b) => a - b);
}
