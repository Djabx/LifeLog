<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import type { Key } from '../../lib/i18n/fr';
  import type { Stream } from '../../lib/connectors/manifest';
  import { tileName } from '../../lib/account-names';

  /**
   * The streams of a source, as the same ticks whatever the source (Steam, GitHub, a calendar…):
   * ticking one makes its tile and feeds it, unticking stops feeding it (the tile stays).
   */
  let {
    streams,
    feeding,
    busy = [],
    ontick,
    onuntick,
  }: {
    streams: Stream[];
    /** The tile each stream feeds on this account (by stream key), when it does. */
    feeding: Record<string, string | undefined>;
    /** The keys of the streams being changed (several can be at once: each is shown as it will be, and cannot be asked twice). */
    busy?: string[];
    ontick: (s: Stream) => void;
    onuntick: (s: Stream) => void;
  } = $props();
</script>

<fieldset class="streams">
  <legend class="small muted">{t('connector.streams')}</legend>
  {#each streams as st (st.key)}
    {const to = $derived(feeding[st.key])}
    {const pending = $derived(busy.includes(st.key))}
    <label class="stream">
      <input
        type="checkbox"
        checked={pending ? !to : !!to}
        disabled={pending}
        onchange={(e) => {
          // The box shows what is true (a tile is fed), or what it is becoming while the change runs.
          e.currentTarget.checked = pending ? !to : !!to;
          if (to) onuntick(st);
          else ontick(st);
        }}
      />
      <span aria-hidden="true">{st.icon}</span>
      <span>{t(st.name as Key)}</span>
      {#if to}<span class="small muted">→ {tileName(to)}</span>{/if}
    </label>
  {/each}
</fieldset>

<style>
  .streams {
    display: grid;
    gap: 6px;
    flex-basis: 100%;
    border: 0;
    padding: 0;
    margin: 0;
  }
  .stream {
    display: flex;
    gap: 8px;
    align-items: center;
  }
</style>
