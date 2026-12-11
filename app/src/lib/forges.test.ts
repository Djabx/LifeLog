import { describe, expect, it } from 'vitest';
import {
  dayStart,
  defaultInstance,
  forgeIcon,
  forgeName,
  host,
  normalizeInstance,
  readCommitSource,
  shortSha,
  startOfYear,
  tokenPage,
  trackerForges,
  type ForgeLink,
} from './forges';

const acc = (over: Partial<ForgeLink>): ForgeLink => ({
  id: 'a',
  tracker_id: 't1',
  account_id: 'x',
  kind: 'github',
  base_url: 'https://github.com',
  login: 'alex',
  name: null,
  icon: null,
  emails: [],
  since: null,
  created_at: '',
  last_sync_at: null,
  last_error: null,
  stats: null,
  syncing: false,
  ...over,
});

describe('forges', () => {
  it('reads a commit source, and nothing else', () => {
    const raw = JSON.stringify({ forge: 'a', repo: 'alex/app', sha: 'abcdef123456', url: null, note: 'n' });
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

  it('names accounts and keeps those of a tracker', () => {
    expect(forgeName(acc({}), 'GitHub')).toBe('GitHub · alex');
    expect(forgeName(acc({ kind: 'forgejo', base_url: 'https://git.example.org' }), 'Forgejo')).toBe(
      'git.example.org · alex',
    );
    expect(forgeName(acc({ name: ' Perso ' }), 'GitHub')).toBe('Perso');
    expect(forgeName(acc({ name: ' ' }), 'GitHub')).toBe('GitHub · alex');
    expect(forgeIcon(acc({}))).toBe('🐙');
    expect(forgeIcon(acc({ icon: '🎸' }))).toBe('🎸');
    expect(trackerForges([acc({ id: 'a' }), acc({ id: 'b', tracker_id: 't2' })], 't1').map((a) => a.id)).toEqual(['a']);
  });

  it('turns a day into its local midnight', () => {
    expect(startOfYear(new Date(2026, 11, 1).getTime())).toBe('2026-01-01');
    expect(dayStart('2026-01-01')).toBe(new Date(2026, 0, 1).toISOString());
    expect(dayStart('')).toBeNull();
  });
});
