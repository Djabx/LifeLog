import { describe, expect, it } from 'vitest';
import app from './index';

const read = (raw: string | null) => app.eventSource!.read(raw, { text: (k) => k.toUpperCase() });

describe('forge eventSource', () => {
  it('names the account by its host and login', () => {
    expect(
      read(
        JSON.stringify({
          forge: 'a',
          kind: 'forgejo',
          host: 'git.example',
          login: 'me',
        }),
      ),
    ).toEqual({
      key: 'forge:a',
      name: 'git.example · me',
      icon: '🍵',
      perSource: true,
    });
  });
  it('is not for entries of other connectors or unreadable sources', () => {
    expect(read(null)).toBeNull();
    expect(read('nope')).toBeNull();
    expect(read(JSON.stringify({ cal: 'x' }))).toBeNull();
  });

  it('says where a commit is: its id, its repository with the instance, and a link', () => {
    const raw = JSON.stringify({
      forge: 'a',
      repo: 'me/app',
      sha: 'abcdef1234',
      url: 'https://x/c/abcdef1',
      host: 'git.example',
    });
    const text = (k: string, a?: Record<string, string | number>) => (a ? `${k} ${JSON.stringify(a)}` : k);
    expect(app.eventSource!.provenance!(raw, { text })).toEqual({
      line: 'forge.from {"sha":"abcdef1","repo":"git.example/me/app"}',
      url: 'https://x/c/abcdef1',
      urlLabel: 'forge.open',
    });
    expect(app.eventSource!.provenance!(JSON.stringify({ forge: 'a' }), { text })).toBeNull();
  });

  it('brings the token link and the instance transform its manifest asks for', () => {
    expect(app.linkHooks!['forge.token']({ kind: 'github', instance: '' })).toMatchObject({
      args: { host: 'github.com' },
    });
    expect(
      app.linkHooks!['forge.token']({
        kind: 'forgejo',
        instance: 'git.example',
      }).url,
    ).toBe('https://git.example/user/settings/applications');
    expect(app.transforms!.instance('git.example/')).toBe('https://git.example');
  });
});
