export type BackgroundJobKind = 'export' | 'ddl' | 'backup' | 'restore' | 'model';
export type BackgroundJobState = 'running' | 'canceling' | 'completed' | 'failed' | 'canceled';
export interface JobOrigin {
  projectId: string;
  projectName: string;
  sourceId?: string | null;
  sourceName?: string | null;
}
export interface JobProgress {
  phase?: string;
  rows?: number;
  bytes?: number;
  total?: number;
}
export interface BackgroundJob extends JobProgress {
  id: string;
  kind: BackgroundJobKind;
  label: string;
  origin: Readonly<JobOrigin>;
  state: BackgroundJobState;
  startedAt: number;
  finishedAt?: number;
  cancelable: boolean;
  error?: string;
  detail?: string;
  path?: string;
}
export interface BeginJob {
  id?: string;
  kind: BackgroundJobKind;
  label: string;
  origin: JobOrigin;
  cancel?: () => Promise<boolean | void>;
}
const terminal = new Set<BackgroundJobState>(['completed', 'failed', 'canceled']);
export function jobActive(job: BackgroundJob) {
  return !terminal.has(job.state);
}
export function redactJobText(value: string): string {
  return value
    .replace(/(postgres(?:ql)?:\/\/[^\s:/@]+:)[^\s@]+(@)/gi, '$1••••$2')
    .replace(
      /((?:password|passphrase|sslpassword|token|secret)\s*[=:]\s*)(?:'[^']*'|"[^"]*"|[^\s;&]+)/gi,
      '$1••••',
    )
    .split('')
    .filter((character) => character.charCodeAt(0) >= 32 || ['\n', '\r', '\t'].includes(character))
    .join('')
    .slice(0, 1600);
}
function progressValues(value: JobProgress): JobProgress {
  return {
    ...(typeof value.phase === 'string' ? { phase: redactJobText(value.phase).slice(0, 120) } : {}),
    ...Object.fromEntries(
      (['rows', 'bytes', 'total'] as const).flatMap((key) =>
        Number.isSafeInteger(value[key]) && value[key]! >= 0 ? [[key, value[key]]] : [],
      ),
    ),
  };
}
export class BackgroundJobsStore {
  private snapshot: readonly BackgroundJob[] = [];
  private listeners = new Set<() => void>();
  private cancellations = new Map<string, () => Promise<boolean | void>>();
  constructor(private now: () => number = Date.now) {}
  get jobs() {
    return this.snapshot;
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  hasActive = () => this.snapshot.some(jobActive);
  private publish(jobs: readonly BackgroundJob[]) {
    let completed = 0;
    this.snapshot = Object.freeze(jobs.filter((job) => jobActive(job) || ++completed <= 100));
    this.listeners.forEach((listener) => listener());
  }
  private patch(id: string, change: (job: BackgroundJob) => BackgroundJob) {
    if (!this.snapshot.some((job) => job.id === id)) return;
    this.publish(this.snapshot.map((job) => (job.id === id ? Object.freeze(change(job)) : job)));
  }
  begin({ id = crypto.randomUUID(), kind, label, origin, cancel }: BeginJob): string {
    if (this.snapshot.some((job) => job.id === id))
      throw new Error('This activity identifier is already in use.');
    if (cancel) this.cancellations.set(id, cancel);
    const captured = Object.freeze({
      projectId: origin.projectId,
      projectName: redactJobText(origin.projectName).slice(0, 200),
      sourceId: origin.sourceId ?? null,
      sourceName: origin.sourceName ? redactJobText(origin.sourceName).slice(0, 200) : null,
    });
    this.publish([
      Object.freeze({
        id,
        kind,
        label: redactJobText(label).slice(0, 200),
        origin: captured,
        state: 'running',
        startedAt: this.now(),
        cancelable: !!cancel,
      }),
      ...this.snapshot,
    ]);
    return id;
  }
  update(id: string, progress: JobProgress) {
    this.patch(id, (job) => (jobActive(job) ? { ...job, ...progressValues(progress) } : job));
  }
  finish(id: string, result: { path?: string; detail?: string } = {}) {
    this.cancellations.delete(id);
    this.patch(id, (job) =>
      jobActive(job)
        ? {
            ...job,
            state: 'completed',
            finishedAt: this.now(),
            cancelable: false,
            phase: undefined,
            error: undefined,
            ...(result.path ? { path: redactJobText(result.path).slice(0, 4096) } : {}),
            ...(result.detail ? { detail: redactJobText(result.detail) } : {}),
          }
        : job,
    );
  }
  fail(id: string, error: unknown) {
    this.cancellations.delete(id);
    const message = redactJobText(
      error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : 'The operation could not be completed.',
    );
    this.patch(id, (job) =>
      jobActive(job)
        ? {
            ...job,
            state: job.state === 'canceling' && /cancel/i.test(message) ? 'canceled' : 'failed',
            finishedAt: this.now(),
            cancelable: false,
            error: message,
            phase: undefined,
          }
        : job,
    );
  }
  canceled(id: string, detail = 'The operation was canceled.') {
    this.cancellations.delete(id);
    this.patch(id, (job) =>
      jobActive(job)
        ? {
            ...job,
            state: 'canceled',
            finishedAt: this.now(),
            cancelable: false,
            detail: redactJobText(detail),
            phase: undefined,
          }
        : job,
    );
  }
  dismiss(id: string) {
    this.publish(this.snapshot.filter((job) => job.id !== id || jobActive(job)));
  }
  clearCompleted() {
    this.publish(this.snapshot.filter(jobActive));
  }
  async cancel(id: string) {
    const job = this.snapshot.find((item) => item.id === id);
    const cancel = this.cancellations.get(id);
    if (!job || job.state !== 'running' || !cancel) return;
    this.patch(id, (item) => ({ ...item, state: 'canceling', detail: undefined }));
    try {
      const accepted = await cancel();
      if (accepted === false)
        this.patch(id, (item) =>
          item.state === 'canceling'
            ? {
                ...item,
                state: 'running',
                detail:
                  'The operation has not stopped. Close any system file chooser or try canceling again.',
              }
            : item,
        );
    } catch (error) {
      this.patch(id, (item) =>
        item.state === 'canceling'
          ? {
              ...item,
              state: 'running',
              detail: redactJobText(
                error instanceof Error
                  ? error.message
                  : 'Cancellation could not be requested. Try again.',
              ),
            }
          : item,
      );
    }
  }
}
