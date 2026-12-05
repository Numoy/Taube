import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  claimActiveMenu,
  computeContextMenuPosition,
  computeSubmenuPosition,
  preventMenuContextMenu,
  subscribeActiveMenu,
} from '../../src/renderer/components/menuLayout';

describe('menu layout and coordination', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('places submenus to the right of their parent menu without overlapping when space permits', () => {
    const placement = computeSubmenuPosition(
      { left: 100, right: 320, top: 200, bottom: 228, width: 220, height: 28 },
      { left: 95, right: 325, top: 120, bottom: 380, width: 230, height: 260 },
      { width: 210, height: 140 },
      { width: 1200, height: 800 },
    );
    expect(placement).toEqual({
      left: 326,
      top: 194,
      maxHeight: 790,
      scroll: false,
    });
  });

  it('flips submenus to the left of their parent menu when the right edge would overflow', () => {
    const placement = computeSubmenuPosition(
      { left: 900, right: 1120, top: 200, bottom: 228, width: 220, height: 28 },
      { left: 895, right: 1125, top: 120, bottom: 380, width: 230, height: 260 },
      { width: 210, height: 140 },
      { width: 1200, height: 800 },
    );
    expect(placement).toEqual({
      left: 684,
      top: 194,
      maxHeight: 790,
      scroll: false,
    });
  });

  it('clamps submenus horizontally and enables scrolling when taller than the viewport', () => {
    const placement = computeSubmenuPosition(
      { left: 85, right: 285, top: 450, bottom: 478, width: 200, height: 28 },
      { left: 80, right: 290, top: 100, bottom: 490, width: 210, height: 390 },
      { width: 260, height: 700 },
      { width: 420, height: 500 },
    );
    expect(placement).toEqual({
      left: 155,
      top: 5,
      maxHeight: 490,
      scroll: true,
    });
  });

  it('clamps context menus inside the viewport and marks tall menus scrollable', () => {
    expect(
      computeContextMenuPosition(
        1100,
        700,
        { width: 250, height: 180 },
        { width: 1200, height: 800 },
      ),
    ).toEqual({
      left: 945,
      top: 615,
      maxHeight: 790,
      scroll: false,
    });

    expect(
      computeContextMenuPosition(20, 40, { width: 250, height: 900 }, { width: 1200, height: 600 }),
    ).toEqual({
      left: 20,
      top: 5,
      maxHeight: 590,
      scroll: true,
    });
  });

  it('notifies other open menus when a new menu claims focus and cleans up on unsubscribe', () => {
    const target = new EventTarget();
    vi.stubGlobal('window', target);

    const onMenuAOther = vi.fn();
    const onMenuBOther = vi.fn();
    const unsubscribeA = subscribeActiveMenu('menu-a', onMenuAOther);
    const unsubscribeB = subscribeActiveMenu('menu-b', onMenuBOther);

    claimActiveMenu('menu-a');
    expect(onMenuAOther).not.toHaveBeenCalled();
    expect(onMenuBOther).toHaveBeenCalledTimes(1);

    unsubscribeB();
    claimActiveMenu('menu-c');
    expect(onMenuAOther).toHaveBeenCalledTimes(1);
    expect(onMenuBOther).toHaveBeenCalledTimes(1);

    unsubscribeA();
  });

  it('prevents native and ancestor context menus except inside text inputs and textareas', () => {
    class FakeInput extends EventTarget {}
    class FakeTextArea extends EventTarget {}
    vi.stubGlobal('HTMLInputElement', FakeInput);
    vi.stubGlobal('HTMLTextAreaElement', FakeTextArea);

    const buttonEvent = {
      target: new EventTarget(),
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    preventMenuContextMenu(buttonEvent);
    expect(buttonEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(buttonEvent.stopPropagation).toHaveBeenCalledTimes(1);

    const inputEvent = {
      target: new FakeInput(),
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    preventMenuContextMenu(inputEvent);
    expect(inputEvent.preventDefault).not.toHaveBeenCalled();
    expect(inputEvent.stopPropagation).not.toHaveBeenCalled();

    const textareaEvent = {
      target: new FakeTextArea(),
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    preventMenuContextMenu(textareaEvent);
    expect(textareaEvent.preventDefault).not.toHaveBeenCalled();
    expect(textareaEvent.stopPropagation).not.toHaveBeenCalled();
  });
});
