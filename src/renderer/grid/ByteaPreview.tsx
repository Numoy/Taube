import { useMemo, useState } from 'react';
import { Copy } from 'lucide-react';
import './rich-cell-viewers.css';

interface ByteaPreviewProps {
  raw: string;
  onCopy?(text: string): void;
}

export function decodePostgresBytea(raw: string): Uint8Array | null {
  if (raw.startsWith('\\x') || raw.startsWith('\\X')) {
    const hex = raw.slice(2);
    if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) return null;
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && raw[i + 1] === '\\') {
      bytes.push(0x5c);
      i += 1;
    } else if (raw[i] === '\\' && /^[0-7]{3}$/.test(raw.slice(i + 1, i + 4))) {
      bytes.push(parseInt(raw.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(raw.charCodeAt(i) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

export function detectImageMime(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  )
    return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  )
    return 'image/gif';
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return 'image/webp';
  return null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function formatHexDump(
  bytes: Uint8Array,
  limit = 1024,
): { lines: string[]; truncated: boolean } {
  const shown = bytes.subarray(0, limit);
  const lines: string[] = [];
  for (let offset = 0; offset < shown.length; offset += 16) {
    const slice = shown.subarray(offset, offset + 16);
    const addr = offset.toString(16).padStart(6, '0');
    const hex = Array.from(slice, (b) => b.toString(16).padStart(2, '0'))
      .join(' ')
      .padEnd(47, ' ');
    const ascii = Array.from(slice, (b) =>
      b >= 32 && b <= 126 ? String.fromCharCode(b) : '.',
    ).join('');
    lines.push(`${addr}  ${hex}  |${ascii}|`);
  }
  return { lines, truncated: bytes.length > limit };
}

export function ByteaPreview({ raw, onCopy }: ByteaPreviewProps) {
  const decoded = useMemo(() => decodePostgresBytea(raw), [raw]);
  const mime = useMemo(() => (decoded ? detectImageMime(decoded) : null), [decoded]);
  const [mode, setMode] = useState<'preview' | 'hex' | 'utf8'>(mime ? 'preview' : 'hex');

  if (!decoded) return null;

  const base64 = bytesToBase64(decoded);
  const dump = formatHexDump(decoded);
  const utf8Text = new TextDecoder('utf-8', { fatal: false }).decode(decoded.subarray(0, 4096));

  return (
    <div className="bytea-preview" aria-label="Binary bytea preview">
      <div className="bytea-toolbar">
        <span className="bytea-meta">
          {decoded.length.toLocaleString()} byte{decoded.length === 1 ? '' : 's'}
          {mime ? ` · ${mime}` : ''}
        </span>
        <div className="bytea-modes" role="group" aria-label="Binary view mode">
          {mime && (
            <button
              type="button"
              aria-pressed={mode === 'preview'}
              onClick={() => setMode('preview')}
            >
              Image
            </button>
          )}
          <button type="button" aria-pressed={mode === 'hex'} onClick={() => setMode('hex')}>
            Hex
          </button>
          <button type="button" aria-pressed={mode === 'utf8'} onClick={() => setMode('utf8')}>
            UTF-8
          </button>
        </div>
        {onCopy && (
          <button type="button" className="subtle-button" onClick={() => onCopy(base64)}>
            <Copy size={11} />
            Base64
          </button>
        )}
      </div>
      {mode === 'preview' && mime ? (
        <div className="bytea-image-stage">
          <img src={`data:${mime};base64,${base64}`} alt={`Binary ${mime} preview`} />
        </div>
      ) : mode === 'utf8' ? (
        <pre className="bytea-dump">{utf8Text}</pre>
      ) : (
        <>
          <pre className="bytea-dump">
            {dump.lines.length ? dump.lines.join('\n') : '(0 bytes)'}
          </pre>
          {dump.truncated && (
            <p className="bytea-truncated">
              Showing first 1,024 of {decoded.length.toLocaleString()} bytes.
            </p>
          )}
        </>
      )}
    </div>
  );
}
