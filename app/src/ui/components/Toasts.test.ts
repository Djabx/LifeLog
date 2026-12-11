import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import Toasts from './Toasts.svelte';
import { toast, toasts } from '../../lib/state.svelte';

/** A top bar whose bottom edge sits at `bottom` px. */
function topbar(bottom: number) {
  const bar = document.createElement('header');
  bar.className = 'topbar';
  bar.getBoundingClientRect = () => ({
    top: 0,
    bottom,
    left: 0,
    right: 400,
    width: 400,
    height: bottom,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  document.body.prepend(bar);
  return bar;
}

afterEach(() => {
  toasts.list = [];
  document.querySelectorAll('.topbar').forEach((b) => b.remove());
});

const container = () => screen.getByRole('status');

describe('Toasts', () => {
  it('sits just below the top bar, so its buttons stay reachable', async () => {
    topbar(64);
    render(Toasts);
    toast('Coffee: logged', {}, 0);
    await screen.findByText('Coffee: logged');
    expect(container().style.top).toBe('72px');
  });

  it('follows the top bar when the page scrolls or resizes', async () => {
    const bar = topbar(64);
    render(Toasts);
    toast('Coffee: logged', {}, 0);
    await screen.findByText('Coffee: logged');
    bar.getBoundingClientRect = () => ({
      top: -64,
      bottom: 0,
      left: 0,
      right: 400,
      width: 400,
      height: 64,
      x: 0,
      y: -64,
      toJSON: () => ({}),
    });
    window.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(container().style.top).toBe(''));
    bar.getBoundingClientRect = () => ({
      top: 0,
      bottom: 90,
      left: 0,
      right: 400,
      width: 400,
      height: 90,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    window.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(container().style.top).toBe('98px'));
  });

  it('falls back to the top of the screen without a top bar', async () => {
    render(Toasts);
    toast('Saved', {}, 0);
    await screen.findByText('Saved');
    expect(container().style.top).toBe('');
  });

  it('goes away when tapped', async () => {
    const user = userEvent.setup();
    render(Toasts);
    toast('Saved', {}, 0);
    await user.click(await screen.findByText('Saved'));
    expect(toasts.list).toHaveLength(0);
  });

  it('goes away when swiped up, not on a small drag', async () => {
    render(Toasts);
    toast('Saved', {}, 0);
    const el = (await screen.findByText('Saved')).closest('.toast')!;
    await fireEvent.pointerDown(el, { clientY: 100 });
    await fireEvent.pointerUp(el, { clientY: 90 });
    expect(toasts.list).toHaveLength(1);
    await fireEvent.pointerDown(el, { clientY: 100 });
    await fireEvent.pointerUp(el, { clientY: 60 });
    expect(toasts.list).toHaveLength(0);
  });

  it('runs its action once, then goes away', async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    render(Toasts);
    toast('Coffee: logged', { action: { label: 'Undo', run } }, 0);
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(run).toHaveBeenCalledOnce();
    expect(toasts.list).toHaveLength(0);
  });
});
