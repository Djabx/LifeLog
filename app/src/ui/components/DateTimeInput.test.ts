import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import DateTimeInput from './DateTimeInput.svelte';
import { i18n } from '../../lib/i18n/index.svelte';

// Wednesday 18 November 2026, 10:07, local time.
const NOW = new Date(2026, 10, 18, 10, 7).getTime();

beforeEach(() => {
  i18n.lang = 'en';
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => vi.useRealTimers());

function setup(props: { value?: number; future?: boolean } = {}) {
  const user = userEvent.setup();
  render(DateTimeInput, { value: props.value ?? NOW, label: 'When', future: props.future });
  return { user };
}

/** The value as the summary shows it. */
const summary = () =>
  screen
    .getByRole('button', { name: /^When :/ })
    .getAttribute('aria-label')!
    .replace('When : ', '');

describe('DateTimeInput', () => {
  it('picks a day, an hour and minutes', async () => {
    const { user } = setup();
    expect(summary()).toBe('Wed, 18 Nov 2026 · 10:07');
    await user.click(screen.getByRole('button', { name: /^When :/ }));
    await user.click(screen.getByRole('button', { name: /^Monday,? 16 November 2026$/ }));
    await user.click(screen.getByRole('button', { name: '21' }));
    await user.click(screen.getByRole('button', { name: ':45' }));
    expect(summary()).toBe('Mon, 16 Nov 2026 · 21:45');
    await user.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByRole('button', { name: ':45' })).not.toBeInTheDocument();
  });

  it('moves between months, then jumps years away', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: /^When :/ }));
    await user.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(screen.getByRole('group', { name: 'October 2026' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next month' }));
    await user.click(screen.getByRole('button', { name: 'Next month' }));
    expect(screen.getByRole('group', { name: 'December 2026' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Choose month and year' }));
    await user.click(screen.getByRole('button', { name: 'Previous year' }));
    await user.click(screen.getByRole('button', { name: 'Next year' }));
    await user.click(screen.getByRole('button', { name: 'Previous year' }));
    await user.click(screen.getByRole('button', { name: 'Choose year' }));
    expect(screen.getByText('2007 – 2026')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Earlier years' }));
    expect(screen.getByText('1987 – 2006')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Later years' }));
    await user.click(screen.getByRole('button', { name: 'Later years' }));
    await user.click(screen.getByRole('button', { name: 'Earlier years' }));
    await user.click(screen.getByRole('button', { name: 'Earlier years' }));
    await user.click(screen.getByRole('button', { name: '1990' }));
    await user.click(screen.getByRole('button', { name: 'Mar' }));
    expect(screen.getByRole('group', { name: 'March 1990' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Thursday,? 8 March 1990$/ }));
    expect(summary()).toBe('Thu, 8 Mar 1990 · 10:07');
  });

  it('offers shortcuts to the past', async () => {
    const { user } = setup({ value: NOW - 5 * 86_400_000 });
    await user.click(screen.getByRole('button', { name: 'Yesterday' }));
    expect(summary()).toBe('Tue, 17 Nov 2026 · 10:07');
    await user.click(screen.getByRole('button', { name: '1 h ago' }));
    expect(summary()).toBe('Wed, 18 Nov 2026 · 09:07');
    await user.click(screen.getByRole('button', { name: 'Now' }));
    expect(summary()).toBe('Wed, 18 Nov 2026 · 10:07');
  });

  it('offers shortcuts to the future', async () => {
    const { user } = setup({ future: true, value: NOW + 3_600_000 });
    await user.click(screen.getByRole('button', { name: 'Tonight' }));
    expect(summary()).toBe('Wed, 18 Nov 2026 · 20:00');
    await user.click(screen.getByRole('button', { name: 'Tomorrow' }));
    expect(summary()).toBe('Thu, 19 Nov 2026 · 20:00');
    await user.click(screen.getByRole('button', { name: 'Saturday' }));
    expect(summary()).toBe('Sat, 21 Nov 2026 · 20:00');
  });

  it('drops the shortcuts that make no sense late on a Friday', async () => {
    vi.setSystemTime(new Date(2026, 10, 20, 22, 0));
    setup({ future: true });
    expect(screen.queryByRole('button', { name: 'Tonight' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Saturday' })).not.toBeInTheDocument();
  });
});
