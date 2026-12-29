import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sideScroll } from './side-scroll';

let row: HTMLElement;
let chip: HTMLButtonElement;
let stop: () => void;
const picked = vi.fn();

/** jsdom has no layout: a 300 px row holding 500 px of chips. */
beforeEach(() => {
  row = document.createElement('nav');
  chip = document.createElement('button');
  chip.addEventListener('click', picked);
  row.append(chip);
  document.body.append(row);
  let left = 0;
  Object.defineProperties(row, {
    clientWidth: { value: 300, configurable: true },
    scrollWidth: { value: 500, configurable: true },
    scrollLeft: { get: () => left, set: (v: number) => (left = Math.min(200, Math.max(0, v))) },
  });
  stop = sideScroll(row);
});
afterEach(() => {
  stop();
  row.remove();
  picked.mockClear();
});

/** True when the row kept the wheel for itself. */
function wheel(init: WheelEventInit): boolean {
  return !chip.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }));
}
function pointer(type: string, clientX: number, pointerType = 'mouse') {
  const e = new MouseEvent(type, { bubbles: true, clientX, button: 0 });
  Object.defineProperty(e, 'pointerType', { value: pointerType });
  chip.dispatchEvent(e);
}

describe('sideScroll', () => {
  it('moves the row with the wheel and gives it back to the page at the end', () => {
    expect(wheel({ deltaY: 120 })).toBe(true);
    expect(row.scrollLeft).toBe(120);
    expect(wheel({ deltaY: 120 })).toBe(true);
    expect(row.scrollLeft).toBe(200);
    expect(wheel({ deltaY: 120 })).toBe(false);
    expect(wheel({ deltaY: -3, deltaMode: 1 })).toBe(true);
    expect(row.scrollLeft).toBe(152);
  });

  it('leaves zoom and sideways wheels to the browser', () => {
    expect(wheel({ deltaY: 120, ctrlKey: true })).toBe(false);
    expect(wheel({ deltaY: 120, shiftKey: true })).toBe(false);
    expect(wheel({ deltaX: 50, deltaY: 4 })).toBe(false);
    expect(row.scrollLeft).toBe(0);
  });

  it('drags the row with the mouse without picking a chip', () => {
    pointer('pointerdown', 250);
    pointer('pointermove', 150);
    pointer('pointerup', 150);
    chip.click();
    expect(row.scrollLeft).toBe(100);
    expect(picked).not.toHaveBeenCalled();
    chip.click();
    expect(picked).toHaveBeenCalledOnce();
  });

  it('forgets a drag that ended with no click', async () => {
    pointer('pointerdown', 250);
    pointer('pointermove', 150);
    pointer('pointerup', 150);
    await new Promise((r) => setTimeout(r));
    chip.click();
    expect(picked).toHaveBeenCalledOnce();
  });

  it('keeps a press that barely moves as a click, and leaves touch alone', () => {
    pointer('pointerdown', 250);
    pointer('pointermove', 247);
    pointer('pointerup', 247);
    chip.click();
    expect(picked).toHaveBeenCalledOnce();
    pointer('pointerdown', 250, 'touch');
    pointer('pointermove', 150, 'touch');
    pointer('pointerup', 150, 'touch');
    expect(row.scrollLeft).toBe(0);
  });

  it('stops listening once detached', () => {
    stop();
    expect(wheel({ deltaY: 120 })).toBe(false);
    expect(row.scrollLeft).toBe(0);
  });
});
