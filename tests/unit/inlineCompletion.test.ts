import { EditorSelection, EditorState, Transaction } from '@codemirror/state';
import { sql, PostgreSQL } from '@codemirror/lang-sql';
import { describe, expect, it } from 'vitest';
import {
  inlineContextAllowed,
  inlineTypingTransaction,
  normalizeInlineSuggestion,
} from '../../src/renderer/editor/inlineCompletion';

function state(document: string, caret = document.length) {
  return EditorState.create({
    doc: document,
    selection: { anchor: caret },
    extensions: [sql({ dialect: PostgreSQL }), EditorState.allowMultipleSelections.of(true)],
  });
}

describe('inline SQL candidates', () => {
  it('retains insertion whitespace and removes an existing closing suffix once', () => {
    expect(normalizeInlineSuggestion(' WHERE id = 1;', 'SELECT * FROM customers;', 23)).toBe(
      ' WHERE id = 1',
    );
    expect(
      normalizeInlineSuggestion('id)\nFROM customers;', 'SELECT count()\nFROM customers;', 13),
    ).toBe('id');
    expect(normalizeInlineSuggestion('\nFROM customers', 'SELECT id', 9)).toBe('\nFROM customers');
  });

  it('rejects prose, echoed SQL, control bytes, whitespace, and oversized output', () => {
    for (const text of [
      '```sql\nFROM customers\n```',
      'Here is the SQL',
      'Sure, here it is',
      '\u0000FROM customers',
      ' \n ',
      'x'.repeat(1201),
      Array(14).fill('x').join('\n'),
      'SELECT id FROM customers',
    ])
      expect(normalizeInlineSuggestion(text, 'SELECT id', 9)).toBeNull();
    expect(normalizeInlineSuggestion(';', 'SELECT 1;', 8)).toBeNull();
    expect(normalizeInlineSuggestion(null, 'SELECT 1', 8)).toBeNull();
  });
});

describe('automatic inline triggering', () => {
  it('accepts ordinary typing and a directly inserted newline', () => {
    const original = state('SELECT');
    expect(
      inlineTypingTransaction(
        original.update({ changes: { from: 6, insert: ' ' }, userEvent: 'input.type' }),
      ),
    ).toBe(true);
    expect(
      inlineTypingTransaction(
        original.update({ changes: { from: 6, insert: '\n  ' }, userEvent: 'input' }),
      ),
    ).toBe(true);
  });

  it('does not infer user typing from paste, composition, acceptance, undo, or programmatic changes', () => {
    const original = state('SELECT');
    for (const event of [
      'input.paste',
      'input.type.compose',
      'input.complete',
      'input.complete.ai',
      'undo',
      'redo',
      'input.drop',
      undefined,
    ])
      expect(
        inlineTypingTransaction(
          original.update({
            changes: { from: 6, insert: ' id' },
            ...(event ? { annotations: Transaction.userEvent.of(event) } : {}),
          }),
        ),
      ).toBe(false);
    expect(
      inlineTypingTransaction(
        original.update({ changes: { from: 6, insert: '\t' }, userEvent: 'input' }),
      ),
    ).toBe(false);
    const selected = original.update({ selection: { anchor: 0, head: 6 } }).state;
    expect(
      inlineTypingTransaction(
        selected.update({ changes: { from: 0, to: 6, insert: 'UPDATE' }, userEvent: 'input.type' }),
      ),
    ).toBe(false);
  });

  it('waits for useful SQL outside literals, identifiers and comments', () => {
    expect(inlineContextAllowed(state('SELECT '))).toBe(true);
    expect(inlineContextAllowed(state('-- Show all customers\n'))).toBe(true);
    for (const text of [
      'S',
      "SELECT 'secret",
      "SELECT 'secret'",
      'SELECT "Customer',
      'SELECT 1 -- note',
      'SELECT /* note',
    ])
      expect(inlineContextAllowed(state(text))).toBe(false);
    const selected = state('SELECT id').update({ selection: { anchor: 7, head: 9 } }).state;
    expect(inlineContextAllowed(selected)).toBe(false);
    const multiple = state('SELECT id').update({
      selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(9)]),
    }).state;
    expect(inlineContextAllowed(multiple)).toBe(false);
  });
});
