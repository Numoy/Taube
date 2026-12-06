import {
  Component,
  Suspense,
  lazy,
  useEffect,
  useState,
  type ComponentType,
  type ErrorInfo,
  type LazyExoticComponent,
  type ReactNode,
} from 'react';
import { DialogOpenerContext } from './useDialogFocus';

export class DialogErrorBoundary extends Component<
  { children: ReactNode },
  { error: string | null }
> {
  state: { error: string | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return {
      error:
        (error instanceof Error ? error.message.trim() : '') ||
        'The dialog could not be displayed.',
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('BirdSQL dialog render error:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="modal-backdrop">
          <div
            className="confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-label="Dialog error"
          >
            <h2>Dialog unavailable</h2>
            <p>{this.state.error}</p>
            <div className="dialog-actions">
              <button
                type="button"
                className="subtle-button"
                onClick={() => this.setState({ error: null })}
              >
                Retry
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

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
      <DialogErrorBoundary>
        <Suspense fallback={null}>{children}</Suspense>
      </DialogErrorBoundary>
    </DialogOpenerContext.Provider>
  );
}
