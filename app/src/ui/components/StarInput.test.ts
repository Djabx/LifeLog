import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import StarInput from './StarInput.svelte';

describe('StarInput', () => {
  it('picks a rating, clears it on a second tap, and has a 0', async () => {
    const user = userEvent.setup();
    render(StarInput, { value: null, label: 'Rating' });
    const checked = () => screen.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true');
    expect(checked()).toHaveLength(0);
    await user.click(screen.getByRole('radio', { name: '3 of 5 stars' }));
    expect(checked().map((r) => r.getAttribute('aria-label'))).toEqual(['3 of 5 stars']);
    expect(screen.getByText('3/5')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: '3 of 5 stars' }));
    expect(screen.getByText('Not rated')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: '0 stars' }));
    expect(screen.getByText('0/5')).toBeInTheDocument();
  });
});
