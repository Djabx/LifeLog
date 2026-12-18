import { describe, expect, it } from 'vitest';
import { defaultInstance, host, normalizeInstance, readCommitSource, shortSha, tokenPage } from './forges';

describe('forges', () => {
  it('reads a commit source, and nothing else', () => {
    const raw = JSON.stringify({
      forge: 'a',
      repo: 'alex/app',
      sha: 'abcdef123456',
      url: null,
      note: 'n',
    });
    expect(readCommitSource(raw)?.repo).toBe('alex/app');
    expect(readCommitSource(JSON.stringify({ feed: 'f', cal: 'Gigs', uid: 'u' }))).toBeNull();
    expect(readCommitSource('{oops')).toBeNull();
    expect(readCommitSource(null)).toBeNull();
    expect(readCommitSource('null')).toBeNull();
    expect(shortSha('abcdef123456')).toBe('abcdef1');
  });

  it('cleans up instance addresses', () => {
    expect(normalizeInstance(' git.example.org/ ')).toBe('https://git.example.org');
    expect(normalizeInstance('https://gitlab.example.org/')).toBe('https://gitlab.example.org');
    expect(normalizeInstance('')).toBe('');
    expect(host('https://git.example.org/')).toBe('git.example.org');
    expect(defaultInstance('forgejo')).toBe('');
  });

  it('points to the token page of each forge', () => {
    expect(tokenPage('github', 'https://github.com')).toContain('github.com/settings/personal-access-tokens/new');
    expect(tokenPage('github', 'ghe.example.org')).toBe(
      'https://ghe.example.org/settings/tokens/new?description=LifeLog&scopes=repo',
    );
    expect(tokenPage('gitlab', '')).toBe(
      'https://gitlab.com/-/user_settings/personal_access_tokens?name=LifeLog&scopes=read_api',
    );
    expect(tokenPage('forgejo', 'git.example.org')).toBe('https://git.example.org/user/settings/applications');
    expect(tokenPage('forgejo', '')).toBeNull();
  });
});
