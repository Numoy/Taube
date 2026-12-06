import { listen, type Event } from '@tauri-apps/api/event';

export function listenSafely<T>(
  eventName: string,
  handler: (event: Event<T>) => void,
  onError?: (error: unknown) => void,
): () => void {
  let disposed = false;
  let stop: (() => void) | undefined;
  void listen<T>(eventName, (event) => {
    if (!disposed) handler(event);
  })
    .then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    })
    .catch((error) => {
      if (!disposed) onError?.(error);
    });
  return () => {
    disposed = true;
    stop?.();
  };
}
