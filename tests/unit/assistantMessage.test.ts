import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AssistantMessage } from '../../src/renderer/assistant/AssistantMessage';
import type { TableInfo } from '../../src/shared/types';

function render(text: string) {
  return renderToStaticMarkup(createElement(AssistantMessage, { text }));
}

describe('AI reply presentation', () => {
  it('links exact catalog references in prose and code while keeping ambiguous and unknown names inert', () => {
    const column = (name: string) => ({
      name,
      dataType: 'text',
      nullable: false,
      primaryKey: false,
    });
    const tables: TableInfo[] = [
      {
        schema: 'public',
        name: 'User',
        kind: 'table',
        columns: [column('id'), column('generalRank'), column('field."A"')],
      },
      { schema: 'sales', name: 'User', kind: 'view', columns: [column('id')] },
    ];
    const renderReferences = (text: string, complete: boolean) =>
      renderToStaticMarkup(
        createElement(AssistantMessage, { text, tables, complete, onReveal() {} }),
      );
    const full = renderReferences(
      '**public."User"."generalRank"** or `generalRank`. Also `id`, `User.id`, `imaginary` and `public."User"."field.""A"""`.',
      true,
    );
    expect(full.match(/<button\b/g)).toHaveLength(3);
    expect(full.match(/Go to public\.&quot;User&quot;\.&quot;generalRank&quot;/g)).toHaveLength(4);
    expect(full).toContain('<code>id</code>');
    expect(full).toContain('<code>User.id</code>');
    expect(full).toContain('<code>imaginary</code>');
    const partial = renderReferences(
      'Use `generalRank` on public."User". See https://public.User or `SELECT public."User"."generalRank"`.',
      false,
    );
    expect(partial.match(/<button\b/g)).toHaveLength(1);
    expect(partial).toContain('<code>generalRank</code>');
    const escaped = renderReferences(
      'The threshold used `\\"public\\".\\"User\\".\\"generalRank\\"`.',
      false,
    );
    expect(escaped).toContain('Go to public.&quot;User&quot;.&quot;generalRank&quot;');
  });
  it('separates prose, query identifiers and ordered reasoning steps', () => {
    const output = render(
      '### Rank change\nCompare `previous_rank` with **current rank**.\n\n3. Join snapshots\n   using the user ID.\n4. Filter changes.\n- Keep ties.',
    );
    expect(output).toContain('<h4>Rank change</h4>');
    expect(output).toContain(
      '<p>Compare <code>previous_rank</code> with <strong>current rank</strong>.</p>',
    );
    expect(output).toContain(
      '<ol start="3"><li>Join snapshots\nusing the user ID.</li><li>Filter changes.</li></ol>',
    );
    expect(output).toContain('<ul><li>Keep ties.</li></ul>');
  });

  it('preserves whitespace and SQL characters as a fence streams and closes', () => {
    const sql = "SELECT\n  '**unchanged**', '<header>'\nFROM foo;";
    const expected = 'SELECT\n  &#x27;**unchanged**&#x27;, &#x27;&lt;header&gt;&#x27;\nFROM foo;';
    expect(render('```sql\n' + sql)).toContain('<pre><code>' + expected + '</code></pre>');
    expect(render('```sql\r\n' + sql + '\n```\n\nReady')).toContain(
      '<pre><code>' + expected + '\n</code></pre>\n\n<p>Ready</p>',
    );
    expect(render('~~~~sql\n~~~\n````\n~~~~')).toContain('<pre><code>~~~\n````\n</code></pre>');
  });

  it('keeps markup, links, image URLs and incomplete inline code inert', () => {
    const output = render(
      '<img src="https://example.invalid/x">\n![remote](https://example.invalid/pixel)\n[click](javascript:example())\n`unterminated',
    );
    expect(output).not.toMatch(/<(img|a|script|iframe)\b/);
    expect(output).toContain('&lt;img src=&quot;https://example.invalid/x&quot;&gt;');
    expect(output).toContain('![remote](https://example.invalid/pixel)');
    expect(output).toContain('`unterminated');
  });
});
