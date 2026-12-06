import { afterEach, describe, expect, it, vi } from 'vitest';

const listenMock = vi.fn();

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

import { listenSafely } from '../../src/renderer/app/listenSafely';

describe('listenSafely', () => {
  afterEach(() => {
    listenMock.mockReset();
  });

  it('delivers events while active and invokes unlisten on cleanup', async () => {
    const unlisten = vi.fn();
    let captured: ((event: { payload: string }) => void) | undefined;
    listenMock.mockImplementation((_name, handler) => {
      captured = handler;
      return Promise.resolve(unlisten);
    });

    const received: string[] = [];
    const stop = listenSafely<string>('test-event', (event) => received.push(event.payload));
    await Promise.resolve();
    captured?.({ payload: 'one' });
    stop();
    captured?.({ payload: 'two' });

    expect(received).toEqual(['one']);
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it('cleans up late-resolving listeners and ignores events after disposal', async () => {
    const unlisten = vi.fn();
    let resolveListen!: (stop: () => void) => void;
    let captured: ((event: { payload: string }) => void) | undefined;
    listenMock.mockImplementation((_name, handler) => {
      captured = handler;
      return new Promise<() => void>((resolve) => {
        resolveListen = resolve;
      });
    });

    const received: string[] = [];
    const stop = listenSafely<string>('late-event', (event) => received.push(event.payload));
    stop();
    captured?.({ payload: 'ignored' });
    resolveListen(unlisten);
    await Promise.resolve();
    await Promise.resolve();

    expect(received).toEqual([]);
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it('forwards subscription rejections when still active and suppresses them after disposal', async () => {
    let rejectActive!: (error: unknown) => void;
    listenMock.mockImplementationOnce(
      () =>
        new Promise<() => void>((_resolve, reject) => {
          rejectActive = reject;
        }),
    );
    const onError = vi.fn();
    listenSafely('fail-active', () => undefined, onError);
    rejectActive(new Error('ipc down'));
    await Promise.resolve();
    await Promise.resolve();
    expect(onError).toHaveBeenCalledTimes(1);

    let rejectDisposed!: (error: unknown) => void;
    listenMock.mockImplementationOnce(
      () =>
        new Promise<() => void>((_resolve, reject) => {
          rejectDisposed = reject;
        }),
    );
    const onDisposedError = vi.fn();
    const stop = listenSafely('fail-disposed', () => undefined, onDisposedError);
    stop();
    rejectDisposed(new Error('ipc down'));
    await Promise.resolve();
    await Promise.resolve();
    expect(onDisposedError).not.toHaveBeenCalled();
  });
});
