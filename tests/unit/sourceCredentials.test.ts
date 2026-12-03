import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { CredentialSecrets, ImportedSource, Reply } from '../../src/shared/types';
import { api } from '../../src/renderer/api';
import { useSourceCredentials } from '../../src/renderer/connections/useSourceCredentials';

const source: ImportedSource = {
  id: 'synthetic',
  config: {
    name: 'Test',
    host: 'localhost',
    port: 5432,
    database: 'test',
    user: 'test',
    password: '',
    tls: 'prefer',
  },
  sourceId: null,
  sourcePath: null,
  requiresPassword: true,
  warnings: [],
};

function credentials(password: string): CredentialSecrets {
  return { password, sshPassword: '', sshPassphrase: '' };
}

function pendingLoad() {
  let release!: (response: Reply<CredentialSecrets>) => void;
  const response = new Promise<Reply<CredentialSecrets>>((resolve) => {
    release = resolve;
  });
  return {
    response,
    finish: (password: string) => release({ ok: true, value: credentials(password) }),
  };
}

function mountCredentials() {
  let state!: ReturnType<typeof useSourceCredentials>;
  const profiles = { current: [source] };
  const generation = { current: 1 };
  function Harness() {
    state = useSourceCredentials(profiles, generation, () => {});
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  return { state, profiles, generation };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it('keeps a newer save when a same-target credential read finishes later', async () => {
  const { state } = mountCredentials();
  const old = pendingLoad();
  vi.spyOn(api, 'loadCredentials').mockReturnValue(old.response);
  vi.spyOn(api, 'saveCredentials').mockResolvedValue({ ok: true, value: undefined });
  const first = state.ensureCredentials(source);
  expect(await state.storeCredentials(source, credentials('new'))).toBe(true);
  old.finish('old');
  expect(await first).toBe(false);
  expect(state.sourceConfig(source).password).toBe('new');
});

it('reloads imported credentials, coalesces new reads and discards the pre-import response', async () => {
  const { state } = mountCredentials();
  const old = pendingLoad(),
    fresh = pendingLoad();
  const load = vi
    .spyOn(api, 'loadCredentials')
    .mockReturnValueOnce(old.response)
    .mockReturnValueOnce(fresh.response);
  vi.spyOn(api, 'importDataGripCredentials').mockResolvedValue({ ok: true, value: [] });
  const first = state.ensureCredentials(source);
  const imported = state.importDataGripCredentials([source.id]);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  old.finish('old');
  expect(await first).toBe(false);
  const joined = state.ensureCredentials(source);
  expect(load).toHaveBeenCalledTimes(2);
  fresh.finish('imported');
  expect(await joined).toBe(true);
  expect((await imported).ok).toBe(true);
  expect(state.sourceConfig(source).password).toBe('imported');
});

it('discards pending responses when a profile changes target or a project is replaced', async () => {
  for (const change of ['target', 'project']) {
    const { state, profiles, generation } = mountCredentials();
    const old = pendingLoad();
    vi.spyOn(api, 'loadCredentials').mockReturnValue(old.response);
    const first = state.ensureCredentials(source);
    if (change === 'target')
      profiles.current = [{ ...source, config: { ...source.config, host: 'other.invalid' } }];
    else {
      generation.current++;
      state.resetCredentials();
    }
    old.finish('old');
    expect(await first).toBe(false);
    expect(state.sourceConfig(profiles.current[0]).password).toBe('');
  }
});
