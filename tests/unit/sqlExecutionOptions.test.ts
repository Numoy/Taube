import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import { sqlExecutionOptions } from '../../src/renderer/editor/sqlStatements';

function state(doc: string, anchor: number, head = anchor) {
  return EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [sql({ dialect: PostgreSQL })],
  });
}
function choices(doc: string, ...executions: { sql: string; offset: number }[]) {
  return [...executions, { sql: doc, offset: 0 }];
}

describe('SQL execution choices', () => {
  it('offers nested query and enclosing statement from smallest to largest without unrelated statements', () => {
    const doc = 'SELECT * FROM (SELECT 1 AS a) t;\nSELECT 99;';
    const offset = doc.indexOf('SELECT 1');
    const options = sqlExecutionOptions(state(doc, offset + 8));
    expect(options.candidates).toEqual(
      choices(
        doc,
        { sql: 'SELECT 1 AS a', offset },
        { sql: 'SELECT * FROM (SELECT 1 AS a) t;', offset: 0 },
      ),
    );
    expect(options.statements).toHaveLength(2);
    expect(options.script).toEqual({ sql: doc, offset: 0 });
  });
  it('preserves exact selected fragments and UTF-16 offsets rather than expanding selection', () => {
    const doc = "SELECT '🦆';\n  SELECT 'ü';\nSELECT 3;";
    const offset = doc.indexOf('  SELECT');
    const selected = "  SELECT 'ü';\n";
    const options = sqlExecutionOptions(state(doc, offset + selected.length, offset));
    expect(options.selection).toEqual({ sql: selected, offset });
    expect(options.candidates).toEqual([{ sql: selected, offset }]);
  });
  it('offers a single CTE subquery and its complete enclosing WITH statement', () => {
    const doc = 'WITH a AS (SELECT 1) SELECT * FROM a;';
    expect(sqlExecutionOptions(state(doc, doc.indexOf('SELECT 1') + 8)).candidates).toEqual([
      { sql: 'SELECT 1', offset: doc.indexOf('SELECT 1') },
      { sql: doc, offset: 0 },
    ]);
  });
  it('offers a VALUES result expression without its row constructors or relation alias', () => {
    const expression = "VALUES (1, '🦆;'), (2, 'second')";
    const statement = `SELECT * FROM ( /* values */ ${expression} ) AS rows(id, label);`;
    const doc = statement + '\nSELECT 99;';
    const offset = doc.indexOf('VALUES');
    for (const caret of [offset + 3, doc.indexOf('🦆'), doc.indexOf('second')]) {
      const options = sqlExecutionOptions(state(doc, caret));
      expect(options.candidates).toEqual(
        choices(doc, { sql: expression, offset }, { sql: statement, offset: 0 }),
      );
      expect(options.current).toEqual({ sql: statement, offset: 0 });
    }
  });
  it('orders nested VALUES, SELECT and enclosing CTE choices while preserving the outer default', () => {
    const expression = 'VALUES (1), (2)';
    const query = `SELECT id FROM (${expression}) AS rows(id)`;
    const doc = `WITH ids AS (${query}) SELECT * FROM ids;`;
    const options = sqlExecutionOptions(state(doc, doc.indexOf('(2)') + 1));
    expect(options.candidates).toEqual([
      { sql: expression, offset: doc.indexOf('VALUES') },
      { sql: query, offset: doc.indexOf('SELECT') },
      { sql: doc, offset: 0 },
    ]);
    expect(options.current).toEqual({ sql: doc, offset: 0 });
  });
  it('retains completed nested choices when a different statement has an unfinished parenthesis', () => {
    const statement = 'SELECT * FROM (VALUES (1), (2)) AS rows(id);';
    const doc = statement + '\nSELECT (';
    const options = sqlExecutionOptions(state(doc, doc.indexOf('(2)') + 1));
    expect(options.candidates).toEqual(
      choices(
        doc,
        { sql: 'VALUES (1), (2)', offset: doc.indexOf('VALUES') },
        { sql: statement, offset: 0 },
      ),
    );
    expect(options.current).toEqual({ sql: statement, offset: 0 });
  });
  it('preserves a selected VALUES row fragment instead of expanding it to its query', () => {
    const doc = "SELECT * FROM (VALUES (1, '🦆'), (2, 'second')) AS rows(id, label);";
    const offset = doc.indexOf("(2, 'second')");
    const selected = "(2, 'second')";
    const options = sqlExecutionOptions(state(doc, offset + selected.length, offset));
    expect(options.selection).toEqual({ sql: selected, offset });
    expect(options.candidates).toEqual([{ sql: selected, offset }]);
  });
  it('does not mistake parentheses in functions and SQL strings for executable subqueries', () => {
    const doc = "SELECT coalesce((1 + 2), length('(SELECT 99)'));";
    expect(sqlExecutionOptions(state(doc, doc.indexOf('1 + 2') + 2)).candidates).toEqual([
      { sql: doc, offset: 0 },
    ]);
    expect(sqlExecutionOptions(state(doc, doc.indexOf('SELECT 99') + 3)).candidates).toEqual([
      { sql: doc, offset: 0 },
    ]);
  });
  it('keeps function bodies and quoted semicolons together in explicit statement choices', () => {
    const body = "DO $body$ BEGIN PERFORM ';'; PERFORM 2; END $body$;";
    const doc = body + '\nSELECT 2;';
    expect(sqlExecutionOptions(state(doc, doc.indexOf('PERFORM') + 8)).statements).toEqual([
      { sql: body, offset: 0 },
      { sql: 'SELECT 2;', offset: body.length + 1 },
    ]);
  });
  it('offers nothing by default from blank lines, while still exposing explicit script choices', () => {
    const doc = 'SELECT 1;\n\n SELECT 2;';
    const options = sqlExecutionOptions(state(doc, 10));
    expect(options.candidates).toEqual([]);
    expect(options.statements).toHaveLength(2);
    expect(options.script.sql).toBe(doc);
    expect(sqlExecutionOptions(state(doc, doc.length)).candidates).toEqual(
      choices(doc, { sql: 'SELECT 2;', offset: 12 }),
    );
  });
  it('uses the primary caret rather than executing every multi-caret statement', () => {
    const doc = 'SELECT 1;\nSELECT 2;';
    const editor = EditorState.create({
      doc,
      selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(12)], 1),
      extensions: [EditorState.allowMultipleSelections.of(true), sql({ dialect: PostgreSQL })],
    });
    expect(sqlExecutionOptions(editor).candidates).toEqual(
      choices(doc, { sql: 'SELECT 2;', offset: 10 }),
    );
  });
  it('normalizes leading indentation and trailing same-line whitespace without crossing blank lines', () => {
    const doc = '  SELECT 1;   SELECT 2;  \n\n  SELECT 3;';
    for (const caret of [0, 1, 11, 12, 13])
      expect(sqlExecutionOptions(state(doc, caret)).candidates).toEqual(
        choices(doc, { sql: 'SELECT 1;', offset: 2 }),
      );
    for (const caret of [14, 23, 24])
      expect(sqlExecutionOptions(state(doc, caret)).candidates).toEqual(
        choices(doc, { sql: 'SELECT 2;', offset: 14 }),
      );
    expect(sqlExecutionOptions(state(doc, 26)).candidates).toEqual([]);
    expect(sqlExecutionOptions(state(doc, 27)).candidates).toEqual(
      choices(doc, { sql: 'SELECT 3;', offset: 29 }),
    );
  });
  it('keeps exact comment and whitespace selections independent from caret statement normalization', () => {
    const doc = 'SELECT 1;\n-- selected comment\n  ';
    for (const [from, to] of [
      [10, 29],
      [29, 31],
    ]) {
      const options = sqlExecutionOptions(state(doc, to, from));
      expect(options.selection).toEqual({ sql: doc.slice(from, to), offset: from });
      expect(options.candidates).toEqual([options.selection]);
    }
    expect(sqlExecutionOptions(state(doc, doc.length)).candidates).toEqual([]);
  });
  it('retains a containing multiline statement from an empty line inside its range', () => {
    const doc = 'SELECT\n\n  1;\n\nSELECT 2;';
    expect(sqlExecutionOptions(state(doc, 7)).candidates).toEqual(
      choices(doc, { sql: 'SELECT\n\n  1;', offset: 0 }),
    );
    expect(sqlExecutionOptions(state(doc, 13)).candidates).toEqual([]);
  });
  it('associates EOF immediately after a newline with the preceding line but not after a second blank line', () => {
    const doc = 'SELECT 1;\n';
    expect(sqlExecutionOptions(state(doc, doc.length)).candidates).toEqual([
      { sql: 'SELECT 1;', offset: 0 },
    ]);
    expect(sqlExecutionOptions(state(doc + '\n', doc.length + 1)).candidates).toEqual([]);
  });
});
