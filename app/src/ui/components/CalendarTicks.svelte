<script lang="ts">
  import { toast } from '../../lib/state.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { api, syncNow } from '../../lib/sync/client';
  import { db } from '../../lib/db/client';
  import { formDefaults, MANIFESTS, type Form, type Stream } from '../../lib/connectors/manifest';
  import { submitBody } from '../../lib/connectors/form-hooks';
  import { makeTracker } from '../../lib/connectors/streams';
  import type { RemoteCalendar } from '@connectors/calendar/app/caldav';
  import StreamTicks from './StreamTicks.svelte';

  /**
   * The calendars of a CalDAV account, as the streams of the source: ticking one makes a counter
   * named after it and feeds it. Each calendar is read from the account when the settings open.
   */
  interface Feed {
    id: string;
    tracker_id: string;
    account_id: string | null;
    name: string;
  }
  let { account, feeds, onchanged }: { account: string; feeds: Feed[]; onchanged: () => void } = $props();

  const m = MANIFESTS.calendar;
  let remotes = $state<RemoteCalendar[] | null>(null);
  let failed = $state(false);
  let busy = $state<string | null>(null);

  $effect(() => {
    void api<{ calendars: RemoteCalendar[] }>(`/api/v1/caldav-accounts/${account}/calendars`)
      .then((r) => (remotes = r.calendars))
      .catch(() => (failed = true));
  });

  /** A calendar as a stream: the counter takes its name. */
  const streams = $derived<Stream[]>(
    (remotes ?? []).map((r) => ({ ...m.streams![0], key: r.url, name: r.name, group: null })),
  );
  /** The feed of this account that reads a calendar (told by the name it was linked with). */
  const feedOf = (r: RemoteCalendar) => feeds.find((f) => f.account_id === account && f.name === r.name);

  async function tick(s: Stream) {
    busy = s.key;
    try {
      const made = await makeTracker(s, {
        saveTracker: (input, fields) => db.write('saveTracker', input, fields),
        listFields: (id) => db.write('listFields', id),
      });
      // The server only links a counter it knows.
      await syncNow();
      await api('/api/v1/calendars', {
        method: 'POST',
        json: {
          tracker_id: made.id,
          source: { kind: 'account', account, calendar: s.key, name: s.name },
          name: s.name,
          settings: submitBody(m.settings as Form, formDefaults(m.settings as Form)),
        },
      });
      toast(t('connector.linked'), { icon: '📆' });
      onchanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    } finally {
      busy = null;
    }
  }
  async function untick(s: Stream) {
    const f = remotes && feedOf(remotes.find((r) => r.url === s.key)!);
    if (!f || !confirm(t('connector.unlinkConfirm'))) return;
    busy = s.key;
    try {
      await api(`/api/v1/calendars/${f.id}`, { method: 'DELETE' });
      toast(t('connector.unlinked'));
      onchanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    } finally {
      busy = null;
    }
  }
</script>

{#if streams.length}
  <StreamTicks
    {streams}
    feeding={Object.fromEntries(remotes!.map((r) => [r.url, feedOf(r)?.tracker_id]))}
    {busy}
    ontick={tick}
    onuntick={untick}
  />
{:else if failed}
  <p class="small muted">{t('calendar.unreachable')}</p>
{/if}
