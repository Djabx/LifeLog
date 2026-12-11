import { describe, expect, it } from 'vitest';
import {
  defaultEvents,
  delivered,
  eventKey,
  eventsFor,
  formatKey,
  guessFormat,
  hookHealth,
  shortUrl,
  trackerOutHooks,
  validUrl,
  type OutHook,
} from './outhooks';

const hook = (over: Partial<OutHook> = {}): OutHook => ({
  id: 'h',
  tracker_id: 't',
  name: 'n8n',
  url: 'https://n8n.example.org/webhook/x',
  format: 'json',
  events: ['entry.created'],
  include_note: false,
  enabled: true,
  last_attempt_at: null,
  last_status: null,
  failing_since: null,
  next_retry_at: null,
  ...over,
});

describe('outgoing webhooks', () => {
  it('keeps the webhooks of one tracker', () => {
    expect(trackerOutHooks([hook({ id: 'a' }), hook({ id: 'b', tracker_id: 'other' })], 't').map((h) => h.id)).toEqual([
      'a',
    ]);
  });

  it('offers start and end on period trackers', () => {
    expect(eventsFor(false)).toEqual(['entry.created', 'entry.updated', 'entry.deleted']);
    expect(eventsFor(true)).toEqual([
      'span.started',
      'span.stopped',
      'entry.created',
      'entry.updated',
      'entry.deleted',
    ]);
    expect(defaultEvents(false)).toEqual(['entry.created']);
    expect(defaultEvents(true)).toEqual(['span.started', 'span.stopped']);
  });

  it('guesses the format from the address', () => {
    expect(guessFormat('https://discord.com/api/webhooks/1/abc')).toBe('discord');
    expect(guessFormat('https://discordapp.com/api/webhooks/1/abc')).toBe('discord');
    expect(guessFormat('https://discord.com/channels/1')).toBeNull();
    expect(guessFormat('https://hooks.slack.com/services/T/B/x')).toBe('slack');
    expect(guessFormat('https://chat.example.org/hooks/abc')).toBe('slack');
    expect(guessFormat('https://ntfy.sh/my-topic')).toBe('ntfy');
    expect(guessFormat('https://ntfy.example.org/my-topic')).toBe('ntfy');
    expect(guessFormat('https://n8n.example.org/webhook/x')).toBeNull();
    expect(guessFormat('not a url')).toBeNull();
  });

  it('checks and shortens addresses', () => {
    expect(validUrl('https://a.example/x')).toBe(true);
    expect(validUrl('http://192.168.1.20:8123/api/webhook/x')).toBe(true);
    expect(validUrl('ftp://a.example')).toBe(false);
    expect(validUrl('nope')).toBe(false);
    expect(shortUrl('https://discord.com/api/webhooks/123/secret')).toBe('discord.com/api/webhooks/…');
    expect(shortUrl('https://ntfy.sh/topic/')).toBe('ntfy.sh/topic');
    expect(shortUrl('nope')).toBe('nope');
  });

  it('tells where a webhook stands', () => {
    expect(hookHealth(hook())).toBe('new');
    expect(hookHealth(hook({ last_attempt_at: '2026-11-30T20:00:00Z', last_status: 200 }))).toBe('ok');
    expect(hookHealth(hook({ last_attempt_at: '2026-11-30T20:00:00Z', failing_since: '2026-11-30T19:00:00Z' }))).toBe(
      'retrying',
    );
    expect(hookHealth(hook({ enabled: false, failing_since: '2026-11-30T19:00:00Z' }))).toBe('off');
    expect(hookHealth(hook({ enabled: false }))).toBe('paused');
    expect(delivered(204)).toBe(true);
    expect(delivered(302)).toBe(false);
    expect(delivered(null)).toBe(false);
    expect(formatKey('ntfy')).toBe('out.format.ntfy');
    expect(eventKey('test')).toBe('out.event.test');
  });
});
