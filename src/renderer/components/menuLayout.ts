export interface MenuRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface MenuSize {
  width: number;
  height: number;
}

export interface MenuPlacement {
  left: number;
  top: number;
  maxHeight: number;
  scroll: boolean;
}

export const ACTIVE_MENU_EVENT = 'birdsql-menu-open';

export function computeContextMenuPosition(
  x: number,
  y: number,
  menuSize: MenuSize,
  viewport: MenuSize,
  margin = 5,
): MenuPlacement {
  const maxHeight = Math.max(80, viewport.height - margin * 2);
  const effectiveHeight = Math.min(menuSize.height, maxHeight);
  const left = Math.max(margin, Math.min(x, viewport.width - menuSize.width - margin));
  const top = Math.max(margin, Math.min(y, viewport.height - effectiveHeight - margin));
  return {
    left,
    top,
    maxHeight,
    scroll: menuSize.height > maxHeight,
  };
}

export function computeSubmenuPosition(
  anchorRect: MenuRect,
  parentRect: MenuRect,
  submenuSize: MenuSize,
  viewport: MenuSize,
  gap = 1,
  margin = 5,
): MenuPlacement {
  const maxHeight = Math.max(80, viewport.height - margin * 2);
  const effectiveHeight = Math.min(submenuSize.height, maxHeight);
  const rightLeft = parentRect.right + gap;
  const leftLeft = parentRect.left - submenuSize.width - gap;
  let left: number;
  if (rightLeft + submenuSize.width <= viewport.width - margin) {
    left = rightLeft;
  } else if (leftLeft >= margin) {
    left = leftLeft;
  } else {
    const preferred = viewport.width - parentRect.right >= parentRect.left ? rightLeft : leftLeft;
    left = Math.max(margin, Math.min(preferred, viewport.width - submenuSize.width - margin));
  }
  const top = Math.max(
    margin,
    Math.min(anchorRect.top - 6, viewport.height - effectiveHeight - margin),
  );
  return {
    left,
    top,
    maxHeight,
    scroll: submenuSize.height > maxHeight,
  };
}

export function claimActiveMenu(token: string) {
  if (typeof window !== 'undefined')
    window.dispatchEvent(new CustomEvent<string>(ACTIVE_MENU_EVENT, { detail: token }));
}

export function subscribeActiveMenu(token: string, onOtherOpen: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (event: Event) => {
    if ((event as CustomEvent<string>).detail !== token) onOtherOpen();
  };
  window.addEventListener(ACTIVE_MENU_EVENT, listener);
  return () => window.removeEventListener(ACTIVE_MENU_EVENT, listener);
}

export function preventMenuContextMenu(event: {
  target: EventTarget | null;
  preventDefault(): void;
  stopPropagation(): void;
}) {
  if (
    (typeof HTMLInputElement !== 'undefined' && event.target instanceof HTMLInputElement) ||
    (typeof HTMLTextAreaElement !== 'undefined' && event.target instanceof HTMLTextAreaElement)
  )
    return;
  event.preventDefault();
  event.stopPropagation();
}
