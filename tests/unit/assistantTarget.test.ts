import { describe, expect, it } from 'vitest';
import {
  captureAssistantTarget,
  replaceAssistantTarget,
} from '../../src/renderer/assistant/assistantTarget';

describe('captured assistant documents', () => {
  it('replaces the captured selection while preserving surrounding SQL and Unicode', () => {
    const doc = "SELECT 1;\nSELECT '🐦';\nSELECT 3;";
    const from = doc.indexOf('SELECT', 1),
      to = doc.lastIndexOf('\n');
    const target = captureAssistantTarget('one', doc, { from, to });
    expect(replaceAssistantTarget(target, 'one', doc, 'SELECT 2;')).toBe(
      'SELECT 1;\nSELECT 2;\nSELECT 3;',
    );
  });
  it('uses the full document when the caret has no selection', () => {
    const target = captureAssistantTarget('one', 'SELECT 1;', { from: 4, to: 4 });
    expect(replaceAssistantTarget(target, 'one', 'SELECT 1;', 'SELECT 2;')).toBe('SELECT 2;');
  });
  it('rejects a changed document or a different tab even if the selected SQL still matches', () => {
    const target = captureAssistantTarget('one', 'SELECT 1;\nSELECT 2;', { from: 0, to: 9 });
    expect(() =>
      replaceAssistantTarget(target, 'one', 'SELECT 1;\nSELECT 3;', 'SELECT 4;'),
    ).toThrow('changed');
    expect(() => replaceAssistantTarget(target, 'two', target.document, 'SELECT 4;')).toThrow(
      'changed',
    );
    expect(() => captureAssistantTarget('one', 'x', { from: 0, to: 2 })).toThrow(
      'selection changed',
    );
  });
});
