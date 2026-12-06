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
import { DialogOpenerContext, useDialogFocus } from './useDialogFocus';

function DialogErrorFallback({
  error,
  onClose,
  onRetry,
}: {
  error: string;
  onClose(): void;
  onRetry(): void;
}) {
  const dialog = useDialogFocus<HTMLDivElement>(true, { onEscape: onClose });
  return (
    <div className="modal-backdrop">
      <div
        ref={dialog}
        tabIndex={-1}
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-label="Dialog error"
      >
        <h2>Dialog unavailable</h2>
        <p>{error}</p>
        <div className="dialog-actions">
          <button type="button" className="subtle-button" onClick={onClose}>
            Close
          </button>
          <button type="button" className="subtle-button" onClick={onRetry}>
            Retry
          </button>
        </div>
      </div>
    </div>
  );
}

export class DialogErrorBoundary extends Component<
  { children: ReactNode; onClose(): void },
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
        <DialogErrorFallback
          error={this.state.error}
          onClose={this.props.onClose}
          onRetry={() => this.setState({ error: null })}
        />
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

export function LazyDialog({ children, onClose }: { children: ReactNode; onClose(): void }) {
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
      <DialogErrorBoundary onClose={onClose}>
        <Suspense fallback={null}>{children}</Suspense>
      </DialogErrorBoundary>
    </DialogOpenerContext.Provider>
  );
}
