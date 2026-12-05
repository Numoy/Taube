import {
  Suspense,
  lazy,
  useEffect,
  useState,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from 'react';
import { DialogOpenerContext } from './useDialogFocus';

export function lazyNamed<M, K extends keyof M & string>(
  loader: () => Promise<M>,
  name: K,
): LazyExoticComponent<M[K] extends ComponentType<infer P> ? ComponentType<P> : never> {
  return lazy(() =>
    loader().then((module) => ({
      default: module[name] as unknown as M[K] extends ComponentType<infer P>
        ? ComponentType<P>
        : never,
    })),
  );
}

export function LazyDialog({ children }: { children: ReactNode }) {
  const [opener] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  useEffect(() => {
    return () => {
      requestAnimationFrame(() => {
        if (opener?.isConnected && document.activeElement === document.body) opener.focus();
      });
    };
  }, [opener]);
  return (
    <DialogOpenerContext.Provider value={opener}>
      <Suspense fallback={null}>{children}</Suspense>
    </DialogOpenerContext.Provider>
  );
}
