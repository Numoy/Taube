import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import {
  sqlDocumentAnalysis,
  sqlLexicalDiagnostics,
  sqlStatementNode,
} from '../../src/renderer/editor/sqlAnalysis';
import { sqlExecutionOptions } from '../../src/renderer/editor/sqlStatements';

const state = (doc: string, anchor = 0) =>
  EditorState.create({ doc, selection: { anchor }, extensions: [sql({ dialect: PostgreSQL })] });

describe('shared SQL document analysis', () => {
  it('keeps statement boundaries literal-aware and consistent with execution', () => {
    const doc =
      "SELECT 'a;b', $$); SELECT fake;$$; /* outer /* nested */ end */ SELECT ARRAY[1,2];";
    const editor = state(doc, doc.lastIndexOf('SELECT') + 8);
    const analysis = sqlDocumentAnalysis(editor);
    expect(analysis.statements).toHaveLength(2);
    expect(sqlExecutionOptions(editor).statements.map((item) => item.sql)).toEqual(
      analysis.statements.map((range) => doc.slice(range.from, range.to)),
    );
    expect(sqlStatementNode(editor, editor.selection.main.head)?.from).toBe(
      analysis.statements[1].from,
    );
    expect(analysis.diagnostics).toEqual([]);
  });
  it('shares immutable analysis and invalidates after edits', () => {
    const first = state('SELECT (1');
    expect(sqlDocumentAnalysis(first)).toBe(sqlDocumentAnalysis(first));
    const next = first.update({ changes: { from: first.doc.length, insert: ')' } }).state;
    expect(sqlDocumentAnalysis(first).diagnostics).toHaveLength(1);
    expect(sqlDocumentAnalysis(next).diagnostics).toEqual([]);
  });
  it('ignores delimiters inside quoted strings, identifiers, comments and routine bodies', () => {
    for (const doc of [
      "SELECT E'\\'(';",
      'SELECT "a""(";',
      'SELECT $body$([)]$body$;',
      'SELECT 1 -- )',
      'SELECT /* outer /* ) */ ] */ 1;',
      'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM (1); END $$;',
    ])
      expect(sqlLexicalDiagnostics(doc), doc).toEqual([]);
  });
  it('reports exact locations for incomplete literals and mismatched delimiters', () => {
    const samples: [string, number, string][] = [
      ["SELECT 'x", 7, 'string literal'],
      ['SELECT "x', 7, 'quoted identifier'],
      ['SELECT $tag$x', 7, '$tag$'],
      ['SELECT /* x', 7, 'block comment'],
      ['SELECT (1', 7, 'Unclosed'],
      ['SELECT 1)', 8, 'Unexpected'],
    ];
    for (const [doc, from, message] of samples)
      expect(sqlLexicalDiagnostics(doc)).toEqual([
        expect.objectContaining({ from, to: from + 1, message: expect.stringContaining(message) }),
      ]);
    expect(sqlLexicalDiagnostics('SELECT "🦜", (1')[0].from).toBe('SELECT "🦜", '.length);
  });
});
