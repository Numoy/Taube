import { describe, expect, it } from 'vitest';
import { cloudAiReady, preferredAiModel } from '../../src/renderer/assistant/useAiWorkspace';
import type { AiCloudStatus } from '../../src/shared/ai';
import type { AssistantStatus } from '../../src/shared/types';

const status: AssistantStatus = {
  busy: false,
  memoryGB: 32,
  models: [
    {
      id: 'qwen-coder-compact',
      label: 'Compact',
      bytes: 1,
      memoryGB: 8,
      present: true,
      ready: true,
      phase: 'ready',
      downloaded: 1,
      error: null,
    },
    {
      id: 'qwen-coder-7b',
      label: 'Quality',
      bytes: 2,
      memoryGB: 16,
      present: false,
      ready: false,
      phase: 'missing',
      downloaded: 0,
      error: null,
    },
  ],
};
function cloud(patch: Partial<AiCloudStatus['config']> = {}): AiCloudStatus {
  return {
    config: {
      enabled: true,
      approvedForSqlSchema: true,
      baseUrl: 'https://api.example.test/v1',
      model: 'chat-model',
      inlineModel: 'completion-model',
      secretSource: null,
      ...patch,
    },
    sessionKeyPresent: true,
    revision: 0,
  };
}

describe('AI provider readiness', () => {
  it('prefers downloaded models unless the user chose another available model', () => {
    expect(preferredAiModel(undefined, null)).toBe('');
    expect(preferredAiModel(null, 'qwen-coder-7b')).toBe('');
    expect(preferredAiModel(status, null)).toBe('qwen-coder-compact');
    expect(preferredAiModel(status, 'qwen-coder-7b')).toBe('qwen-coder-7b');
    expect(preferredAiModel(status, 'removed-model')).toBe('qwen-coder-compact');
    expect(preferredAiModel({ ...status, models: [] }, null)).toBe('');
    const missing = {
      ...status,
      models: status.models.map((model) => ({ ...model, ready: false })),
    };
    expect(preferredAiModel(missing, null)).toBe('qwen-coder-7b');
    expect(preferredAiModel({ ...missing, memoryGB: 8 }, null)).toBe('qwen-coder-compact');
    const downloaded = {
      ...status,
      models: status.models.map((model) => ({ ...model, ready: true })),
    };
    expect(preferredAiModel(downloaded, null)).toBe('qwen-coder-7b');
    expect(preferredAiModel(downloaded, 'qwen-coder-compact')).toBe('qwen-coder-compact');
    expect(preferredAiModel({ ...downloaded, memoryGB: 8 }, null)).toBe('qwen-coder-compact');
  });

  it('requires explicit enabled consent and a chat model for cloud use', () => {
    expect(cloudAiReady(cloud())).toBe(true);
    for (const patch of [{ enabled: false }, { approvedForSqlSchema: false }, { model: ' ' }])
      expect(cloudAiReady(cloud(patch))).toBe(false);
    expect(cloudAiReady(null)).toBe(false);
  });

  it('accepts valid credential references without mixing them with local model preferences', () => {
    expect(
      cloudAiReady({
        ...cloud({ secretSource: { provider: 'environment', variable: 'AI_TOKEN' } }),
        sessionKeyPresent: false,
      }),
    ).toBe(true);
    expect(
      cloudAiReady({
        ...cloud({
          secretSource: {
            provider: 'onepassword',
            reference: 'op://vault/item/field',
            account: '',
          },
        }),
        sessionKeyPresent: false,
      }),
    ).toBe(true);
    expect(cloudAiReady({ ...cloud(), sessionKeyPresent: false })).toBe(true);
  });

  it('permits keyless loopback servers while rejecting insecure or misleading remote URLs', () => {
    for (const baseUrl of [
      'http://localhost:11434/v1',
      'http://127.0.0.1:8080/v1',
      'http://127.20.0.2:8080/v1',
      'http://[::1]:1234/v1',
      'https://anonymous.example.test/v1',
    ])
      expect(cloudAiReady({ ...cloud({ baseUrl }), sessionKeyPresent: false })).toBe(true);
    for (const baseUrl of [
      'http://remote.example/v1',
      'http://localhost.evil.example/v1',
      'https://user:password@api.example/v1',
      'https://api.example/v1?key=secret',
      'https://api.example/v1#fragment',
      'not-a-url',
    ])
      expect(cloudAiReady(cloud({ baseUrl }))).toBe(false);
  });
});
