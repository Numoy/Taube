import { memo, useMemo, useRef, type ReactNode } from 'react';
import type { TableInfo } from '../../shared/types';
import {
  assistantReferenceSpans,
  indexAssistantReferences,
  type AssistantReference,
} from './assistantReferences';
import { identifierSql } from '../editor/completion';
import './assistant-message.css';

const fence = /^ {0,3}(`{3,}|~{3,})([^`~]*)$/;
const listItem = /^ {0,3}(?:[-+*]|(\d{1,9})[.)])[ \t]+(.*)$/;
const heading = /^ {0,3}#{1,6}[ \t]+(.+)$/;

type ReferenceText = (text: string, code: boolean) => ReactNode;

function inlineText(text: string, referenceText: ReferenceText): ReactNode[] {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/`([^`\n]+)`|\*\*([^*\n]+)\*\*/g)) {
    parts.push(referenceText(text.slice(cursor, match.index), false));
    parts.push(
      match[1] === undefined ? (
        <strong key={match.index}>{referenceText(match[2], false)}</strong>
      ) : (
        <code key={match.index}>{referenceText(match[1], true)}</code>
      ),
    );
    cursor = match.index + match[0].length;
  }
  parts.push(referenceText(text.slice(cursor), false));
  return parts;
}

function startsBlock(line: string) {
  return fence.test(line) || heading.test(line) || listItem.test(line);
}

function messageBlocks(text: string, referenceText: ReferenceText) {
  const lines = text.split(/\r\n?|\n/);
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const start = index;
    const line = lines[index++];
    if (!line.trim()) continue;

    const opening = fence.exec(line);
    if (opening) {
      const delimiter = opening[1];
      const codeStart = index;
      while (index < lines.length) {
        const closing = fence.exec(lines[index]);
        if (
          closing &&
          !closing[2].trim() &&
          closing[1][0] === delimiter[0] &&
          closing[1].length >= delimiter.length
        )
          break;
        index++;
      }
      const codeLines = lines.slice(codeStart, index);
      if (index < lines.length) {
        if (codeLines.length) codeLines.push('');
        index++;
      }
      blocks.push(
        <pre key={start}>
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const title = heading.exec(line);
    if (title) {
      blocks.push(<h4 key={start}>{inlineText(title[1], referenceText)}</h4>);
      continue;
    }

    const first = listItem.exec(line);
    if (first) {
      const ordered = first[1] !== undefined;
      const items: ReactNode[] = [];
      let item: RegExpExecArray | null = first;
      while (item) {
        const itemStart = index - 1;
        const content = [item[2]];
        while (index < lines.length && /^\s+\S/.test(lines[index]) && !startsBlock(lines[index])) {
          content.push(lines[index++].trimStart());
        }
        items.push(<li key={itemStart}>{inlineText(content.join('\n'), referenceText)}</li>);
        const next = listItem.exec(lines[index] ?? '');
        if (!next || (next[1] !== undefined) !== ordered) break;
        item = next;
        index++;
      }
      blocks.push(
        ordered ? (
          <ol start={Number(first[1])} key={start}>
            {items}
          </ol>
        ) : (
          <ul key={start}>{items}</ul>
        ),
      );
      continue;
    }

    const paragraph = [line];
    while (index < lines.length && lines[index].trim() && !startsBlock(lines[index])) {
      paragraph.push(lines[index++]);
    }
    blocks.push(<p key={start}>{inlineText(paragraph.join('\n'), referenceText)}</p>);
  }
  return blocks;
}

export const AssistantMessage = memo(function AssistantMessage({
  text,
  tables,
  complete = false,
  onReveal,
}: {
  text: string;
  tables?: TableInfo[];
  complete?: boolean;
  onReveal?(ref: AssistantReference): void;
}) {
  const reveal = useRef(onReveal);
  reveal.current = onReveal;
  const canReveal = !!onReveal;
  const content = useMemo(() => {
    const references = canReveal && tables ? indexAssistantReferences(tables, complete) : undefined;
    const referenceText: ReferenceText = (value, code) => {
      if (!references?.size) return value;
      const parts: ReactNode[] = [];
      let cursor = 0;
      for (const { from, to, ref } of assistantReferenceSpans(value, references, code)) {
        parts.push(value.slice(cursor, from));
        const names =
          ref.kind === 'table' ? [ref.schema, ref.name] : [ref.schema, ref.table, ref.name];
        const label = `Go to ${names.map(identifierSql).join('.')}`;
        parts.push(
          <button
            type="button"
            className="assistant-reference"
            key={from}
            aria-label={label}
            title={label}
            onClick={() => reveal.current?.(ref)}
          >
            {value.slice(from, to)}
          </button>,
        );
        cursor = to;
      }
      return parts.length ? [...parts, value.slice(cursor)] : value;
    };
    return messageBlocks(text, referenceText).flatMap((block, index) =>
      index ? ['\n\n', block] : [block],
    );
  }, [text, tables, complete, canReveal]);
  return <div className="assistant-chat-message-text assistant-message">{content}</div>;
});
