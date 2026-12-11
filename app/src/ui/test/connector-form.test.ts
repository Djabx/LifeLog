/** The account form built from a connector's manifest. */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import Host from './ConnectorFormHost.svelte';
import { formDefaults, type Form } from '../../lib/connectors/manifest';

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

describe('ConnectorForm: choices, variants and notes', () => {
  const choiceForm: Form = {
    fields: [
      {
        key: 'kind',
        type: 'choice',
        label: 'accounts.kind',
        hide_label: true,
        options: [
          { value: 'github', label: 'forge.kind.github', icon: '🐙', set: { instance: 'https://github.com' } },
          { value: 'forgejo', label: 'forge.kind.forgejo', set: { instance: '' } },
        ],
      },
      {
        key: 'instance',
        type: 'text',
        label: 'forge.instance',
        placeholder: 'https://github.com',
        variants: [{ when: { field: 'kind', in: ['forgejo'] }, placeholder: 'git.example.org', required: true }],
      },
      {
        key: 'token',
        type: 'secret',
        label: 'forge.token',
        link: { label: 'forge.tokenLink', hook: 'forge.token' },
        variants: [{ when: { field: 'kind', in: ['forgejo'] }, help: 'forge.tokenHelp.forgejo' }],
      },
      {
        key: 'only-forgejo',
        type: 'note',
        help: 'forge.privacy',
        tone: 'warn',
        show_when: { field: 'kind', in: ['forgejo'] },
      },
    ],
  };

  it('picks one button, sets what it carries, and follows the variants and conditions', async () => {
    const user = userEvent.setup();
    render(Host, { props: { form: choiceForm, initial: formDefaults(choiceForm) } });
    expect(screen.getByRole('button', { name: /GitHub/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Instance address')).toHaveValue('https://github.com');
    expect(screen.getByLabelText('Instance address')).toHaveAttribute('placeholder', 'https://github.com');
    expect(screen.getByTestId('valid').textContent).toBe('valid');
    expect(screen.queryByText(/stays encrypted on your server/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Forgejo / Gitea' }));
    expect(screen.getByRole('button', { name: 'Forgejo / Gitea' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Instance address')).toHaveValue('');
    expect(screen.getByLabelText('Instance address')).toHaveAttribute('placeholder', 'git.example.org');
    expect(screen.getByText(/stays encrypted on your server/)).toBeInTheDocument();
    expect(screen.getByText(/read:repository/)).toBeInTheDocument();
    // Forgejo needs its address (required by the variant).
    expect(screen.getByTestId('valid').textContent).toBe('invalid');
    await user.type(screen.getByLabelText('Instance address'), 'git.example.org');
    expect(screen.getByTestId('valid').textContent).toBe('valid');
  });

  it('draws a link worked out from what is typed', async () => {
    const user = userEvent.setup();
    render(Host, { props: { form: choiceForm, initial: formDefaults(choiceForm) } });
    expect(screen.getByRole('link', { name: /Create a token on github.com/ })).toHaveAttribute(
      'href',
      expect.stringContaining('github.com/settings/personal-access-tokens'),
    );
    await user.click(screen.getByRole('button', { name: 'Forgejo / Gitea' }));
    expect(screen.queryByRole('link')).toBeNull();
    await user.type(screen.getByLabelText('Instance address'), 'git.example.org');
    expect(screen.getByRole('link', { name: /Create a token on git.example.org/ })).toHaveAttribute(
      'href',
      'https://git.example.org/user/settings/applications',
    );
  });
});
