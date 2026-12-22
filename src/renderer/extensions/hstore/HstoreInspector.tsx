import { Copy } from 'lucide-react';
import type { ExtensionInspectorPreviewProps } from '../types';
import '../extensions-extra.css';

export interface HstoreEntry {
  key: string;
  value: string | null;
}

export function parseHstore(raw: string): HstoreEntry[] {
  const entries: HstoreEntry[] = [];
  let i = 0;
  const len = raw.length;
  const skipWs = () => {
    while (i < len && /[\s,]/.test(raw[i])) i++;
  };
  const readToken = (): { text: string; quoted: boolean } | null => {
    skipWs();
    if (i >= len) return null;
    if (raw[i] === '"') {
      i++;
      let out = '';
      while (i < len) {
        if (raw[i] === '\\' && i + 1 < len) {
          out += raw[i + 1];
          i += 2;
        } else if (raw[i] === '"') {
          i++;
          break;
        } else {
          out += raw[i++];
        }
      }
      return { text: out, quoted: true };
    }
    let out = '';
    while (i < len && !/[\s,=]/.test(raw[i])) {
      if (raw[i] === '\\' && i + 1 < len) {
        out += raw[i + 1];
        i += 2;
      } else {
        out += raw[i++];
      }
    }
    return out ? { text: out, quoted: false } : null;
  };
  while (i < len) {
    const key = readToken();
    if (!key) break;
    while (i < len && /\s/.test(raw[i])) i++;
    if (raw.slice(i, i + 2) !== '=>') break;
    i += 2;
    const val = readToken();
    if (!val) break;
    const isNull = !val.quoted && val.text.toUpperCase() === 'NULL';
    entries.push({ key: key.text, value: isNull ? null : val.text });
  }
  return entries;
}

export function HstoreInspector({ value, onCopy }: ExtensionInspectorPreviewProps) {
  const entries = parseHstore(value);
  return (
    <div className="ext-inspector-card" aria-label="hstore key-value preview">
      <div className="ext-inspector-meta">
        <span>
          {entries.length} key{entries.length === 1 ? '' : 's'}
        </span>
        {onCopy && (
          <button
            type="button"
            className="subtle-button"
            onClick={() =>
              onCopy(
                JSON.stringify(
                  Object.fromEntries(entries.map((entry) => [entry.key, entry.value])),
                  null,
                  2,
                ),
              )
            }
          >
            <Copy size={11} />
            Copy JSON
          </button>
        )}
      </div>
      <table className="ext-kv-table">
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.key}>
              <th>{entry.key}</th>
              <td>{entry.value === null ? <em>NULL</em> : entry.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
