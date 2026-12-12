/** Adding an account from a manifest `form`: the body sent, what is emptied, the error shown. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import AccountForm from '../components/AccountForm.svelte';
import { MANIFESTS } from '../../lib/connectors/manifest';
import { FakeServer, json } from '../../test/server';

let server: FakeServer;
let sent: unknown[];

beforeEach(() => {
  server = new FakeServer();
  server.install();
  sent = [];
});

describe('AccountForm', () => {
  it('sends the body the manifest describes, with its transforms, and hands the answer back', async () => {
    server.handlers.push(({ url, method, body }) => {
      if (url.pathname !== '/api/v1/connectors/calendar/accounts' || method !== 'POST') return undefined;
      sent.push(body);
      return json({ account: { id: 'a1' } }, 201);
    });
    const user = userEvent.setup();
    const created = vi.fn();
    render(AccountForm, { props: { form: MANIFESTS.calendar.form!, oncreated: created } });
    const add = screen.getByRole('button', { name: 'Add the account' });
    expect(add).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /Other/ }));
    await user.type(screen.getByLabelText('CalDAV server address'), '  https://cloud.example.org/dav ');
    await user.type(screen.getByRole('textbox', { name: 'Username' }), ' me ');
    await user.type(screen.getByLabelText('Password'), ' secret ');
    expect(add).toBeEnabled();
    await user.click(add);
    await waitFor(() => expect(created).toHaveBeenCalledWith({ account: { id: 'a1' } }));
    expect(sent).toEqual([
      { service: 'other', server: 'https://cloud.example.org/dav', username: 'me', password: 'secret', url: '' },
    ]);
    // The secret is emptied once it worked.
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('shows why the server refused, and forgets it once something is typed', async () => {
    server.handlers.push(({ url, method }) =>
      url.pathname === '/api/v1/connectors/forge/accounts' && method === 'POST'
        ? json({ error: 'token refused' }, 400)
        : undefined,
    );
    const user = userEvent.setup();
    const created = vi.fn();
    const cancel = vi.fn();
    render(AccountForm, { props: { form: MANIFESTS.forge.form!, oncreated: created, oncancel: cancel } });
    await user.type(screen.getByLabelText('Access token (read-only)'), 'bad');
    await user.click(screen.getByRole('button', { name: 'Add the account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('token refused');
    expect(created).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Access token (read-only)'), 'x');
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancel).toHaveBeenCalled();
  });

  it('sends iCloud to its own server, and a forge with the address made complete', async () => {
    server.handlers.push(({ url, method, body }) => {
      if (method !== 'POST' || !url.pathname.endsWith('accounts')) return undefined;
      sent.push(body);
      return json(
        url.pathname.includes('forge') ? { account: { id: 'f1' }, repos: 2 } : { account: { id: 'c1' } },
        201,
      );
    });
    const user = userEvent.setup();
    const created = vi.fn();
    const cal = render(AccountForm, { props: { form: MANIFESTS.calendar.form!, oncreated: created } });
    await user.type(screen.getByRole('textbox', { name: 'Apple Account' }), 'me@icloud.com');
    await user.type(screen.getByLabelText('App-specific password'), 'abcd');
    await user.click(screen.getByRole('button', { name: 'Add the account' }));
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    cal.unmount();
    render(AccountForm, { props: { form: MANIFESTS.forge.form!, oncreated: created } });
    expect(screen.getByRole('button', { name: 'Add the account' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /Forgejo/ }));
    await user.type(screen.getByLabelText('Instance address'), 'git.example.org/');
    await user.type(screen.getByLabelText('Access token (read-only)'), ' fj ');
    await user.click(screen.getByRole('button', { name: 'Add the account' }));
    await waitFor(() => expect(created).toHaveBeenCalledTimes(2));
    expect(sent).toEqual([
      { service: 'icloud', server: 'https://caldav.icloud.com/', username: 'me@icloud.com', password: 'abcd', url: '' },
      { kind: 'forgejo', instance: 'https://git.example.org', token: 'fj' },
    ]);
  });
});
