import type { ForeignKeyInfo, TableInfo } from '../../shared/types';

export interface ErNode {
  id: string;
  table: TableInfo;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
}

export interface ErEdge {
  id: string;
  from: string;
  to: string;
  columns: string[];
  referencedColumns: string[];
  selfReferencing: boolean;
}

export interface ErGraph {
  nodes: ErNode[];
  edges: ErEdge[];
  width: number;
  height: number;
}

export function tableNodeId(schema: string, name: string): string {
  return `${schema}.${name}`;
}

export function filterErNeighborhood(
  tables: TableInfo[],
  foreignKeys: ForeignKeyInfo[],
  focusId: string | null,
  hops: number,
): { tables: TableInfo[]; foreignKeys: ForeignKeyInfo[] } {
  const byId = new Map(tables.map((table) => [tableNodeId(table.schema, table.name), table]));
  const scopedFks = foreignKeys.filter(
    (fk) =>
      byId.has(tableNodeId(fk.schema, fk.table)) &&
      byId.has(tableNodeId(fk.referencedSchema, fk.referencedTable)),
  );
  if (!focusId || !byId.has(focusId) || hops <= 0) {
    return { tables, foreignKeys: scopedFks };
  }
  const visited = new Set<string>([focusId]);
  let frontier = new Set<string>([focusId]);
  for (let step = 0; step < hops && frontier.size > 0; step++) {
    const next = new Set<string>();
    for (const fk of scopedFks) {
      const from = tableNodeId(fk.schema, fk.table);
      const to = tableNodeId(fk.referencedSchema, fk.referencedTable);
      if (frontier.has(from) && !visited.has(to)) {
        visited.add(to);
        next.add(to);
      }
      if (frontier.has(to) && !visited.has(from)) {
        visited.add(from);
        next.add(from);
      }
    }
    frontier = next;
  }
  return {
    tables: tables.filter((table) => visited.has(tableNodeId(table.schema, table.name))),
    foreignKeys: scopedFks.filter(
      (fk) =>
        visited.has(tableNodeId(fk.schema, fk.table)) &&
        visited.has(tableNodeId(fk.referencedSchema, fk.referencedTable)),
    ),
  };
}

export function layoutErGraph(tables: TableInfo[], foreignKeys: ForeignKeyInfo[]): ErGraph {
  const HEADER_H = 34;
  const ROW_H = 22;
  const MAX_COLS = 14;
  const NODE_W = 240;
  const COL_GAP = 96;
  const ROW_GAP = 42;
  const PAD = 36;

  const sortedTables = [...tables].sort(
    (a, b) => a.schema.localeCompare(b.schema) || a.name.localeCompare(b.name),
  );
  const idSet = new Set(sortedTables.map((t) => tableNodeId(t.schema, t.name)));

  const edges: ErEdge[] = [];
  const parents = new Map<string, Set<string>>();
  const children = new Map<string, Set<string>>();
  for (const id of idSet) {
    parents.set(id, new Set());
    children.set(id, new Set());
  }

  foreignKeys.forEach((fk, index) => {
    const from = tableNodeId(fk.schema, fk.table);
    const to = tableNodeId(fk.referencedSchema, fk.referencedTable);
    if (!idSet.has(from) || !idSet.has(to)) return;
    edges.push({
      id: `${from}->${to}:${index}`,
      from,
      to,
      columns: fk.columns,
      referencedColumns: fk.referencedColumns,
      selfReferencing: from === to,
    });
    if (from !== to) {
      parents.get(from)!.add(to);
      children.get(to)!.add(from);
    }
  });

  const layerById = new Map<string, number>();
  for (const id of idSet) layerById.set(id, 0);
  for (let pass = 0; pass < Math.min(sortedTables.length, 16); pass++) {
    let changed = false;
    for (const edge of edges) {
      if (edge.selfReferencing) continue;
      const parentLayer = layerById.get(edge.to) ?? 0;
      const childLayer = layerById.get(edge.from) ?? 0;
      if (childLayer <= parentLayer && parentLayer + 1 < 12) {
        layerById.set(edge.from, parentLayer + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const columns = new Map<number, TableInfo[]>();
  for (const table of sortedTables) {
    const id = tableNodeId(table.schema, table.name);
    const layer = layerById.get(id) ?? 0;
    const list = columns.get(layer) ?? [];
    list.push(table);
    columns.set(layer, list);
  }

  const orderedLayers = [...columns.keys()].sort((a, b) => a - b);
  const nodes: ErNode[] = [];
  let maxX = PAD * 2 + NODE_W;
  let maxY = PAD * 2 + 120;

  orderedLayers.forEach((layer, colIndex) => {
    const list = columns.get(layer) ?? [];
    let y = PAD;
    const x = PAD + colIndex * (NODE_W + COL_GAP);
    for (const table of list) {
      const id = tableNodeId(table.schema, table.name);
      const visibleCols = Math.min(table.columns.length, MAX_COLS);
      const extraRow = table.columns.length > MAX_COLS ? 1 : 0;
      const height = HEADER_H + Math.max(1, visibleCols + extraRow) * ROW_H + 10;
      nodes.push({ id, table, x, y, width: NODE_W, height, layer });
      y += height + ROW_GAP;
      maxX = Math.max(maxX, x + NODE_W + PAD);
      maxY = Math.max(maxY, y + PAD);
    }
  });

  return { nodes, edges, width: maxX, height: maxY };
}

export function edgePath(
  source: ErNode,
  target: ErNode,
  selfReferencing: boolean,
): { d: string; labelX: number; labelY: number } {
  if (selfReferencing) {
    const startX = source.x + source.width;
    const startY = source.y + 24;
    const endX = source.x + source.width;
    const endY = source.y + Math.min(source.height - 14, 58);
    const loopX = startX + 44;
    return {
      d: `M ${startX} ${startY} C ${loopX} ${startY}, ${loopX} ${endY}, ${endX} ${endY}`,
      labelX: loopX + 6,
      labelY: (startY + endY) / 2,
    };
  }
  const sourceCenterX = source.x + source.width / 2;
  const targetCenterX = target.x + target.width / 2;
  const leftToRight = targetCenterX >= sourceCenterX;
  const startX = leftToRight ? source.x + source.width : source.x;
  const startY = source.y + Math.min(48, source.height / 2);
  const endX = leftToRight ? target.x : target.x + target.width;
  const endY = target.y + Math.min(48, target.height / 2);
  const dx = Math.max(40, Math.abs(endX - startX) * 0.45);
  const c1x = leftToRight ? startX + dx : startX - dx;
  const c2x = leftToRight ? endX - dx : endX + dx;
  return {
    d: `M ${startX} ${startY} C ${c1x} ${startY}, ${c2x} ${endY}, ${endX} ${endY}`,
    labelX: (startX + endX) / 2,
    labelY: (startY + endY) / 2 - 6,
  };
}
