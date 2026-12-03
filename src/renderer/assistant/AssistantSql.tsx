import { memo, type ReactNode } from 'react';
import { PostgreSQL } from '@codemirror/lang-sql';
import { classHighlighter, highlightTree } from '@lezer/highlight';

export const AssistantSql = memo(function AssistantSql({ sql }: { sql: string }) {
  if (sql.length > 32000) return <code>{sql}</code>;
  const tokens: ReactNode[] = [];
  let offset = 0;
  highlightTree(PostgreSQL.language.parser.parse(sql), classHighlighter, (from, to, classes) => {
    if (offset < from) tokens.push(sql.slice(offset, from));
    tokens.push(
      <span key={from} className={classes}>
        {sql.slice(from, to)}
      </span>,
    );
    offset = to;
  });
  return (
    <code>
      {tokens}
      {sql.slice(offset)}
    </code>
  );
});
