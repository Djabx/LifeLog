<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { go } from '../../lib/router.svelte';

  /**
   * Tags of the selected tiles: one three-state box per tag that exists (all / some / none of the
   * selection). Tags are made in Settings > Tags. Applying adds or removes only what the user changed.
   */
  let {
    tags,
    counts,
    total,
    onapply,
    onclose,
  }: {
    tags: string[];
    /** How many of the selected tiles carry each tag. */
    counts: Record<string, number>;
    total: number;
    onapply: (change: { add: string[]; remove: string[] }) => void;
    onclose: () => void;
  } = $props();
  type State = 'all' | 'some' | 'none';
  const initial = (tag: string): State => ((counts[tag] ?? 0) === 0 ? 'none' : counts[tag] === total ? 'all' : 'some');
  let dialog = $state<HTMLDialogElement>();
  // svelte-ignore state_referenced_locally
  let marks = $state<Record<string, State>>(Object.fromEntries(tags.map((x) => [x, initial(x)])));
  const all = $derived(tags);

  $effect(() => {
    dialog?.showModal();
  });

  function cycle(tag: string) {
    marks[tag] = marks[tag] === 'all' ? 'none' : 'all';
  }
  function apply() {
    const add: string[] = [];
    const remove: string[] = [];
    for (const tag of all) {
      if (marks[tag] === 'all' && initial(tag) !== 'all') add.push(tag);
      if (marks[tag] === 'none' && initial(tag) !== 'none') remove.push(tag);
    }
    onapply({ add, remove });
    dialog?.close();
  }
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="tag-title">
  <div class="dialog-body">
    <h2 id="tag-title" style="margin-top:0">🏷️ {t('dash.tag.title', { n: total })}</h2>
    <ul class="list">
      {#each all as tag (tag)}
        <li>
          <button
            type="button"
            class="tagrow"
            role="checkbox"
            aria-checked={marks[tag] === 'some' ? 'mixed' : marks[tag] === 'all'}
            onclick={() => cycle(tag)}
          >
            <span class="box" class:on={marks[tag] === 'all'} class:mid={marks[tag] === 'some'}>
              {marks[tag] === 'all' ? '✓' : marks[tag] === 'some' ? '–' : ''}
            </span>
            <span class="name">{tag}</span>
            <small class="muted">
              {marks[tag] === 'some' ? t('dash.tag.some', { n: counts[tag] ?? 0, total }) : ''}
            </small>
          </button>
        </li>
      {/each}
    </ul>
    {#if all.length === 0}
      <p class="small muted">{t('tags.none')}</p>
    {/if}
    <button type="button" class="btn small" onclick={() => go('settings?fold=tags')}>🏷️ {t('form.tagsManage')}</button>
    <div class="row actions">
      <button type="button" class="btn primary" onclick={apply}>{t('dash.tag.apply')}</button>
      <button type="button" class="btn" onclick={() => dialog?.close()}>{t('common.cancel')}</button>
    </div>
  </div>
</dialog>

<style>
  .list {
    list-style: none;
    padding: 0;
    margin: 0 0 12px;
  }
  .tagrow {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    background: none;
    border: 0;
    border-bottom: 1px solid var(--border);
    padding: 10px 0;
    font: inherit;
    cursor: pointer;
    text-align: left;
  }
  .name {
    flex: 1;
    font-weight: 600;
  }
  .box {
    width: 22px;
    height: 22px;
    border-radius: 6px;
    border: 2px solid var(--border);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-weight: 800;
  }
  .box.on {
    background: var(--primary, #5b3df5);
    border-color: var(--primary, #5b3df5);
    color: #fff;
  }
  .box.mid {
    border-color: var(--primary, #5b3df5);
    color: var(--primary, #5b3df5);
  }
  .actions {
    display: flex;
    gap: 8px;
    margin-top: 14px;
  }
</style>
