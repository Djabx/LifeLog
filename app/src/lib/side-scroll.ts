/** Mouse travel (px) below which a press stays a click. */
const DRAG_FROM = 5;
/** Firefox may count the wheel in lines instead of pixels. */
const LINE = 16;

/**
 * Lets a mouse scroll a row that overflows sideways (`{@attach sideScroll}`): the wheel moves it,
 * and so does dragging it. Touch and trackpads already scroll it by themselves.
 */
export function sideScroll(node: HTMLElement): () => void {
  let press: { x: number; left: number; moved: boolean } | null = null;
  let dragged = false;

  function wheel(e: WheelEvent) {
    // Ctrl + wheel zooms; a sideways wheel (trackpad, Shift) is the browser's own scroll.
    if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    const unit = e.deltaMode === 1 ? LINE : e.deltaMode === 2 ? node.clientWidth : 1;
    const before = node.scrollLeft;
    node.scrollLeft += e.deltaY * unit;
    // At either end the page scrolls on.
    if (node.scrollLeft !== before) e.preventDefault();
  }
  function down(e: PointerEvent) {
    dragged = false;
    if (e.pointerType !== 'mouse' || e.button !== 0 || node.scrollWidth <= node.clientWidth) return;
    press = { x: e.clientX, left: node.scrollLeft, moved: false };
  }
  function move(e: PointerEvent) {
    if (!press) return;
    const dx = e.clientX - press.x;
    if (!press.moved && Math.abs(dx) < DRAG_FROM) return;
    press.moved = true;
    node.scrollLeft = press.left - dx;
  }
  function up() {
    if (press?.moved) {
      dragged = true;
      // The click, if any, comes right after; the next one is a real one.
      setTimeout(() => (dragged = false));
    }
    press = null;
  }
  /** The click that ends a drag must not pick the chip under the pointer. */
  function click(e: MouseEvent) {
    if (!dragged) return;
    dragged = false;
    e.preventDefault();
    e.stopPropagation();
  }

  const off = new AbortController();
  const { signal } = off;
  node.addEventListener('wheel', wheel, { passive: false, signal });
  node.addEventListener('pointerdown', down, { signal });
  node.addEventListener('click', click, { capture: true, signal });
  window.addEventListener('pointermove', move, { signal });
  window.addEventListener('pointerup', up, { signal });
  window.addEventListener('pointercancel', up, { signal });
  return () => off.abort();
}
