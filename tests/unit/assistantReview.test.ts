import { describe, expect, it } from 'vitest';
import {
  applyAssistantChanges,
  assistantChanges,
  redactAssistantError,
} from '../../src/renderer/assistant/assistantReview';

describe('assistant change review', () => {
  it('accepts independent line changes without replacing untouched SQL', () => {
    const before = 'SELECT id, name\nFROM customers\nWHERE active = true\nORDER BY id;\n';
    const after =
      'SELECT id, display_name\nFROM customers\nWHERE active = true\nORDER BY display_name;\n';
    const changes = assistantChanges(before, after);
    expect(changes).toHaveLength(2);
    expect(
      applyAssistantChanges(before, changes, new Set(changes.map((change) => change.id))),
    ).toBe(after);
    expect(applyAssistantChanges(before, changes, new Set([changes[0].id]))).toBe(
      'SELECT id, display_name\nFROM customers\nWHERE active = true\nORDER BY id;\n',
    );
    expect(applyAssistantChanges(before, changes, new Set())).toBe(before);
  });

  it('preserves insertion, deletion, CRLF, final newlines and Unicode exactly', () => {
    for (const [before, after] of [
      ['', 'SELECT 1;\n'],
      ['SELECT 1;', ''],
      ['SELECT 1;\n', 'SELECT 1;'],
      ['-- 🐦\r\nSELECT 1;\r\n', '-- 🐦\r\nSELECT 2;\r\n'],
      ['a\nb\nc\n', 'start\na\nb\nend\n'],
      ['a\na\nb\n', 'a\nb\na\n'],
    ]) {
      const changes = assistantChanges(before, after);
      expect(
        applyAssistantChanges(before, changes, new Set(changes.map((change) => change.id))),
      ).toBe(after);
      expect(applyAssistantChanges(before, changes, new Set())).toBe(before);
    }
  });

  it('rejects stale or overlapping change ranges before touching a draft', () => {
    const changes = assistantChanges('SELECT id;', 'SELECT name;');
    const selected = new Set(changes.map((change) => change.id));
    expect(() => applyAssistantChanges('SELECT id, name;', changes, selected)).toThrow(
      /SQL changed/,
    );
    expect(() => applyAssistantChanges('SELECT id;', [...changes, ...changes], selected)).toThrow(
      /SQL changed/,
    );
    expect(() =>
      applyAssistantChanges('SELECT id;', [{ ...changes[0], from: -1 }], selected),
    ).toThrow(/SQL changed/);
  });

  it('bounds expensive comparisons while preserving an exact large replacement', () => {
    const before =
      '-- same\n' + Array.from({ length: 1000 }, (_, i) => `old ${i}\n`).join('') + '-- same end\n';
    const after =
      '-- same\n' + Array.from({ length: 1000 }, (_, i) => `new ${i}\n`).join('') + '-- same end\n';
    const changes = assistantChanges(before, after);
    expect(changes).toHaveLength(1);
    expect(changes[0].firstLine).toBe(2);
    expect(applyAssistantChanges(before, changes, new Set(['change-0']))).toBe(after);
    expect(assistantChanges(before, before)).toEqual([]);
  });

  it('omits sensitive diagnostics while retaining SQLSTATE and useful error wording', () => {
    const text = redactAssistantError({
      code: '22P02',
      message:
        'invalid input syntax for type integer: "private value"; password=hidden token="another" postgres://user:password@example.com/db',
      detail: 'Failing row contains a secret',
      hint: 'Potentially sensitive detail',
    });
    expect(text).toContain('SQLSTATE 22P02');
    expect(text).toContain('invalid input syntax for type integer');
    for (const secret of [
      'private value',
      'hidden',
      'another',
      'user:',
      'password@',
      'Failing row',
      'Potentially sensitive',
    ])
      expect(text).not.toContain(secret);
    expect(redactAssistantError(null)).toBeNull();
    expect(redactAssistantError({ code: 'secret code', message: 'x\0y' })).toBe('xy');
  });
});
