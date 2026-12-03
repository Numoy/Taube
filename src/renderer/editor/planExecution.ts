import { EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import { syntaxTree } from '@codemirror/language';
import { sqlOutline } from './sqlStatements';

export function planSql(statement: string, analyze = false): string {
  const state = EditorState.create({ doc: statement, extensions: [sql({ dialect: PostgreSQL })] });
  if (sqlOutline(state).length !== 1)
    throw new Error(
      'Explain requires one SQL statement. Select one statement or place the cursor inside it.',
    );
  let firstKeyword = '';
  syntaxTree(state).iterate({
    enter: (node) => {
      if (!firstKeyword && node.name === 'Keyword')
        firstKeyword = state.sliceDoc(node.from, node.to).toUpperCase();
    },
  });
  if (firstKeyword === 'EXPLAIN')
    throw new Error(
      'Select the underlying SQL statement to explain. Existing EXPLAIN statements are not executed by this action.',
    );
  if (
    ![
      'SELECT',
      'WITH',
      'VALUES',
      'TABLE',
      'INSERT',
      'UPDATE',
      'DELETE',
      'MERGE',
      'EXECUTE',
    ].includes(firstKeyword)
  )
    throw new Error('Choose a query or data modification statement to explain.');
  return `EXPLAIN (${analyze ? 'ANALYZE, BUFFERS, ' : ''}FORMAT JSON) ${statement}`;
}
