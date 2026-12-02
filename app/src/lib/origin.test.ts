import { describe, expect, it } from 'vitest';
import { originOf } from './origin';

const kind = (k: string) => ({ github: 'GitHub', gitlab: 'GitLab', forgejo: 'Forgejo' })[k] ?? k;
const commit = (extra: object) => ({ source: JSON.stringify({ forge: 'a1', repo: 'r', sha: 'x', url: null, note: '', ...extra }) });

describe('originOf', () => {
  it('names a forge account from its source', () => {
    expect(originOf(commit({ kind: 'github', host: 'github.com', login: 'alex' }), kind)).toEqual({ key: 'forge:a1', icon: '🐙', label: 'GitHub · alex' });
    expect(originOf(commit({ kind: 'gitlab', host: 'git.corp.example', login: 'alex' }), kind)?.label).toBe('git.corp.example · alex');
  });
  it('still tells entries read before sources named their account', () => {
    expect(originOf(commit({}), kind)).toEqual({ key: 'forge:a1', icon: '🧑‍💻', label: '' });
  });
  it('tells calendars and hand-typed entries', () => {
    const cal = { source: JSON.stringify({ feed: 'f1', cal: 'Perso', uid: 'u', note: null }) };
    expect(originOf(cal, kind)).toEqual({ key: 'cal:f1', icon: '📆', label: 'Perso' });
    expect(originOf({ source: null }, kind)?.key).toBe('hand');
  });
});
