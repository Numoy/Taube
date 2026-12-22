import { describe, expect, it } from 'vitest';
import {
  bytesToBase64,
  decodePostgresBytea,
  detectImageMime,
  formatHexDump,
} from '../../src/renderer/grid/ByteaPreview';
import { formatPostgresJsonPath, parseJsonSafe } from '../../src/renderer/grid/JsonTreeViewer';

describe('JSONB tree and bytea rich cell viewer helpers', () => {
  it('parses JSON safely and formats PostgreSQL JSON extraction paths', () => {
    expect(parseJsonSafe('{"a":[1,2]}')).toEqual({ ok: true, value: { a: [1, 2] } });
    expect(parseJsonSafe('{broken')).toEqual({ ok: false });
    expect(formatPostgresJsonPath([])).toBe('$');
    expect(formatPostgresJsonPath(['items', 0, "o'brien"])).toBe("->'items'->0->>'o''brien'");
  });

  it('decodes hex and escaped bytea, detects image signatures, and formats hex dumps', () => {
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const hex = `\\x${Array.from(pngHeader, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    const decoded = decodePostgresBytea(hex)!;
    expect(Array.from(decoded)).toEqual(Array.from(pngHeader));
    expect(detectImageMime(decoded)).toBe('image/png');
    expect(bytesToBase64(decoded)).toBe('iVBORw0KGgo=');

    expect(detectImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectImageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe('image/gif');
    expect(
      detectImageMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
    ).toBe('image/webp');
    expect(detectImageMime(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(decodePostgresBytea('\\xzz')).toBeNull();

    const escaped = decodePostgresBytea('A\\000\\\\B')!;
    expect(Array.from(escaped)).toEqual([65, 0, 92, 66]);

    const dump = formatHexDump(new Uint8Array(32).fill(0x41), 16);
    expect(dump.truncated).toBe(true);
    expect(dump.lines).toHaveLength(1);
    expect(dump.lines[0]).toContain('|AAAAAAAAAAAAAAAA|');
  });
});
