export interface AssistantTarget {
  tabId: string;
  document: string;
  from: number;
  to: number;
}

export function captureAssistantTarget(
  tabId: string,
  document: string,
  selection?: { from: number; to: number },
): AssistantTarget {
  const from = selection && selection.from !== selection.to ? selection.from : 0;
  const to = selection && selection.from !== selection.to ? selection.to : document.length;
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    to < from ||
    to > document.length
  )
    throw new Error('The editor selection changed. Select SQL again.');
  return { tabId, document, from, to };
}

export function replaceAssistantTarget(
  target: AssistantTarget,
  tabId: string,
  document: string,
  replacement: string,
): string {
  if (target.tabId !== tabId || target.document !== document)
    throw new Error(
      'The original SQL document changed. Open the suggestion in a new console or generate it again.',
    );
  return document.slice(0, target.from) + replacement + document.slice(target.to);
}
