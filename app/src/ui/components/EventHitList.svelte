<script lang="ts">
  import { fmtDateTime, t } from '../../lib/i18n/index.svelte';
  import { clock } from '../../lib/state.svelte';
  import type { LifeEvent, Tile } from '../../lib/types';

  /** The events the home search found, of every tile, newest first. */
  let {
    events,
    tiles,
    more,
    onopen,
    onmore,
  }: {
    events: LifeEvent[];
    tiles: ReadonlyMap<string, Tile>;
    more: boolean;
    onopen: (e: LifeEvent) => void;
    onmore: () => void;
  } = $props();
</script>

<section aria-label={t('dash.search.events')}>
  <h2>{t('dash.search.events')} <small>{events.length}{more ? '+' : ''}</small></h2>
  <ul class="list card">
    {#each events as e (e.id)}
      {const tile = $derived(tiles.get(e.tile_id))}
      <li>
        <button data-hit={e.id} onclick={() => onopen(e)} style:--c={tile?.color ?? 'var(--accent)'}>
          <span class="icon" aria-hidden="true">{tile?.icon ?? '•'}</span>
          <span class="lines">
            <span class="note">{e.note}</span>
            <span class="small muted">
              {tile?.name} · {fmtDateTime(e.occurred_at)}{#if Date.parse(e.occurred_at) > clock.now}{' '}<span
                  class="badge"
                >
                  {t('up.badge')}
                </span>{/if}
            </span>
          </span>
        </button>
      </li>
    {/each}
  </ul>
  {#if more}<button class="btn" onclick={onmore}>{t('detail.more')}</button>{/if}
</section>

<style>
  section {
    margin: 12px 0;
  }
  h2 {
    margin: 0;
    padding: 10px 14px 6px;
    font-size: 0.85rem;
    color: var(--muted);
    font-weight: 800;
  }
  ul {
    padding: 0 16px;
    margin-bottom: 8px;
  }
  button[data-hit] {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 10px 0;
    text-align: left;
    border: 0;
    background: none;
    cursor: pointer;
  }
  .icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--c) 18%, transparent);
  }
  .lines {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .note {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .badge {
    font-size: 0.75rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--surface-2);
  }
</style>
