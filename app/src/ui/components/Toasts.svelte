<script lang="ts">
  import { fly } from 'svelte/transition';
  import { dismiss, toasts } from '../../lib/state.svelte';

  /** Gap between the screen's top bar and the first toast, in px. */
  const GAP = 8;
  /** An upward drag longer than this, in px, dismisses a toast. */
  const SWIPE = 24;

  let top = $state<number | null>(null);

  /** Just below the visible top bar, so its buttons (back, edit, options) stay reachable. */
  function place() {
    const bar = document.querySelector('.topbar');
    const bottom = bar?.getBoundingClientRect().bottom ?? 0;
    top = bottom > 0 ? Math.round(bottom + GAP) : null;
  }

  $effect(() => {
    if (toasts.list.length === 0) return;
    place();
    // The bar shrinks or grows with rotation, and scrolls away on screens where it is not sticky.
    window.addEventListener('scroll', place, { passive: true });
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  });

  let startY = 0;
  function down(e: PointerEvent) {
    startY = e.clientY;
  }
  function up(e: PointerEvent, id: number) {
    if (startY - e.clientY > SWIPE) dismiss(id);
  }
</script>

<div class="toasts" role="status" aria-live="polite" style:top={top === null ? undefined : `${top}px`}>
  {#each toasts.list as tst (tst.id)}
    <!-- Tap or swipe up to dismiss: the keyboard has nothing to do here, the toast goes away on its own. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
      class="toast"
      data-testid="toast"
      transition:fly={{ y: -16, duration: 180 }}
      onclick={() => dismiss(tst.id)}
      onpointerdown={down}
      onpointerup={(e) => up(e, tst.id)}
    >
      {#if tst.icon}<span aria-hidden="true">{tst.icon}</span>{/if}
      <span class="grow">{tst.text}</span>
      {#if tst.action}
        <button
          class="act"
          onclick={(e) => {
            e.stopPropagation();
            tst.action!.run();
            dismiss(tst.id);
          }}
        >
          {tst.action.label}
        </button>
      {/if}
    </div>
  {/each}
</div>

<style>
  /* At the top: at the bottom, toasts hid the +1 buttons of the last tiles.
     Below the top bar rather than over it: on top of it, they hid back, edit and options.
     Floating, not pushing the page down: content jumping under the finger right after a tap invites mistaps. */
  .toasts {
    position: fixed;
    left: 50%;
    transform: translateX(-50%);
    top: calc(12px + env(safe-area-inset-top));
    z-index: 50;
    display: grid;
    gap: 8px;
    width: min(440px, calc(100vw - 32px));
  }
  .toast {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border-radius: 14px;
    background: var(--text);
    color: var(--bg);
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.25);
    cursor: pointer;
    touch-action: none;
    user-select: none;
  }
  .act {
    border: 0;
    background: none;
    color: inherit;
    font-weight: 700;
    cursor: pointer;
    text-decoration: underline;
  }
</style>
