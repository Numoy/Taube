import { describe, expect, it } from 'vitest';
import {
  appendAssistantTurn,
  prepareAssistantConversation,
  assistantResponseProse,
  emptyAssistantConversation,
  updateAssistantTurn,
  type AssistantConversationTurn,
} from '../../src/renderer/assistant/assistantConversation';

const turn = (
  id: string,
  state: AssistantConversationTurn<string>['state'] = 'complete',
): AssistantConversationTurn<string> => ({
  id,
  prompt: `Question ${id}`,
  text: `Answer ${id}`,
  state,
  attachedError: false,
  attachedPlan: false,
  context: {
    scopeKey: 'project/source/schema/tab',
    projectName: 'Fixture',
    sourceName: 'Local fixture',
    documentName: 'Query.sql',
    target: id,
    request: {
      currentSql: 'SELECT 1;',
      selectedSql: false,
      tables: [],
      foreignKeys: [],
      searchPath: ['public'],
      connectionId: null,
    },
    errorContext: null,
    planContext: null,
  },
  response: {
    text: `Answer ${id}`,
    sql: null,
    validated: false,
    validationError: null,
    elapsedMs: 10,
    contextTables: [],
    schemaInspected: false,
    catalogTableCount: null,
  },
});

const scopeKey = 'project/source/schema/tab';
const assistantConversationMessages = (
  turns: AssistantConversationTurn<string>[],
  prompt: string,
) => prepareAssistantConversation(turns, prompt, scopeKey).messages;

describe('AI conversation request ownership', () => {
  it('uses only identities from the last included inspected turn in this console', () => {
    const inspected = turn('inspected');
    inspected.response!.schemaInspected = true;
    inspected.response!.contextTables = Array.from({ length: 10 }, (_, id) => ({
      schema: 'events',
      name: `rank_${id}`,
      kind: 'table',
      columns: [],
    }));
    const foreign = { ...inspected, context: { ...inspected.context, scopeKey: 'other console' } };
    const followup = prepareAssistantConversation(
      [inspected, foreign, turn('canceled', 'canceled')],
      'do that',
      scopeKey,
    );
    expect(followup.previousRelations).toEqual(
      inspected.response!.contextTables.slice(0, 8).map(({ schema, name }) => ({ schema, name })),
    );
    expect(followup.messages).toHaveLength(3);
    expect(
      prepareAssistantConversation([foreign], 'do that', scopeKey).previousRelations,
    ).toBeUndefined();
    expect(
      prepareAssistantConversation([inspected, turn('new question')], 'which field?', scopeKey)
        .previousRelations,
    ).toBeUndefined();
    inspected.response!.text = 'x'.repeat(24000);
    expect(
      prepareAssistantConversation([inspected], 'do that', scopeKey).previousRelations,
    ).toBeUndefined();
  });

  it('shows the exact completed SQL proposal once while preserving surrounding explanation', () => {
    expect(
      assistantResponseProse(
        'Use this query.\n\n```sql\nSELECT 1;\n```\n\nReview before running.',
        'SELECT 1;',
      ),
    ).toBe('Use this query.\n\nReview before running.');
    expect(assistantResponseProse('```PostgreSQL\r\nSELECT\r\n  1;\r\n```', 'SELECT\n  1;')).toBe(
      '',
    );
    expect(
      assistantResponseProse('Here is SQL.\n  ```sql  \nSELECT 1;\n  ```', ' SELECT 1; '),
    ).toBe('Here is SQL.');
  });

  it('keeps unmatched, incomplete and multiple SQL blocks visible without normalizing SQL literals', () => {
    for (const [text, sql] of [
      ['```sql\nSELECT 1;\n```', null],
      ['```sql\nSELECT 1;\n```', 'SELECT 2;'],
      ['```sql\nSELECT 1;\n```', 'SELECT 1'],
      ['```sql\nSELECT 1;', 'SELECT 1;'],
      ['```sql\nSELECT 1;\n```\n```sql\nSELECT 2;\n```', 'SELECT 1;'],
      ["```sql\nSELECT 'two  spaces';\n```", "SELECT 'two spaces';"],
      ['```text\nSELECT 1;\n```', 'SELECT 1;'],
    ])
      expect(assistantResponseProse(text!, sql)).toBe(text);
    expect(
      assistantResponseProse('```text\nKeep this note\n```\n```sql\nSELECT 1;\n```', 'SELECT 1;'),
    ).toBe('```text\nKeep this note\n```');
  });

  it('includes only complete conversation pairs, followed by the new user message', () => {
    const messages = assistantConversationMessages(
      [
        turn('first'),
        turn('stopped', 'canceled'),
        turn('failed', 'error'),
        turn('pending', 'working'),
      ],
      '  Follow up  ',
    );
    expect(messages).toEqual([
      { role: 'user', content: 'Question first' },
      { role: 'assistant', content: 'Answer first' },
      { role: 'user', content: 'Follow up' },
    ]);
  });

  it('retains proposed SQL in the next conversation without duplicating it', () => {
    const original = turn('query');
    original.response!.sql = 'SELECT 42;';
    expect(assistantConversationMessages([original], 'Change it')[1].content).toBe(
      'Answer query\n\n```sql\nSELECT 42;\n```',
    );
    original.response!.text = 'Use SELECT 42;';
    expect(assistantConversationMessages([original], 'Change it')[1].content).toBe(
      'Use SELECT 42;',
    );
  });

  it('retains the user request and separable explanation without repeating rejected schema inventions', () => {
    const failed = turn('rank');
    failed.prompt = 'Find users whose general rank improved by 10.';
    failed.response = {
      ...failed.response!,
      text: 'Compare the latest snapshots.\n\n```sql\nSELECT * FROM public."UserRankHistory";\n```\n\nA smaller rank is better.',
      sql: 'SELECT * FROM public."UserRankHistory";',
      validationError:
        'relation "UserRankHistory" does not exist (42P01); diagnostic-only-sentinel',
      schemaInspected: true,
      catalogTableCount: 1,
    };
    const messages = assistantConversationMessages([failed], 'do that');
    expect(messages).toEqual([
      { role: 'user', content: failed.prompt },
      {
        role: 'assistant',
        content:
          'Compare the latest snapshots.\n\nA smaller rank is better.\n\nThe previous SQL proposal failed PostgreSQL validation. Do not treat its tables or columns as existing database objects.',
      },
      { role: 'user', content: 'do that' },
    ]);
    expect(JSON.stringify(messages)).not.toContain('UserRankHistory');
    expect(JSON.stringify(messages)).not.toContain('diagnostic-only-sentinel');
    expect(failed.response.sql).toBe('SELECT * FROM public."UserRankHistory";');
  });

  it('uses warning-only history when failed SQL cannot be separated safely from an answer', () => {
    const sql = 'SELECT * FROM invented_history;';
    for (const text of [
      `\`\`\`sql\n${sql}\n\`\`\``,
      `Run ${sql} to compare ranks.`,
      `\`\`\`sql\n${sql}\n\`\`\`\n\`\`\`sql\nSELECT * FROM another_invented_table;\n\`\`\``,
      `\`\`\`sql\n${sql}`,
    ]) {
      const failed = turn('invalid');
      Object.assign(failed.response!, {
        text,
        sql,
        validationError: 'The table does not exist.',
        schemaInspected: true,
        catalogTableCount: 2,
      });
      expect(assistantConversationMessages([failed], 'Use real tables')).toEqual([
        { role: 'user', content: failed.prompt },
        {
          role: 'assistant',
          content:
            'The previous SQL proposal failed PostgreSQL validation. Do not treat its tables or columns as existing database objects.',
        },
        { role: 'user', content: 'Use real tables' },
      ]);
    }
  });

  it('keeps validated SQL and schema clarification available for a short follow-up', () => {
    const clarification = turn('clarification');
    clarification.prompt = 'Find users whose general rank improved by 10.';
    Object.assign(clarification.response!, {
      text: 'The inspected schema has current ranks only. Which comparison interval and historical source should be used?',
      schemaInspected: true,
      catalogTableCount: 1,
    });
    const proposal = turn('proposal');
    proposal.prompt = 'Compare the latest two snapshots, where smaller rank is better.';
    Object.assign(proposal.response!, {
      text: 'Use the verified snapshot relation.',
      sql: 'SELECT id FROM public.rank_snapshots;',
      validated: true,
      schemaInspected: true,
      catalogTableCount: 2,
    });
    expect(assistantConversationMessages([clarification, proposal], 'do that')).toEqual([
      { role: 'user', content: clarification.prompt },
      { role: 'assistant', content: clarification.response!.text },
      { role: 'user', content: proposal.prompt },
      {
        role: 'assistant',
        content:
          'Use the verified snapshot relation.\n\n```sql\nSELECT id FROM public.rank_snapshots;\n```',
      },
      { role: 'user', content: 'do that' },
    ]);
  });

  it('bounds recent history by whole pairs and never truncates the current message', () => {
    const history = Array.from({ length: 10 }, (_, index) => turn(String(index)));
    const messages = assistantConversationMessages(history, 'Current request');
    expect(messages).toHaveLength(9);
    expect(messages[0].content).toBe('Question 6');
    expect(messages.at(-1)!.content).toBe('Current request');
    history.at(-1)!.response!.text = 'x'.repeat(23000);
    const bounded = assistantConversationMessages(history, 'Current request');
    expect(bounded.map((message) => message.content).join('').length).toBeLessThanOrEqual(24000);
    expect(bounded.at(-1)!.content).toBe('Current request');
    history.at(-1)!.response!.text = 'x'.repeat(25000);
    expect(assistantConversationMessages(history, 'Current request')).toEqual([
      { role: 'user', content: 'Current request' },
    ]);
  });

  it('rejects empty or oversized current requests with an actionable error', () => {
    expect(() => assistantConversationMessages([], '  ')).toThrow('Write a message');
    expect(() => assistantConversationMessages([], 'x'.repeat(6001))).toThrow('6,000');
    expect(assistantConversationMessages([], 'x'.repeat(6000))[0].content).toHaveLength(6000);
    expect(() => assistantConversationMessages([], '語'.repeat(5500))).toThrow('16,000-byte');
  });

  it('retains whole inspected turns within the native UTF-8 byte budget', () => {
    const history = [turn('older'), turn('latest')];
    for (const item of history) item.response!.text = '語'.repeat(4300);
    const messages = assistantConversationMessages(history, 'Continue');
    expect(messages.map((message) => message.content)).toEqual([
      history[1].prompt,
      history[1].response!.text,
      'Continue',
    ]);
  });

  it('keeps a bounded transcript and the exact captured context of retained turns', () => {
    let conversation = emptyAssistantConversation<string>();
    for (let index = 0; index < 20; index++)
      conversation = appendAssistantTurn(
        { ...conversation, draft: 'Next draft' },
        turn(String(index)),
      );
    expect(conversation.turns).toHaveLength(16);
    expect(conversation.omitted).toBe(4);
    expect(conversation.turns[0].context.target).toBe('4');
    expect(conversation.turns.at(-1)!.context.target).toBe('19');
    expect(conversation.draft).toBe('');
  });

  it('uses cumulative stream text and ignores late writes to canceled or completed turns', () => {
    const original = appendAssistantTurn(
      emptyAssistantConversation<string>(),
      turn('request', 'working'),
    );
    const streamed = updateAssistantTurn(
      updateAssistantTurn(original, 'request', { text: 'One' }),
      'request',
      { text: 'One two' },
    );
    expect(streamed.turns[0].text).toBe('One two');
    const canceled = updateAssistantTurn(streamed, 'request', { state: 'canceled' });
    expect(
      updateAssistantTurn(canceled, 'request', { text: 'Late', state: 'complete' }).turns[0],
    ).toEqual(canceled.turns[0]);
    const complete = updateAssistantTurn(streamed, 'request', { state: 'complete' });
    expect(updateAssistantTurn(complete, 'request', { text: 'Late' }).turns[0]).toEqual(
      complete.turns[0],
    );
    expect(
      updateAssistantTurn(original, 'other-request', { text: 'Wrong request' }).turns[0],
    ).toEqual(original.turns[0]);
  });
});
