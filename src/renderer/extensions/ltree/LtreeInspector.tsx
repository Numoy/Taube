import { Copy } from 'lucide-react';
import type { ExtensionInspectorPreviewProps } from '../types';
import '../extensions-extra.css';

export function LtreeInspector({ value, onCopy }: ExtensionInspectorPreviewProps) {
  const segments = value.split('.').filter(Boolean);
  return (
    <div className="ext-inspector-card" aria-label="ltree hierarchy preview">
      <div className="ext-inspector-meta">
        <span>
          Depth {segments.length} · <code>{value || '(root)'}</code>
        </span>
        {onCopy && (
          <button
            type="button"
            className="subtle-button"
            onClick={() => onCopy(segments.join(' / '))}
          >
            <Copy size={11} />
            Copy path
          </button>
        )}
      </div>
      <ol className="ext-ltree-crumbs">
        {segments.map((segment, index) => (
          <li key={`${index}-${segment}`} style={{ paddingLeft: index * 12 }}>
            <span className="ext-ltree-depth">L{index + 1}</span>
            <code>{segment}</code>
          </li>
        ))}
      </ol>
    </div>
  );
}
