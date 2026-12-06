import { createContext, useContext, useEffect, useLayoutEffect, useRef } from 'react';

export const DialogOpenerContext = createContext<HTMLElement | null>(null);

const activeDialogs: HTMLElement[] = [];

export function useDialogOpener(): HTMLElement | null {
  return (
    useContext(DialogOpenerContext) ??
    (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null)
  );
}

export function useDialogFocus<T extends HTMLElement>(
  open: boolean,
  options?: { initialFocus?: string; scopeSelector?: string; onEscape?: () => void },
) {
  const dialog = useRef<T>(null);
  const opener = useDialogOpener();
  const previous = useRef<HTMLElement | null>(open ? opener : null);
  const optionsRef = useRef(options);

  useLayoutEffect(() => {
    optionsRef.current = options;
  });

  useEffect(() => {
    if (open) return;
    const remember = () => {
      previous.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    };
    remember();
    document.addEventListener('focusin', remember);
    return () => document.removeEventListener('focusin', remember);
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !dialog.current) return;
    const root = dialog.current;
    activeDialogs.push(root);
    const isTopmost = () => activeDialogs.at(-1) === root;
    const returnTarget =
      previous.current ??
      (document.activeElement instanceof HTMLElement && !root.contains(document.activeElement)
        ? document.activeElement
        : null);
    const scope = () =>
      (optionsRef.current?.scopeSelector
        ? root.querySelector<HTMLElement>(optionsRef.current.scopeSelector)
        : null) ?? root;
    const controls = () =>
      [
        ...scope().querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],summary,[tabindex="0"]',
        ),
      ].filter(
        (element) =>
          element.getClientRects().length > 0 && !element.closest('[inert],fieldset:disabled'),
      );
    if (!root.contains(document.activeElement)) {
      const initial = optionsRef.current?.initialFocus
        ? root.querySelector<HTMLElement>(optionsRef.current.initialFocus)
        : null;
      (initial ?? controls()[0] ?? root).focus();
    }
    const trap = (event: KeyboardEvent) => {
      if (!isTopmost() || event.key !== 'Tab' || event.defaultPrevented) return;
      const targetScope = scope();
      const elements = controls();
      if (!elements.length) {
        event.preventDefault();
        targetScope.focus();
        return;
      }
      const first = elements[0],
        last = elements.at(-1)!;
      if (
        event.shiftKey &&
        (document.activeElement === first || !targetScope.contains(document.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || !targetScope.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (
        !isTopmost() ||
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        !optionsRef.current?.onEscape
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      optionsRef.current.onEscape();
    };
    document.addEventListener('keydown', trap, true);
    document.addEventListener('keydown', handleEscape);
    return () => {
      const index = activeDialogs.lastIndexOf(root);
      if (index >= 0) activeDialogs.splice(index, 1);
      document.removeEventListener('keydown', trap, true);
      document.removeEventListener('keydown', handleEscape);
      requestAnimationFrame(() => {
        if (returnTarget?.isConnected && document.activeElement === document.body)
          returnTarget.focus();
      });
    };
  }, [open]);

  return dialog;
}
