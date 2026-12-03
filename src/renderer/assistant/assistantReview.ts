import type { AppError } from '../../shared/types';

export interface AssistantChange {
  id: string;
  from: number;
  to: number;
  firstLine: number;
  before: string;
  after: string;
}

const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

export function assistantChanges(before: string, after: string): AssistantChange[] {
  if (before === after) return [];
  const original = lines(before),
    proposed = lines(after);
  let prefix = 0,
    suffix = 0;
  while (
    prefix < original.length &&
    prefix < proposed.length &&
    original[prefix] === proposed[prefix]
  )
    prefix++;
  while (
    suffix < original.length - prefix &&
    suffix < proposed.length - prefix &&
    original[original.length - suffix - 1] === proposed[proposed.length - suffix - 1]
  )
    suffix++;
  const left = original.slice(prefix, original.length - suffix),
    right = proposed.slice(prefix, proposed.length - suffix);
  const start = original.slice(0, prefix).join('').length;
  if ((left.length + 1) * (right.length + 1) > 250000)
    return [
      {
        id: 'change-0',
        from: start,
        to: before.length - original.slice(original.length - suffix).join('').length,
        firstLine: prefix + 1,
        before: left.join(''),
        after: right.join(''),
      },
    ];
  const width = right.length + 1;
  const lengths = new Uint32Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i--)
    for (let j = right.length - 1; j >= 0; j--)
      lengths[i * width + j] =
        left[i] === right[j]
          ? 1 + lengths[(i + 1) * width + j + 1]
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
  const changes: AssistantChange[] = [];
  let i = 0,
    j = 0,
    offset = start;
  let current: AssistantChange | null = null;
  const flush = () => {
    if (current) changes.push(current);
    current = null;
  };
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      flush();
      offset += left[i].length;
      i++;
      j++;
      continue;
    }
    current ??= {
      id: `change-${changes.length}`,
      from: offset,
      to: offset,
      firstLine: prefix + i + 1,
      before: '',
      after: '',
    };
    if (
      j < right.length &&
      (i >= left.length || lengths[i * width + j + 1] > lengths[(i + 1) * width + j])
    ) {
      current.after += right[j++];
    } else {
      current.before += left[i];
      offset += left[i++].length;
      current.to = offset;
    }
  }
  flush();
  return changes;
}

export function applyAssistantChanges(
  original: string,
  changes: AssistantChange[],
  selected: ReadonlySet<string>,
): string {
  let cursor = 0;
  let output = '';
  for (const change of changes) {
    if (
      !Number.isInteger(change.from) ||
      !Number.isInteger(change.to) ||
      change.from < cursor ||
      change.to < change.from ||
      change.to > original.length ||
      original.slice(change.from, change.to) !== change.before
    )
      throw new Error('The SQL changed since this review was created. Generate a new suggestion.');
    output +=
      original.slice(cursor, change.from) +
      (selected.has(change.id) ? change.after : change.before);
    cursor = change.to;
  }
  return output + original.slice(cursor);
}

export function redactAssistantError(error: AppError | null | undefined): string | null {
  if (!error?.message) return null;
  const message = error.message
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[connection URL omitted]')
    .replace(
      /((?:password|passphrase|sslpassword|token|secret|api[_-]?key|authorization)\s*[=:]\s*)(?:'[^']*'|"[^"]*"|[^\s;&]+)/gi,
      '$1[omitted]',
    )
    .replace(/'(?:''|[^'])*'|"(?:""|[^"])*"/g, '[quoted value omitted]')
    .split('')
    .filter((character) => character.charCodeAt(0) >= 32 || ['\n', '\r', '\t'].includes(character))
    .join('')
    .slice(0, 1600);
  return `${error.code && /^[A-Z0-9]{5}$/.test(error.code) ? `SQLSTATE ${error.code}\n` : ''}${message}`;
}
