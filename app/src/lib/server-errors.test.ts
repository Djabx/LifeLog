import { describe, expect, it } from 'vitest';
import { describeError, lastError } from './server-errors';
import { setLang } from './i18n/index.svelte';

describe('describeError', () => {
  it('writes the sentence for a code, with its values', () => {
    setLang('en');
    expect(describeError('lichess.status', { status: 502 }, 'fr text')).toBe('Lichess answered 502');
    setLang('fr');
    expect(describeError('lichess.status', { status: 502 }, 'texte')).toBe('Lichess a répondu 502');
  });

  it('translates the reason and the step of a network failure', () => {
    setLang('en');
    expect(describeError('calendar.network', { step: 'caldav', why: 'timeout' }, 'x')).toBe(
      'CalDAV server unreachable (timed out)',
    );
    expect(describeError('forge.unreachable', { why: 'connect' }, 'x')).toBe('Forge unreachable (cannot connect)');
  });

  it('shows a reason it does not know as it is', () => {
    setLang('en');
    expect(describeError('forge.unreachable', { why: 'dns' }, 'x')).toBe('Forge unreachable (dns)');
  });

  it('keeps the server text when it has no code, or this app does not know it', () => {
    expect(describeError(undefined, undefined, 'plain')).toBe('plain');
    expect(describeError('brand.new', {}, 'from the server')).toBe('from the server');
  });
});

describe('lastError', () => {
  it('reads what the server keeps for a failed reading', () => {
    setLang('en');
    const raw = JSON.stringify({ code: 'tracker.gone', args: {}, text: 'le compteur' });
    expect(lastError(raw)).toBe('The tracker no longer exists');
    expect(lastError(JSON.stringify({ code: 'brand.new', args: {}, text: 'texte' }))).toBe('texte');
  });

  it('shows a plain text, an older error or nothing as they are', () => {
    expect(lastError('forge injoignable (délai dépassé)')).toBe('forge injoignable (délai dépassé)');
    expect(lastError('{not json')).toBe('{not json');
    expect(lastError('{"a":1}')).toBe('{"a":1}');
    expect(lastError(null)).toBeNull();
    expect(lastError('')).toBeNull();
  });
});
