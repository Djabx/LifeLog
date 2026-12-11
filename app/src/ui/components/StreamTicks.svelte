<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import type { Key } from '../../lib/i18n/fr';
  import type { Stream } from '../../lib/connectors/manifest';
  import { trackerName } from '../../lib/account-names';

  /**
   * The streams of a source, as the same ticks whatever the source (Steam, GitHub, a calendar…):
   * ticking one makes its counter and feeds it, unticking stops feeding it (the counter stays).
   */
  let {
    streams,
    feeding,
    busy = null,
    ontick,
    onuntick,
  }: {
    streams: Stream[];
    /** The counter each stream feeds on this account (by stream key), when it does. */
    feeding: Record<string, string | undefined>;
    /** The key of the stream being changed. */
    busy?: string | null;
    ontick: (s: Stream) => void;
    onuntick: (s: Stream) => void;
  } = $props();
</script>

<fieldset class="streams">
  <legend class="small muted">{t('connector.streams')}</legend>
  {#each streams as st (st.key)}
    {@const to = feeding[st.key]}
    <label class="stream">
      <input
        type="checkbox"
        checked={!!to}
        disabled={busy === st.key}
        onchange={(e) => {
          // The box shows what is true (a counter is fed): it follows once the action is done, not before.
          e.currentTarget.checked = !!to;
          if (to) onuntick(st);
          else ontick(st);
        }}
      />
      <span aria-hidden="true">{st.icon}</span>
      <span>{t(st.name as Key)}</span>
      {#if to}<span class="small muted">→ {trackerName(to)}</span>{/if}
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
