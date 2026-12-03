import type { CompletionLearningState, Reply } from '../../shared/types';

export interface CompletionSelection {
  scope: string;
  context: string;
  candidate: string;
  selectionId: string;
}
export interface CompletionLearningApi {
  loadCompletionLearning(): Promise<Reply<CompletionLearningState>>;
  recordCompletionSelection(
    scope: string,
    context: string,
    candidate: string,
    selectionId: string,
  ): Promise<Reply<CompletionLearningState>>;
  configureCompletionLearning(
    enabled: boolean | null,
    reset: boolean,
  ): Promise<Reply<CompletionLearningState>>;
}
export interface CompletionPersonalization {
  score(context: string, candidate: string): number;
  select(context: string, candidate: string): void;
}
export function completionFingerprint(value: unknown): string {
  const text = JSON.stringify(value);
  const hashes = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  for (let at = 0; at < text.length; at++)
    for (let lane = 0; lane < hashes.length; lane++)
      hashes[lane] = Math.imul(hashes[lane] ^ text.charCodeAt(at), 0x01000193 + lane * 2);
  return hashes.map((hash) => (hash >>> 0).toString(16).padStart(8, '0')).join('');
}
const empty = (): CompletionLearningState => ({
  version: 1,
  revision: 0,
  enabled: true,
  contexts: [],
  seen: [],
});
const key = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
function valid(value: CompletionLearningState): boolean {
  return (
    value?.version === 1 &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 0 &&
    typeof value.enabled === 'boolean' &&
    Array.isArray(value.contexts) &&
    value.contexts.length <= 256 &&
    Array.isArray(value.seen) &&
    value.seen.length <= 64 &&
    value.seen.every(key) &&
    value.contexts.every(
      (context) =>
        !!context &&
        key(context.scope) &&
        key(context.context) &&
        Number.isSafeInteger(context.sequence) &&
        context.sequence >= 0 &&
        Array.isArray(context.recent) &&
        context.recent.length <= 7 &&
        context.recent.every(key) &&
        Array.isArray(context.values) &&
        context.values.length <= 64 &&
        context.values.every(
          (value) =>
            !!value &&
            key(value.candidate) &&
            Number.isSafeInteger(value.lastUsed) &&
            value.lastUsed >= 0 &&
            value.lastUsed <= context.sequence,
        ),
    )
  );
}
export function applyCompletionSelection(
  state: CompletionLearningState,
  selection: CompletionSelection,
): CompletionLearningState {
  if (!state.enabled || state.seen.includes(selection.selectionId)) return state;
  const previous = state.contexts.find(
    (value) => value.scope === selection.scope && value.context === selection.context,
  );
  const sequence = (previous?.sequence ?? 0) + 1;
  const context = {
    scope: selection.scope,
    context: selection.context,
    sequence,
    recent: [...(previous?.recent ?? []), selection.candidate].slice(-7),
    values: [
      ...(previous?.values ?? []).filter(
        (value) => value.candidate !== selection.candidate && sequence - value.lastUsed < 10_000,
      ),
      { candidate: selection.candidate, lastUsed: sequence },
    ].slice(-64),
  };
  return {
    ...state,
    revision: state.revision + 1,
    contexts: [...state.contexts.filter((value) => value !== previous), context].slice(-256),
    seen: [...state.seen, selection.selectionId].slice(-64),
  };
}
export class CompletionLearningStore {
  state = empty();
  ready = false;
  busy = false;
  error = '';
  private pending: CompletionSelection[] = [];
  private queue: Promise<void> = Promise.resolve();
  private listeners = new Set<() => void>();
  private scores = new Map<string, Map<string, number>>();
  constructor(private api: CompletionLearningApi) {}
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private changed() {
    this.scores.clear();
    for (const listener of this.listeners) listener();
  }
  accept(state: CompletionLearningState) {
    if (!valid(state)) {
      this.error =
        'Completion learning data could not be read. Reset learned completions to recover.';
      this.ready = false;
      this.changed();
      return;
    }
    if (!this.ready || state.revision >= this.state.revision) {
      this.state = state;
      this.ready = true;
      this.error = '';
      this.changed();
    }
  }
  async load() {
    const revision = this.state.revision;
    const response = await this.api.loadCompletionLearning();
    if (
      this.ready &&
      this.state.revision > revision &&
      (!response.ok || response.value.revision < this.state.revision)
    )
      return;
    if (response.ok) this.accept(response.value);
    else {
      this.error = response.error.message;
      this.ready = false;
      this.changed();
    }
  }
  snapshot() {
    return this.pending.reduce(applyCompletionSelection, this.state);
  }
  scope(scope: string): CompletionPersonalization {
    return {
      score: (context, candidate) => {
        if (!this.ready || this.busy || !this.state.enabled) return 0;
        const cacheKey = scope + context;
        let scores = this.scores.get(cacheKey);
        if (!scores) {
          scores = new Map();
          const bucket = this.snapshot().contexts.find(
            (value) => value.scope === scope && value.context === context,
          );
          for (const stamp of bucket?.values ?? []) {
            const recency = bucket!.sequence - stamp.lastUsed;
            if (recency >= 10_000) continue;
            const count = bucket!.recent.filter((value) => value === stamp.candidate).length;
            scores.set(stamp.candidate, Math.min(20, 18 / (1 + recency) + (count * 2) / 7));
          }
          this.scores.set(cacheKey, scores);
        }
        return scores.get(candidate) ?? 0;
      },
      select: (context, candidate) => {
        if (!this.ready || this.busy || !this.state.enabled) return;
        const selection = {
          scope,
          context,
          candidate,
          selectionId: crypto.randomUUID().replaceAll('-', ''),
        };
        this.pending.push(selection);
        this.changed();
        this.queue = this.queue.then(async () => {
          try {
            const response = await this.api.recordCompletionSelection(
              scope,
              context,
              candidate,
              selection.selectionId,
            );
            this.pending = this.pending.filter((value) => value !== selection);
            if (response.ok) this.accept(response.value);
            else {
              this.error = `The selected completion could not be remembered. ${response.error.message}`;
              this.changed();
            }
          } catch {
            this.pending = this.pending.filter((value) => value !== selection);
            this.error = 'The selected completion could not be remembered.';
            this.changed();
          }
        });
      },
    };
  }
  async configure(enabled: boolean | null, reset = false) {
    if (this.busy) return;
    this.busy = true;
    this.changed();
    const operation = this.queue.then(async () => {
      try {
        const response = await this.api.configureCompletionLearning(enabled, reset);
        if (response.ok) this.accept(response.value);
        else {
          this.error = response.error.message;
          this.changed();
        }
      } catch {
        this.error = 'Completion learning settings could not be saved.';
        this.changed();
      } finally {
        this.busy = false;
        this.changed();
      }
    });
    this.queue = operation;
    await operation;
  }
  flush() {
    return this.queue;
  }
}
