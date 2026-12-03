import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import {
  describeRunAction,
  runTargetHint,
  sqlExecution,
  sqlExecutionErrorPosition,
  sqlExecutionOptions,
} from '../../src/renderer/editor/sqlStatements';

function state(doc: string, anchor = 0, head = anchor, parser = true) {
  return EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: parser ? [sql({ dialect: PostgreSQL })] : [],
  });
}

describe('SQL execution scope', () => {
  it('describes a nested execution choice and keeps the outer statement available while the parser loads', () => {
    const outer = 'SELECT *\nFROM (SELECT 1 AS id) birds;';
    const cursor = outer.indexOf('AS id');
    const parsed = state(outer, cursor);
    const hint = runTargetHint(parsed);
    expect(describeRunAction(hint, false, 'ask')).toMatchObject({
      label: 'Choose SQL…',
      runnable: true,
    });
    expect(describeRunAction(hint, false, 'statement')).toMatchObject({
      label: 'Run statement',
      lines: 'L1–2',
    });

    const plain = sqlExecutionOptions(state(outer, cursor, cursor, false));
    expect(plain.current).toEqual({ sql: outer, offset: 0 });
    expect(plain.candidates).toEqual([plain.current]);
    expect(describeRunAction(runTargetHint(state('SELECT 1;')), false, 'ask')).toMatchObject({
      label: 'Run statement',
      lines: 'L1',
    });
  });
  it('shows the same chooser and statement bounds used by the execution shortcut', () => {
    const nested = 'SELECT *\nFROM (SELECT id FROM customers) c;';
    for (const value of [
      state(nested, nested.indexOf('id')),
      state(nested),
      state('SELECT 1; SELECT 2;', 13),
      state(nested, 0, 9),
    ]) {
      const options = sqlExecutionOptions(value);
      const hint = runTargetHint(value)!;
      expect(hint.choose).toBe(options.candidates.length > 1);
      expect(hint.excerpt).toBe(options.current.sql.trim().replace(/\s+/g, ' '));
      expect(hint.firstLine).toBe(value.doc.lineAt(options.current.offset).number);
      expect(hint.lastLine).toBe(
        value.doc.lineAt(options.current.offset + options.current.sql.length - 1).number,
      );
    }
    expect(runTargetHint(state('SELECT 1;\n\nSELECT 2;', 10))).toBeNull();
  });
  it('runs the statement at the cursor and preserves its document offset', () => {
    const doc = 'SELECT 1;\n\nSELECT 2;\nSELECT 3;';
    const offset = doc.indexOf('SELECT 2');
    expect(sqlExecution(state(doc, offset + 4))).toEqual({ sql: 'SELECT 2;', offset });
  });
  it('distinguishes blank carets, blank selections and a pending hint after typing', () => {
    const doc = 'SELECT 1;\n\n   SELECT 2;';
    const caret = runTargetHint(state(doc, 10));
    const whitespace = runTargetHint(state(doc, 11, 14));
    expect(caret).toBeNull();
    expect(whitespace).toBeNull();
    for (const behavior of ['ask', 'statement'] as const) {
      expect(describeRunAction(caret, false, behavior)).toMatchObject({
        label: 'No statement',
        runnable: false,
      });
      expect(describeRunAction(undefined, false, behavior).runnable).toBe(true);
    }
    expect(describeRunAction(caret, false, 'script')).toMatchObject({
      label: 'Run script',
      runnable: true,
    });
    for (const behavior of ['ask', 'statement', 'script'] as const) {
      expect(describeRunAction(whitespace, true, behavior)).toMatchObject({
        label: 'No SQL selected',
        runnable: false,
      });
    }
  });
  it('finds selected SQL beyond a long whitespace prefix without changing execution offsets', () => {
    const doc = ' '.repeat(160) + '\n  SELECT 2;';
    const selected = state(doc, doc.length, 0);
    const hint = runTargetHint(selected);
    expect(hint).toMatchObject({ firstLine: 1, lastLine: 2, excerpt: 'SELECT 2;', choose: false });
    expect(describeRunAction(hint, true, 'script')).toMatchObject({
      label: 'Run selection',
      runnable: true,
    });
    expect(sqlExecution(selected)).toEqual({ sql: doc, offset: 0 });
  });
  it('runs an exact selection with UTF-16 document offsets', () => {
    const doc = "SELECT '🦆';\n SELECT 'ü';\nSELECT 3;";
    const offset = doc.indexOf("SELECT 'ü'");
    expect(sqlExecution(state(doc, offset + 11, offset))).toEqual({ sql: "SELECT 'ü';", offset });
    expect(sqlExecution(state(doc, offset - 1, offset))).toEqual({ sql: ' ', offset: offset - 1 });
  });
  it('runs the entire script explicitly even when text is selected', () => {
    const doc = 'SELECT 1;\nSELECT 2;';
    expect(sqlExecution(state(doc, 0, 3), 'all')).toEqual({ sql: doc, offset: 0 });
  });
  it('selects the preceding statement on its semicolon and the next statement after it', () => {
    const doc = 'SELECT 1;SELECT 2;';
    expect(sqlExecution(state(doc, 8))).toEqual({ sql: 'SELECT 1;', offset: 0 });
    expect(sqlExecution(state(doc, 9))).toEqual({ sql: 'SELECT 2;', offset: 9 });
    expect(sqlExecution(state(doc, doc.length))).toEqual({ sql: 'SELECT 2;', offset: 9 });
  });
  it('does not move across blank lines but associates indentation with SQL on the same line', () => {
    const doc = 'SELECT 1;\n ; ; \n SELECT 2;';
    const offset = doc.indexOf('SELECT 2');
    expect(sqlExecution(state(doc, 10))).toEqual({ sql: '', offset: 0 });
    expect(sqlExecution(state(doc, offset - 1))).toEqual({ sql: 'SELECT 2;', offset });
  });
  it('keeps DO and function bodies containing dollar-quoted semicolons together', () => {
    const bodies = [
      "DO $$ BEGIN PERFORM ';'; PERFORM 2; END $$;",
      'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $body$ BEGIN PERFORM 1; END; $body$;',
      'DO $über$ BEGIN PERFORM 1; END; $über$;',
    ];
    for (const body of bodies) {
      const doc = body + '\nSELECT 2;';
      expect(sqlExecution(state(doc, doc.indexOf('PERFORM') + 8))).toEqual({
        sql: body,
        offset: 0,
      });
      expect(sqlExecution(state(doc, doc.length))).toEqual({
        sql: 'SELECT 2;',
        offset: body.length + 1,
      });
    }
  });
  it('keeps semicolons inside quoted strings, escaped strings, identifiers, and nested comments', () => {
    const statement = `SELECT 'a;''b', E'escape\\';value', "a;""b" /* outer /* nested; */ still; */;`;
    const doc = statement + '\nSELECT 2;';
    expect(sqlExecution(state(doc, doc.indexOf('nested')))).toEqual({ sql: statement, offset: 0 });
  });
  it('keeps SQL-standard BEGIN ATOMIC function bodies and CASE expressions together', () => {
    const body =
      'CREATE FUNCTION f() RETURNS integer LANGUAGE SQL BEGIN /* body */ ATOMIC SELECT CASE WHEN true THEN 1 ELSE 2 END; SELECT 3; END;';
    const doc = body + '\nSELECT 4;';
    expect(sqlExecution(state(doc, doc.indexOf('SELECT 3')))).toEqual({ sql: body, offset: 0 });
    expect(sqlExecution(state(doc, doc.length))).toEqual({
      sql: 'SELECT 4;',
      offset: body.length + 1,
    });
  });
  it('returns no query for comments, empty statements, and whitespace alone', () => {
    for (const doc of ['', ' \n\t', '; ; ;', '-- comment;\n/* nested /* ; */ ; */ ;']) {
      expect(sqlExecution(state(doc, doc.length))).toEqual({ sql: '', offset: 0 });
    }
  });
  it('does not select an earlier statement from a separate trailing comment or whitespace line', () => {
    const doc = 'SELECT 1;\n-- trailing comment;\n  ';
    expect(sqlExecution(state(doc, doc.length))).toEqual({ sql: '', offset: 0 });
  });
  it('preserves an unfinished dollar string for database error reporting', () => {
    const doc = 'DO $body$ BEGIN PERFORM 1; PERFORM 2;';
    expect(sqlExecution(state(doc, doc.length))).toEqual({ sql: doc, offset: 0 });
  });
  it('uses literal-aware statement boundaries if the language parser is unavailable', () => {
    const statement = `DO $x$ BEGIN PERFORM 'a;'; END; $x$;`;
    const doc =
      statement + `\n SELECT 'a;''b', E'escape\\';value', "a;""b" /* a /* ; */ ; */;\nSELECT 3;`;
    expect(sqlExecution(state(doc, 12, 12, false))).toEqual({ sql: statement, offset: 0 });
    const secondOffset = doc.indexOf('SELECT');
    expect(sqlExecution(state(doc, secondOffset + 12, secondOffset + 12, false)).offset).toBe(
      secondOffset,
    );
    expect(sqlExecution(state(doc, doc.length, doc.length, false))).toEqual({
      sql: 'SELECT 3;',
      offset: doc.lastIndexOf('SELECT'),
    });
  });
});

describe('SQL execution error positions', () => {
  it('maps PostgreSQL Unicode character positions into the exact selected UTF-16 document range', () => {
    const sql = "SELECT '🦆🦜', broken;";
    const doc = "SELECT '🦉';\n  " + sql + '\nSELECT 3;';
    const execution = { sql, offset: doc.indexOf('SELECT', 1) };
    const position = Array.from(sql.slice(0, sql.indexOf('broken'))).length + 1;
    expect(sqlExecutionErrorPosition(doc, execution, position)).toBe(doc.indexOf('broken'));
    expect(sqlExecutionErrorPosition(doc, execution, 1)).toBe(execution.offset);
    expect(sqlExecutionErrorPosition(doc, execution, Array.from(sql).length + 1)).toBe(
      execution.offset + sql.length,
    );
  });
  it('ignores stale executed text and malformed server positions rather than moving to unrelated SQL', () => {
    const execution = { sql: 'SELECT broken;', offset: 10 };
    const doc = 'SELECT 1;\n' + execution.sql;
    expect(sqlExecutionErrorPosition(doc.replace('broken', 'changed'), execution, 8)).toBeNull();
    expect(sqlExecutionErrorPosition(' ' + doc, execution, 8)).toBeNull();
    for (const position of [0, -1, 1.5, NaN, Infinity, 100])
      expect(sqlExecutionErrorPosition(doc, execution, position)).toBeNull();
    expect(sqlExecutionErrorPosition(doc + '\nSELECT 2;', execution, 8)).toBe(
      doc.indexOf('broken'),
    );
  });
});
