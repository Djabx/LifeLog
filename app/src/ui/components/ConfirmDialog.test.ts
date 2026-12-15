import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { choose, confirmAction, confirmState } from '../../lib/confirm.svelte';

describe('confirm without a dialog mounted', () => {
  it('falls back on the browser confirm, and on the second question for a later choice', async () => {
    const asks: string[] = [];
    vi.stubGlobal('confirm', (m: string) => (asks.push(m), m !== 'no'));
    const two = [
      { label: 'A', value: 'a' },
      { label: 'B', value: 'b', fallback: 'more?' },
    ];
    expect(await choose('go?', two)).toBe('b');
    expect(asks).toEqual(['go?', 'more?']);
    expect(await choose('no', two)).toBeNull();
    expect(await confirmAction('go?', 'Do it')).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe('ConfirmDialog', async () => {
  const ConfirmDialog = (await vi.importActual<typeof import('./ConfirmDialog.svelte')>('./ConfirmDialog.svelte'))
    .default;

  it('names the buttons after the actions and resolves to the pressed one', async () => {
    const user = userEvent.setup();
    render(ConfirmDialog);
    expect(confirmState.hosted).toBe(true);
    const p = choose('Unlink it?', [
      { label: 'Unlink, keep', value: 'keep' },
      { label: 'Unlink and trash', value: 'trash', danger: true },
    ]);
    expect(await screen.findByText('Unlink it?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Unlink and trash' }));
    expect(await p).toBe('trash');
    expect(screen.queryByText('Unlink it?')).not.toBeInTheDocument();
  });

  it('cancels, and a new question cancels the unanswered one', async () => {
    const user = userEvent.setup();
    render(ConfirmDialog);
    const first = confirmAction('First?', 'Yes');
    await screen.findByText('First?');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await first).toBe(false);

    const old = confirmAction('Old?', 'Yes');
    const next = confirmAction('Next?', 'Yes');
    expect(await old).toBe(false);
    await user.click(await screen.findByRole('button', { name: 'Yes' }));
    expect(await next).toBe(true);
  });
});

describe('ConfirmDialog, chained questions', async () => {
  const ConfirmDialog = (await vi.importActual<typeof import('./ConfirmDialog.svelte')>('./ConfirmDialog.svelte'))
    .default;
  it('keeps a question asked right after an answer', async () => {
    const user = userEvent.setup();
    render(ConfirmDialog);
    const p = confirmAction('One?', 'Yes').then(() => confirmAction('Two?', 'Sure'));
    await user.click(await screen.findByRole('button', { name: 'Yes' }));
    expect(await screen.findByText('Two?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sure' }));
    expect(await p).toBe(true);
  });
});
