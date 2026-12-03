import { describe, expect, it, vi } from 'vitest';
import { BackgroundJobsStore, redactJobText } from '../../src/renderer/app/backgroundJobs';

const origin = {
  projectId: 'owned-project',
  projectName: 'Synthetic project',
  sourceId: 'owned-source',
  sourceName: 'Synthetic database',
};

describe('background activity ownership', () => {
  it('captures immutable origin and keeps active operations guarded until the promise settles', () => {
    let now = 10;
    const store = new BackgroundJobsStore(() => now);
    const captured = { ...origin };
    const id = store.begin({ kind: 'backup', label: 'Back up database', origin: captured });
    captured.projectName = 'Different project';
    expect(store.hasActive()).toBe(true);
    expect(store.jobs[0].origin.projectName).toBe('Synthetic project');
    now = 50;
    store.finish(id, { path: '/fixture/backup.dump' });
    expect(store.hasActive()).toBe(false);
    expect(store.jobs[0]).toMatchObject({
      state: 'completed',
      startedAt: 10,
      finishedAt: 50,
      path: '/fixture/backup.dump',
    });
  });
  it('validates progress and ignores late events after completion', () => {
    const store = new BackgroundJobsStore();
    const id = store.begin({ kind: 'export', label: 'Export rows', origin });
    store.update(id, { rows: 12, bytes: 300, total: 500 });
    store.update(id, { rows: -1, bytes: Infinity, total: 1.2 });
    expect(store.jobs[0]).toMatchObject({ rows: 12, bytes: 300, total: 500 });
    store.finish(id);
    store.update(id, { rows: 20, bytes: 1000 });
    expect(store.jobs[0]).toMatchObject({ rows: 12, bytes: 300 });
  });
  it('requests cancellation once while preserving native completion as authoritative', async () => {
    let release!: (accepted: boolean) => void;
    const cancel = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    const store = new BackgroundJobsStore();
    const id = store.begin({ kind: 'restore', label: 'Restore database', origin, cancel });
    const pending = store.cancel(id);
    await store.cancel(id);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(store.hasActive()).toBe(true);
    expect(store.jobs[0].state).toBe('canceling');
    store.finish(id);
    release(false);
    await pending;
    expect(store.jobs[0].state).toBe('completed');
    expect(store.hasActive()).toBe(false);
  });
  it('keeps jobs running after a rejected cancellation and records a confirmed cancellation', async () => {
    const store = new BackgroundJobsStore();
    const id = store.begin({ kind: 'backup', label: 'Backup', origin, cancel: async () => false });
    await store.cancel(id);
    expect(store.jobs[0].state).toBe('running');
    expect(store.jobs[0].detail).toContain('has not stopped');
    const second = store.begin({
      kind: 'backup',
      label: 'Second backup',
      origin,
      cancel: async () => true,
    });
    await store.cancel(second);
    expect(store.jobs[0].state).toBe('canceling');
    store.fail(second, 'The database operation was cancelled.');
    expect(store.jobs[0].state).toBe('canceled');
    expect(store.hasActive()).toBe(true);
  });
  it('bounded redacted errors never persist entered connection secrets', () => {
    const store = new BackgroundJobsStore();
    const id = store.begin({ kind: 'export', label: 'Export', origin });
    store.fail(
      id,
      new Error(
        'Failed postgres://reader:private-password@localhost/db password=other-private passphrase="phrase private" token=private-token ' +
          'x'.repeat(2000),
      ),
    );
    const error = store.jobs[0].error!;
    expect(error.length).toBeLessThanOrEqual(1600);
    for (const secret of ['private-password', 'other-private', 'phrase private', 'private-token'])
      expect(error).not.toContain(secret);
    expect(store.hasActive()).toBe(false);
    expect(redactJobText('safe\u0000message')).toBe('safemessage');
  });
  it('clearing and retention never discard active work and a fresh store never replays jobs', () => {
    const store = new BackgroundJobsStore();
    const active = store.begin({ kind: 'model', label: 'Download model', origin });
    for (let index = 0; index < 120; index++) {
      const id = store.begin({ kind: 'export', label: 'Export', origin });
      store.finish(id);
    }
    expect(store.jobs).toHaveLength(101);
    store.dismiss(active);
    expect(store.hasActive()).toBe(true);
    store.clearCompleted();
    expect(store.jobs.map((job) => job.id)).toEqual([active]);
    expect(new BackgroundJobsStore().jobs).toEqual([]);
  });
});
