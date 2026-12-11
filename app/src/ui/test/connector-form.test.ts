/** The account form built from a connector's manifest. */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import Host from './ConnectorFormHost.svelte';
import type { Form } from '../../lib/connectors/manifest';

const form: Form = {
  intro: 'lichess.server.help',
  outro: 'lichess.rate.help',
  fields: [
    { key: 'username', type: 'text', label: 'lichess.user', required: true, maxlength: 30 },
    {
      key: 'token',
      type: 'secret',
      label: 'lichess.token',
      help: 'lichess.token.help',
      help_stored: 'lichess.server.tokenKept',
      link: { label: 'lichess.token.make', url: 'https://example.org/token' },
    },
    { key: 'games', type: 'checkbox', label: 'lichess.server.games', icon: '♟️', default: true },
    {
      key: 'puzzles',
      type: 'checkbox',
      label: 'lichess.server.puzzles',
      needs: { field: 'token', message: 'lichess.needToken' },
    },
  ],
  at_least_one: [['games', 'puzzles']],
};

function setup(initial: Record<string, string | boolean>, stored: Record<string, boolean> = {}) {
  const view = render(Host, { props: { form, initial, stored } });
  const valid = () => screen.getByTestId('valid').textContent;
  return { valid, view };
}

describe('ConnectorForm', () => {
  it('shows the fields, their help and a link, from the manifest alone', () => {
    setup({ username: '', token: '', games: true, puzzles: false });
    expect(screen.getByLabelText('Lichess username')).toHaveAttribute('maxlength', '30');
    expect(screen.getByLabelText(/Personal token/)).toHaveAttribute('type', 'password');
    expect(screen.getByRole('link', { name: 'Create a token on Lichess' })).toHaveAttribute(
      'href',
      'https://example.org/token',
    );
    expect(screen.getByText(/The server reads your Lichess account/)).toBeInTheDocument();
    expect(screen.getByText(/The tracker shows this month/)).toBeInTheDocument();
  });

  it('says a secret is already kept when the server has it', () => {
    setup({ username: 'alex', token: '', games: true, puzzles: false }, { token: true });
    expect(screen.getByText(/Token saved on the server/)).toBeInTheDocument();
  });

  it('is valid once the required fields are filled and a checkbox is on', async () => {
    const user = userEvent.setup();
    const { valid } = setup({ username: '', token: '', games: true, puzzles: false });
    expect(valid()).toBe('invalid');
    await user.type(screen.getByLabelText('Lichess username'), 'alex');
    expect(valid()).toBe('valid');
    await user.click(screen.getByRole('checkbox', { name: /Read my games/ }));
    expect(valid()).toBe('invalid');
  });

  it('wants a secret for a checkbox that needs it, unless the server already keeps it', async () => {
    const user = userEvent.setup();
    const first = setup({ username: 'alex', token: '', games: true, puzzles: false });
    await user.click(screen.getByRole('checkbox', { name: /Read my puzzles/ }));
    expect(screen.getByText('Add a token to read puzzles.')).toBeInTheDocument();
    expect(first.valid()).toBe('invalid');
    await user.type(screen.getByLabelText(/Personal token/), 'lip_x');
    expect(screen.queryByText('Add a token to read puzzles.')).toBeNull();
    expect(first.valid()).toBe('valid');
    first.view.unmount();
    const kept = setup({ username: 'alex', token: '', games: true, puzzles: true }, { token: true });
    expect(screen.queryByText('Add a token to read puzzles.')).toBeNull();
    expect(kept.valid()).toBe('valid');
  });
});
