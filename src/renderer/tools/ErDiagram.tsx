import { useMemo, useRef, useState } from 'react';
import { Copy, Maximize2, Minus, Plus, Search, X } from 'lucide-react';
import type { SchemaInfo, TableInfo } from '../../shared/types';
import { useDialogFocus } from '../components/useDialogFocus';
import {
  edgePath,
  filterErNeighborhood,
  layoutErGraph,
  tableNodeId,
  type ErNode,
} from './erLayout';
import './er-diagram.css';

export interface ErDiagramProps {
  sourceName: string;
  schema: SchemaInfo;
  initialSchema?: string;
  initialTable?: string;
  onOpenTable?(table: TableInfo): void;
  onCopyText?(text: string): void;
  onClose(): void;
}

export function ErDiagram({
  sourceName,
  schema,
  initialSchema,
  initialTable,
  onOpenTable,
  onCopyText,
  onClose,
}: ErDiagramProps) {
  const dialog = useDialogFocus<HTMLDivElement>(true, { onEscape: onClose });
  const svgRef = useRef<SVGSVGElement>(null);
  const schemas = useMemo(() => {
    const set = new Set<string>(schema.schemas);
    for (const table of schema.tables) set.add(table.schema);
    return [...set].sort();
  }, [schema]);

  const [selectedSchema, setSelectedSchema] = useState<string>(
    initialSchema && schemas.includes(initialSchema) ? initialSchema : (schemas[0] ?? 'all'),
  );
  const [focusId, setFocusId] = useState<string | null>(
    initialSchema && initialTable ? tableNodeId(initialSchema, initialTable) : null,
  );
  const [hops, setHops] = useState<number>(initialTable ? 1 : 0);
  const [search, setSearch] = useState('');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [offsets, setOffsets] = useState<Record<string, { x: number; y: number }>>({});
  const dragRef = useRef<
    | { kind: 'pan'; startX: number; startY: number; origX: number; origY: number }
    | { kind: 'node'; id: string; startX: number; startY: number; origX: number; origY: number }
    | null
  >(null);

  const schemaTables = useMemo(
    () =>
      schema.tables.filter(
        (table) =>
          (selectedSchema === 'all' || table.schema === selectedSchema) &&
          table.kind !== 'view' &&
          table.kind !== 'materialized view',
      ),
    [schema.tables, selectedSchema],
  );

  const neighborhood = useMemo(
    () => filterErNeighborhood(schemaTables, schema.foreignKeys ?? [], focusId, focusId ? hops : 0),
    [schemaTables, schema.foreignKeys, focusId, hops],
  );

  const graph = useMemo(
    () => layoutErGraph(neighborhood.tables, neighborhood.foreignKeys),
    [neighborhood],
  );

  const positionedNodes = useMemo<ErNode[]>(
    () =>
      graph.nodes.map((node) => {
        const delta = offsets[node.id];
        return delta ? { ...node, x: node.x + delta.x, y: node.y + delta.y } : node;
      }),
    [graph.nodes, offsets],
  );

  const nodeMap = useMemo(
    () => new Map(positionedNodes.map((node) => [node.id, node])),
    [positionedNodes],
  );
  const term = search.trim().toLowerCase();

  function copySvg() {
    if (!svgRef.current || !onCopyText) return;
    onCopyText(new XMLSerializer().serializeToString(svgRef.current));
  }

  const selectedNode = focusId ? (nodeMap.get(focusId) ?? null) : null;

  return (
    <div className="modal-backdrop">
      <div
        ref={dialog}
        tabIndex={-1}
        className="schema-design-dialog er-diagram-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Entity relationship diagram"
      >
        <header>
          <div>
            <h2>Schema diagram</h2>
            <p>
              {sourceName} · {positionedNodes.length} table
              {positionedNodes.length === 1 ? '' : 's'} · {graph.edges.length} relationship
              {graph.edges.length === 1 ? '' : 's'}
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close schema diagram"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>
        <div className="er-toolbar">
          <label>
            Schema
            <select
              aria-label="Diagram schema"
              value={selectedSchema}
              onChange={(event) => {
                setSelectedSchema(event.target.value);
                setFocusId(null);
                setOffsets({});
              }}
            >
              <option value="all">All schemas</option>
              {schemas.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Neighborhood
            <select
              aria-label="Neighborhood hops"
              value={hops}
              disabled={!focusId}
              onChange={(event) => setHops(Number(event.target.value))}
            >
              <option value={0}>All tables</option>
              <option value={1}>1-hop neighbors</option>
              <option value={2}>2-hop neighbors</option>
            </select>
          </label>
          <label className="er-search">
            <Search size={13} />
            <input
              type="search"
              aria-label="Find table in diagram"
              placeholder="Highlight table or column…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <div className="er-zoom-controls">
            <button
              type="button"
              className="icon-button"
              aria-label="Zoom out"
              onClick={() => setZoom((z) => Math.max(0.35, Number((z - 0.15).toFixed(2))))}
            >
              <Minus size={14} />
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className="icon-button"
              aria-label="Zoom in"
              onClick={() => setZoom((z) => Math.min(2.2, Number((z + 0.15).toFixed(2))))}
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              className="subtle-button"
              aria-label="Reset diagram view"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
                setOffsets({});
              }}
            >
              <Maximize2 size={13} />
              Reset
            </button>
            {onCopyText && (
              <button
                type="button"
                className="subtle-button"
                disabled={!positionedNodes.length}
                onClick={copySvg}
              >
                <Copy size={13} />
                Copy SVG
              </button>
            )}
          </div>
        </div>
        <div
          className="er-canvas-shell"
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag) return;
            const dx = (event.clientX - drag.startX) / zoom;
            const dy = (event.clientY - drag.startY) / zoom;
            if (drag.kind === 'pan') {
              setPan({ x: drag.origX + dx * zoom, y: drag.origY + dy * zoom });
            } else {
              setOffsets((prev) => ({
                ...prev,
                [drag.id]: { x: drag.origX + dx, y: drag.origY + dy },
              }));
            }
          }}
          onPointerUp={() => {
            dragRef.current = null;
          }}
          onPointerLeave={() => {
            dragRef.current = null;
          }}
          onPointerDown={(event) => {
            if ((event.target as Element).closest('.er-node')) return;
            dragRef.current = {
              kind: 'pan',
              startX: event.clientX,
              startY: event.clientY,
              origX: pan.x,
              origY: pan.y,
            };
          }}
        >
          {!positionedNodes.length ? (
            <p className="schema-design-empty">
              No tables loaded for this schema. Expand or refresh the schema in Database Explorer
              first.
            </p>
          ) : (
            <svg
              ref={svgRef}
              className="er-svg"
              viewBox={`0 0 ${graph.width} ${graph.height}`}
              role="img"
              aria-label={`Entity relationship diagram for ${selectedSchema}`}
            >
              <defs>
                <marker
                  id="er-arrow"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" className="er-marker" />
                </marker>
              </defs>
              <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
                {graph.edges.map((edge) => {
                  const source = nodeMap.get(edge.from);
                  const target = nodeMap.get(edge.to);
                  if (!source || !target) return null;
                  const path = edgePath(source, target, edge.selfReferencing);
                  const highlighted = focusId === edge.from || focusId === edge.to;
                  const label = `${edge.columns.join(', ')} → ${edge.referencedColumns.join(', ')}`;
                  return (
                    <g key={edge.id} className={highlighted ? 'er-edge active' : 'er-edge'}>
                      <path d={path.d} fill="none" markerEnd="url(#er-arrow)">
                        <title>
                          {edge.from} ({edge.columns.join(', ')}) → {edge.to} (
                          {edge.referencedColumns.join(', ')})
                        </title>
                      </path>
                      <text
                        x={path.labelX}
                        y={path.labelY}
                        textAnchor="middle"
                        className="er-edge-label"
                      >
                        {label.length > 28 ? `${label.slice(0, 27)}…` : label}
                      </text>
                    </g>
                  );
                })}
                {positionedNodes.map((node) => {
                  const matched =
                    !!term &&
                    (node.id.toLowerCase().includes(term) ||
                      node.table.columns.some((col) => col.name.toLowerCase().includes(term)));
                  const selected = focusId === node.id;
                  const shownColumns = node.table.columns.slice(0, 14);
                  const hiddenCount = node.table.columns.length - shownColumns.length;
                  return (
                    <g
                      key={node.id}
                      className={`er-node${selected ? ' selected' : ''}${matched ? ' matched' : ''}`}
                      transform={`translate(${node.x}, ${node.y})`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setFocusId(node.id);
                      }}
                      onDoubleClick={(event) => {
                        event.stopPropagation();
                        onOpenTable?.(node.table);
                      }}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        const current = offsets[node.id] ?? { x: 0, y: 0 };
                        dragRef.current = {
                          kind: 'node',
                          id: node.id,
                          startX: event.clientX,
                          startY: event.clientY,
                          origX: current.x,
                          origY: current.y,
                        };
                      }}
                    >
                      <rect
                        width={node.width}
                        height={node.height}
                        rx={7}
                        className="er-node-box"
                      />
                      <rect width={node.width} height={34} rx={7} className="er-node-header" />
                      <text x={10} y={21} className="er-node-title">
                        {selectedSchema === 'all' ? node.id : node.table.name}
                      </text>
                      {shownColumns.map((col, idx) => (
                        <g key={col.name} transform={`translate(10, ${50 + idx * 22})`}>
                          <text className={col.primaryKey ? 'er-col pk' : 'er-col'}>
                            {col.primaryKey ? 'PK ' : ''}
                            {col.name.length > 18 ? `${col.name.slice(0, 17)}…` : col.name}
                          </text>
                          <text x={node.width - 20} textAnchor="end" className="er-col-type">
                            {col.dataType.length > 14
                              ? `${col.dataType.slice(0, 13)}…`
                              : col.dataType}
                          </text>
                        </g>
                      ))}
                      {hiddenCount > 0 && (
                        <text x={10} y={50 + shownColumns.length * 22} className="er-col-type">
                          +{hiddenCount} more column{hiddenCount === 1 ? '' : 's'}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
          )}
        </div>
        <footer>
          <p>
            {selectedNode
              ? `Selected ${selectedNode.id} (${selectedNode.table.columns.length} columns)`
              : 'Drag tables to rearrange · Drag background to pan · Click a table to focus'}
          </p>
          {selectedNode && onOpenTable && (
            <button
              type="button"
              className="subtle-button"
              onClick={() => onOpenTable(selectedNode.table)}
            >
              Open table data
            </button>
          )}
          <button type="button" onClick={onClose}>
            Close
          </button>
        </footer>
      </div>
    </div>
  );
}
