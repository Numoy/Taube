import { test as base, expect } from '@playwright/test';
import type { FileCoverageData } from 'istanbul-lib-coverage';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Counts = Pick<FileCoverageData, 'path' | 's' | 'f' | 'b'>;
type Snapshot = Record<string, FileCoverageData | Counts>;
type CoverageWindow = Window & {
  __coverage__?: Record<string, FileCoverageData>;
  collectBirdSqlCoverage(snapshot: string): Promise<void>;
  flushBirdSqlCoverage?(): Promise<void>;
};

export const test = base.extend<
  Record<never, never>,
  { workerCoverage: Map<string, FileCoverageData> }
>({
  workerCoverage: [
    async ({ browserName }, use, worker) => {
      const files = new Map<string, FileCoverageData>();
      await use(files);
      if (!files.size) return;
      const dir = 'coverage/webkit';
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, `${browserName}-${worker.workerIndex}.json`),
        JSON.stringify(Object.fromEntries(files)),
      );
    },
    { scope: 'worker' },
  ],
  context: async ({ context, workerCoverage }, use) => {
    if (process.env.BIRDSQL_COVERAGE !== '1') return use(context);
    await context.exposeBinding('collectBirdSqlCoverage', (_, payload: string) => {
      const snapshot: Snapshot = JSON.parse(payload);
      for (const [path, next] of Object.entries(snapshot)) {
        const saved = workerCoverage.get(path);
        if (!saved) {
          if (!('statementMap' in next)) throw new Error(`Missing coverage map for ${path}`);
          workerCoverage.set(path, next);
          continue;
        }
        for (const key of Object.keys(next.s)) saved.s[key] += next.s[key];
        for (const key of Object.keys(next.f)) saved.f[key] += next.f[key];
        for (const [key, counts] of Object.entries(next.b))
          counts.forEach((n, i) => {
            saved.b[key][i] += n;
          });
      }
    });
    await context.addInitScript(
      (knownFiles) => {
        const host = window as unknown as CoverageWindow;
        const known = new Set(knownFiles);
        let flushed = false;
        host.flushBirdSqlCoverage = async () => {
          if (flushed || !host.__coverage__) return;
          flushed = true;
          const snapshot: Snapshot = {};
          for (const [path, file] of Object.entries(host.__coverage__)) {
            snapshot[path] = known.has(path) ? { path, s: file.s, f: file.f, b: file.b } : file;
          }
          await host.collectBirdSqlCoverage(JSON.stringify(snapshot));
        };
        window.addEventListener('pagehide', () => {
          void host.flushBirdSqlCoverage?.();
        });
      },
      [...workerCoverage.keys()],
    );
    try {
      await use(context);
    } finally {
      for (const page of context.pages()) {
        if (!page.isClosed()) {
          try {
            await page.evaluate(() =>
              (window as unknown as CoverageWindow).flushBirdSqlCoverage?.(),
            );
          } catch {}
        }
      }
    }
  },
});

export { expect };
