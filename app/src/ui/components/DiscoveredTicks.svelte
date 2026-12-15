<script lang="ts">
  import { choose, confirmAction } from '../../lib/confirm.svelte';
  import { toast } from '../../lib/state.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { api, syncNow } from '../../lib/sync/client';
  import { db } from '../../lib/db/client';
  import { formDefaults, type Form, type Manifest, type Stream } from '../../lib/connectors/manifest';
  import { submitBody } from '../../lib/connectors/form-hooks';
  import { makeTile } from '../../lib/connectors/streams';
  import StreamTicks from './StreamTicks.svelte';

  /**
   * The streams an account offers when the service is asked (the calendars of a CalDAV account),
   * as the same ticks as the streams of a manifest: ticking one makes a tile named after it and
   * feeds it. They are read from the service when the settings open.
   */
  interface Link {
    id: string;
    tile_id: string;
    settings?: Record<string, string | boolean | null>;
  }
  interface Discovered {
    key: string;
    name: string;
    settings: Record<string, string>;
  }
  let { m, account, links, onchanged }: { m: Manifest; account: string; links: Link[]; onchanged: () => void } =
    $props();

  let found = $state<Discovered[] | null>(null);
  let failed = $state(false);
  let busy = $state<string[]>([]);
  const hold = (k: string) => (busy = [...busy, k]);
  const release = (k: string) => (busy = busy.filter((x) => x !== k));

  $effect(() => {
    void api<{ streams: Discovered[] }>(`/api/v1/connectors/${m.id}/accounts/${account}/streams`)
      .then((r) => (found = r.streams))
      .catch(() => (failed = true));
  });

  /** A discovered stream as a manifest one: the tile takes its name. */
  const streams = $derived<Stream[]>(
    (found ?? []).map((d) => ({
      key: d.key,
      name: d.name,
      icon: m.icon,
      group: null,
      settings: d.settings,
      fields: [],
    })),
  );
  /** The link that feeds a stream: the one made with its settings. */
  const linkOf = (key: string) => links.find((l) => l.settings?.calendar === key);
  // svelte-ignore state_referenced_locally
  const form = m.settings as Form;

  async function tick(s: Stream) {
    if (busy.includes(s.key)) return;
    hold(s.key);
    try {
      const made = await makeTile(s, {
        saveTile: (input, fields) => db.write('saveTile', input, fields),
        listFields: (id) => db.write('listFields', id),
      });
      // The server only links a tile it knows.
      await syncNow();
      await api(`/api/v1/connectors/${m.id}/links`, {
        method: 'POST',
        json: {
          account_id: account,
          tile_id: made.id,
          settings: submitBody(form, { ...formDefaults(form), ...s.settings }),
        },
      });
      toast(t('connector.linked'), { icon: m.icon });
      onchanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    } finally {
      release(s.key);
    }
  }
  async function untick(s: Stream) {
    const l = linkOf(s.key);
    if (!l || !(await confirmAction(t('connector.unlinkConfirm'), t('connector.unlinkKeep'), false))) return;
    if (busy.includes(s.key)) return;
    hold(s.key);
    try {
      await api(`/api/v1/connectors/${m.id}/links/${l.id}`, { method: 'DELETE' });
      toast(t('connector.unlinked'));
      onchanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), {}, 6000);
    } finally {
      release(s.key);
    }
  }
</script>

{#if streams.length}
  <StreamTicks
    {streams}
    feeding={Object.fromEntries(streams.map((s) => [s.key, linkOf(s.key)?.tile_id]))}
    {busy}
    ontick={tick}
    onuntick={untick}
  />
{:else if failed}
  <p class="small muted">{t('calendar.unreachable')}</p>
{/if}
