import { describe, expect, it } from 'vitest';
import { EditorState, type Transaction } from '@codemirror/state';
import { history, redo, undo } from '@codemirror/commands';
import { formatSql, sqlFormatTransaction } from '../../src/renderer/editor/sqlFormatting';

describe('PostgreSQL formatting', () => {
  it('formats PostgreSQL clauses while preserving parameter placeholders', () => {
    const formatted = formatSql('select id,name from public.users where id=$1 order by name;');
    expect(formatted).toBe(
      'SELECT\n  id,\n  name\nFROM\n  public.users\nWHERE\n  id = $1\nORDER BY\n  name;',
    );
  });
  it('preserves quoted identifiers, escaped literals, comments, and dollar bodies', () => {
    const literal = `'a;''b'`;
    const escape = `E'line\\nquote\\''`;
    const body = `$body$ BEGIN\n PERFORM 'a;';\nEND; $body$`;
    const doc = `select ${literal},${escape},"Odd Name" from "User";\n-- keep this comment\ncreate function f() returns void language plpgsql as ${body};`;
    const formatted = formatSql(doc);
    for (const preserved of [literal, escape, '"Odd Name"', '"User"', '-- keep this comment', body])
      expect(formatted).toContain(preserved);
  });
  it('formats only the selected SQL and retains the reversed selection boundary', () => {
    const prefix = '-- unchanged\n';
    const selected = 'select id from public.users;';
    const suffix = '\nselect untouched;';
    const state = EditorState.create({
      doc: prefix + selected + suffix,
      selection: { anchor: prefix.length + selected.length, head: prefix.length },
    });
    const spec = sqlFormatTransaction(state);
    expect(spec).not.toBeNull();
    const transaction = state.update(spec!);
    const formatted = formatSql(selected);
    expect(transaction.state.doc.toString()).toBe(prefix + formatted + suffix);
    expect(transaction.state.selection.main.anchor).toBe(prefix.length + formatted.length);
    expect(transaction.state.selection.main.head).toBe(prefix.length);
  });
  it('keeps formatting in one undo step and allows redo', () => {
    const original = 'select id from users;';
    let state = EditorState.create({ doc: original, extensions: [history()] });
    state = state.update(sqlFormatTransaction(state)!).state;
    const formatted = state.doc.toString();
    const target = {
      get state() {
        return state;
      },
      dispatch: (transaction: Transaction) => {
        state = transaction.state;
      },
    };
    expect(undo(target)).toBe(true);
    expect(state.doc.toString()).toBe(original);
    expect(redo(target)).toBe(true);
    expect(state.doc.toString()).toBe(formatted);
  });
  it('reports unsupported or unfinished syntax before constructing an editor change', () => {
    const state = EditorState.create({ doc: 'select (' });
    expect(() => sqlFormatTransaction(state)).toThrow(/Parse error/);
    expect(state.doc.toString()).toBe('select (');
    expect(() => formatSql("select 'unterminated")).toThrow(/Parse error/);
  });
  it('leaves blank input and already formatted SQL unchanged', () => {
    expect(formatSql(' \n\t')).toBe(' \n\t');
    expect(sqlFormatTransaction(EditorState.create({ doc: formatSql('select 1;') }))).toBeNull();
  });
});
