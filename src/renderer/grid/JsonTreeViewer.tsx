import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Copy, Search } from 'lucide-react';
import './rich-cell-viewers.css';

interface JsonTreeViewerProps {
  raw: string;
  onCopy?(text: string): void;
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export function parseJsonSafe(raw: string): { ok: true; value: JsonValue } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) as JsonValue };
  } catch {
    return { ok: false };
  }
}

export function formatPostgresJsonPath(segments: (string | number)[]): string {
  if (!segments.length) return '$';
  return segments
    .map((segment, index) => {
      const last = index === segments.length - 1;
      const op = last ? '->>' : '->';
      if (typeof segment === 'number') return `${op}${segment}`;
      return `${op}'${segment.replace(/'/g, "''")}'`;
    })
    .join('');
}

function matchesSearch(key: string | null, value: JsonValue, term: string): boolean {
  if (!term) return true;
  if (key && key.toLowerCase().includes(term)) return true;
  if (value === null) return 'null'.includes(term);
  if (typeof value !== 'object') return String(value).toLowerCase().includes(term);
  if (Array.isArray(value)) return value.some((item) => matchesSearch(null, item, term));
  return Object.entries(value).some(([k, v]) => matchesSearch(k, v, term));
}

function JsonNode({
  name,
  value,
  path,
  depth,
  search,
  expandSignal,
  onCopy,
}: {
  name: string | number | null;
  value: JsonValue;
  path: (string | number)[];
  depth: number;
  search: string;
  expandSignal: { expanded: boolean; tick: number } | null;
  onCopy?(text: string): void;
}) {
  const [localExpanded, setLocalExpanded] = useState(depth < 2);
  const [seenTick, setSeenTick] = useState(0);
  if (expandSignal && expandSignal.tick !== seenTick) {
    setSeenTick(expandSignal.tick);
    setLocalExpanded(expandSignal.expanded);
  }
  const expanded = search ? true : localExpanded;
  const isObject = value !== null && typeof value === 'object';

  if (search && !matchesSearch(name === null ? null : String(name), value, search)) {
    return null;
  }

  const keyLabel = name === null ? null : typeof name === 'number' ? `[${name}]` : name;

  if (!isObject) {
    const kind = value === null ? 'null' : typeof value;
    const display = typeof value === 'string' ? JSON.stringify(value) : String(value);
    return (
      <div className="json-tree-leaf" style={{ paddingLeft: depth * 14 }}>
        {keyLabel !== null && <span className="json-tree-key">{keyLabel}:</span>}
        <span className={`json-tree-value json-tree-${kind}`}>{display}</span>
        {onCopy && (
          <span className="json-tree-actions">
            {path.length > 0 && (
              <button
                type="button"
                className="json-tree-copy"
                title={`Copy path (${formatPostgresJsonPath(path)})`}
                aria-label={`Copy JSON path for ${keyLabel ?? 'value'}`}
                onClick={() => onCopy(formatPostgresJsonPath(path))}
              >
                path
              </button>
            )}
            <button
              type="button"
              className="json-tree-copy"
              title="Copy value"
              aria-label={`Copy value for ${keyLabel ?? 'node'}`}
              onClick={() => onCopy(typeof value === 'string' ? value : JSON.stringify(value))}
            >
              <Copy size={11} />
            </button>
          </span>
        )}
      </div>
    );
  }

  const entries: [string | number, JsonValue][] = Array.isArray(value)
    ? value.map((item, index) => [index, item])
    : Object.entries(value);
  const summary = Array.isArray(value)
    ? `[${entries.length} item${entries.length === 1 ? '' : 's'}]`
    : `{${entries.length} key${entries.length === 1 ? '' : 's'}}`;

  return (
    <div className="json-tree-branch">
      <div className="json-tree-row" style={{ paddingLeft: depth * 14 }}>
        <button
          type="button"
          className="json-tree-toggle"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${keyLabel ?? 'root'}`}
          onClick={() => setLocalExpanded(!expanded)}
        >
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          {keyLabel !== null && <span className="json-tree-key">{keyLabel}:</span>}
          <span className="json-tree-summary">{summary}</span>
        </button>
        {onCopy && path.length > 0 && (
          <button
            type="button"
            className="json-tree-copy"
            title={`Copy path (${formatPostgresJsonPath(path)})`}
            aria-label={`Copy JSON path for ${keyLabel ?? 'node'}`}
            onClick={() => onCopy(formatPostgresJsonPath(path))}
          >
            path
          </button>
        )}
      </div>
      {expanded && (
        <div className="json-tree-children">
          {entries.slice(0, 200).map(([childKey, childValue]) => (
            <JsonNode
              key={String(childKey)}
              name={childKey}
              value={childValue}
              path={[...path, childKey]}
              depth={depth + 1}
              search={search}
              expandSignal={expandSignal}
              onCopy={onCopy}
            />
          ))}
          {entries.length > 200 && (
            <div className="json-tree-truncated" style={{ paddingLeft: (depth + 1) * 14 }}>
              …{(entries.length - 200).toLocaleString()} more entries omitted
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function JsonTreeViewer({ raw, onCopy }: JsonTreeViewerProps) {
  const parsed = useMemo(() => parseJsonSafe(raw), [raw]);
  const [search, setSearch] = useState('');
  const [expandSignal, setExpandSignal] = useState<{ expanded: boolean; tick: number } | null>(
    null,
  );

  if (!parsed.ok) return null;

  return (
    <div className="json-tree-viewer" aria-label="JSON tree viewer">
      <div className="json-tree-toolbar">
        <label className="json-tree-search">
          <Search size={12} />
          <input
            type="search"
            aria-label="Filter JSON keys and values"
            placeholder="Filter keys or values…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="subtle-button"
          onClick={() =>
            setExpandSignal((prev) => ({ expanded: true, tick: (prev?.tick ?? 0) + 1 }))
          }
        >
          Expand
        </button>
        <button
          type="button"
          className="subtle-button"
          onClick={() =>
            setExpandSignal((prev) => ({ expanded: false, tick: (prev?.tick ?? 0) + 1 }))
          }
        >
          Collapse
        </button>
      </div>
      <div className="json-tree-body">
        <JsonNode
          name={null}
          value={parsed.value}
          path={[]}
          depth={0}
          search={search.trim().toLowerCase()}
          expandSignal={expandSignal}
          onCopy={onCopy}
        />
      </div>
    </div>
  );
}
