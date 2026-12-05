import type { AiChatMessage, AiChatPhase, AiChatRequest, AiChatResponse } from '../../shared/ai';
import type { TableInfo } from '../../shared/types';

const encoder = new TextEncoder();

export interface AssistantPanelContext<Target> {
  scopeKey: string;
  projectName: string;
  sourceName: string;
  schemaTargetLabel?: string;
  documentName: string;
  preview?: boolean;
  availableTableCount?: number;
  availableTables?: TableInfo[];
  hasDataSource?: boolean;
  target: Target;
  request: Omit<AiChatRequest, 'messages' | 'errorContext' | 'planContext'>;
  errorContext: string | null;
  planContext: string | null;
}

export interface AssistantConversationTurn<Target> {
  id: string;
  prompt: string;
  context: AssistantPanelContext<Target>;
  attachedError: boolean;
  attachedPlan: boolean;
  state: 'working' | 'complete' | 'canceled' | 'error';
  text: string;
  phase?: AiChatPhase | 'prepare';
  response?: AiChatResponse;
  error?: string;
}

export interface AssistantConversation<Target> {
  turns: AssistantConversationTurn<Target>[];
  draft: string;
  includeError: boolean;
  includePlan: boolean;
  pinnedTables: string[];
  omitted: number;
}

export const emptyAssistantConversation = <Target>(): AssistantConversation<Target> => ({
  turns: [],
  draft: '',
  includeError: false,
  includePlan: false,
  pinnedTables: [],
  omitted: 0,
});

export function assistantResponseProse(text: string, sql: string | null): string {
  if (!sql) return text;
  const blocks = [
    ...text.matchAll(/^[ \t]*```([^\r\n]*)\r?\n([\s\S]*?)^[ \t]*```[ \t]*(?=\r?$)/gm),
  ].filter((block) => /^(sql|postgresql)$/i.test(block[1].trim()));
  if (
    blocks.length !== 1 ||
    blocks[0][2].replace(/\r\n/g, '\n').trim() !== sql.replace(/\r\n/g, '\n').trim()
  )
    return text;
  const block = blocks[0];
  return [
    text.slice(0, block.index).trimEnd(),
    text.slice(block.index + block[0].length).trimStart(),
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function prepareAssistantConversation<Target>(
  turns: readonly AssistantConversationTurn<Target>[],
  prompt: string,
  scopeKey: string,
): Pick<AiChatRequest, 'messages' | 'previousRelations'> {
  const request = prompt.trim();
  if (!request) throw new Error('Write a message before sending.');
  if (request.length > 6000) throw new Error('Keep your message under 6,000 characters.');
  let bytes = encoder.encode(request).length;
  if (bytes > 16000) throw new Error('Shorten your message to fit the 16,000-byte text limit.');
  const messages: AiChatMessage[] = [{ role: 'user', content: request }];
  let previousRelations: AiChatRequest['previousRelations'];
  for (let index = turns.length - 1; index >= 0 && messages.length < 9; index--) {
    const turn = turns[index];
    if (turn.context.scopeKey !== scopeKey || turn.state !== 'complete' || !turn.response) continue;
    let answer =
      turn.response.text +
      (turn.response.sql && !turn.response.text.includes(turn.response.sql)
        ? `\n\n\`\`\`sql\n${turn.response.sql}\n\`\`\``
        : '');
    if (turn.response.validationError) {
      const prose = assistantResponseProse(turn.response.text, turn.response.sql);
      const safeProse =
        prose.includes('```') || (turn.response.sql?.trim() && prose.includes(turn.response.sql))
          ? ''
          : prose.trim();
      answer = [
        safeProse,
        'The previous SQL proposal failed PostgreSQL validation. Do not treat its tables or columns as existing database objects.',
      ]
        .filter(Boolean)
        .join('\n\n');
    }
    if (!answer.trim()) continue;
    const promptBytes = encoder.encode(turn.prompt).length;
    const answerBytes = encoder.encode(answer).length;
    if (promptBytes > 16000 || answerBytes > 16000 || bytes + promptBytes + answerBytes > 24000)
      break;
    if (
      messages.length === 1 &&
      turn.response.schemaInspected &&
      turn.response.contextTables.length
    ) {
      previousRelations = turn.response.contextTables
        .slice(0, 8)
        .map(({ schema, name }) => ({ schema, name }));
    }
    messages.unshift(
      { role: 'user', content: turn.prompt },
      { role: 'assistant', content: answer },
    );
    bytes += promptBytes + answerBytes;
  }
  return previousRelations ? { messages, previousRelations } : { messages };
}

export function appendAssistantTurn<Target>(
  conversation: AssistantConversation<Target>,
  turn: AssistantConversationTurn<Target>,
): AssistantConversation<Target> {
  const turns = [...conversation.turns, turn];
  const omitted = Math.max(0, turns.length - 16);
  return {
    ...conversation,
    draft: '',
    turns: turns.slice(-16),
    omitted: conversation.omitted + omitted,
  };
}

export function updateAssistantTurn<Target>(
  conversation: AssistantConversation<Target>,
  requestId: string,
  patch: Partial<AssistantConversationTurn<Target>>,
): AssistantConversation<Target> {
  return {
    ...conversation,
    turns: conversation.turns.map((turn) =>
      turn.id === requestId && turn.state === 'working' ? { ...turn, ...patch } : turn,
    ),
  };
}
