<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { normalizeTags } from '../../lib/domain/tags';

  /**
   * Tags of the selected trackers: one three-state box per tag (all / some / none of the selection),
   * plus a field for a new one. Applying adds or removes only what the user changed.
   */
  let {
    tags,
    counts,
    total,
    onapply,
    onclose,
  }: {
    tags: string[];
    /** How many of the selected trackers carry each tag. */
    counts: Record<string, number>;
    total: number;
    onapply: (change: { add: string[]; remove: string[] }) => void;
    onclose: () => void;
  } = $props();
  type State = 'all' | 'some' | 'none';
  const initial = (tag: string): State => ((counts[tag] ?? 0) === 0 ? 'none' : counts[tag] === total ? 'all' : 'some');
  let dialog = $state<HTMLDialogElement>();
  let fresh = $state('');
  let added = $state<string[]>([]);
  // svelte-ignore state_referenced_locally
  let marks = $state<Record<string, State>>(Object.fromEntries(tags.map((x) => [x, initial(x)])));
  const all = $derived([...tags, ...added]);

  $effect(() => {
    dialog?.showModal();
  });

  function cycle(tag: string) {
    marks[tag] = marks[tag] === 'all' ? 'none' : 'all';
  }
  function create() {
    const [name] = normalizeTags([fresh]);
    fresh = '';
    if (!name) return;
    const known = all.find((x) => x.toLowerCase() === name.toLowerCase());
    if (known) marks[known] = 'all';
    else {
      added = [...added, name];
      marks[name] = 'all';
    }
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
    <form
      class="new"
      onsubmit={(e) => {
        e.preventDefault();
        create();
      }}
    >
      <label class="field">
        <span>{t('dash.tag.new')}</span>
        <input type="text" bind:value={fresh} maxlength="40" placeholder={t('form.tagPlaceholder')} />
      </label>
      <button type="submit" class="btn" disabled={!fresh.trim()}>＋ {t('dash.tag.add')}</button>
    </form>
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
