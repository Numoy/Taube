import { useEffect, useRef } from 'react';

export function useDialogFocus<T extends HTMLElement>(open: boolean) {
  const dialog = useRef<T>(null);
  const previous = useRef<HTMLElement | null>(
    open && typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );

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

  useEffect(() => {
    if (!open || !dialog.current) return;
    const root = dialog.current;
    const returnTarget =
      previous.current ??
      (document.activeElement instanceof HTMLElement && !root.contains(document.activeElement)
        ? document.activeElement
        : null);
    const controls = () =>
      [
        ...root.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],summary,[tabindex="0"]',
        ),
      ].filter(
        (element) =>
          element.getClientRects().length > 0 && !element.closest('[inert],fieldset:disabled'),
      );
    if (!root.contains(document.activeElement)) (controls()[0] ?? root).focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented) return;
      const elements = controls();
      if (!elements.length) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = elements[0],
        last = elements.at(-1)!;
      if (
        event.shiftKey &&
        (document.activeElement === first || !root.contains(document.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || !root.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', trap, true);
    return () => {
      document.removeEventListener('keydown', trap, true);
      requestAnimationFrame(() => {
        if (returnTarget?.isConnected && document.activeElement === document.body)
          returnTarget.focus();
      });
    };
  }, [open]);

  return dialog;
}
