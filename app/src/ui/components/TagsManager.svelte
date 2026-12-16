<script lang="ts">
  import { confirmAction } from '../../lib/confirm.svelte';
  import { db } from '../../lib/db/client';
  import { t } from '../../lib/i18n/index.svelte';
  import { app, refresh, toast } from '../../lib/state.svelte';
  import { definedTags } from '../../lib/domain/groups';
  import { MAX_TAG_LENGTH, tagsOf } from '../../lib/domain/tags';

  /** General overview of the tags: how many tiles carry each, rename and delete (the tiles stay). */
  const all = $derived([...app.tiles, ...app.archived]);
  const names = $derived(definedTags(all, app.tagRows));
  const count = (tag: string) => all.filter((tr) => tagsOf(tr).includes(tag)).length;
  let editing = $state<string | null>(null);
  let draft = $state('');

  async function rename(tag: string) {
    const to = draft.trim();
    editing = null;
    if (!to || to === tag) return;
    const n = await db.write('renameTag', tag, to);
    toast(t('tags.renamed', { n }), { icon: '🏷️' });
  }
  /** Moves a tag one place up or down among the home chips, and keeps the whole order. */
  async function move(tag: string, by: -1 | 1) {
    const list = [...names];
    const i = list.indexOf(tag);
    const j = i + by;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    await db.write('setTagOrder', list);
    await refresh(false);
  }
  let fresh = $state('');
  async function create() {
    const name = fresh.trim();
    if (!name) return;
    if (await db.write('createTag', name)) {
      fresh = '';
      await refresh(false);
    } else toast(t('tags.exists', { name }), { icon: '🏷️' });
  }
  async function remove(tag: string) {
    if (!(await confirmAction(t('tags.confirmDelete', { name: tag, n: count(tag) }), t('common.delete')))) return;
    await db.write('deleteTag', tag);
    await refresh(false);
    toast(t('tags.deleted', { name: tag }), { icon: '🏷️' });
  }
</script>

<form
  class="row"
  style="margin-bottom:8px"
  onsubmit={(e) => {
    e.preventDefault();
    void create();
  }}
>
  <input
    type="text"
    class="grow"
    bind:value={fresh}
    maxlength={MAX_TAG_LENGTH}
    aria-label={t('tags.new')}
    placeholder={t('tags.new')}
  />
  <button type="submit" class="btn primary" disabled={!fresh.trim()}>＋ {t('tags.create')}</button>
</form>
{#if names.length === 0}
  <p class="small muted">{t('tags.none')}</p>
{:else}
  <ul class="list card" style="padding:0 16px">
    {#each names as tag (tag)}
      <li class="row" style="padding:8px 0">
        {#if editing === tag}
          <form
            class="grow row"
            onsubmit={(e) => {
              e.preventDefault();
              void rename(tag);
            }}
          >
            <input type="text" bind:value={draft} maxlength="40" aria-label={t('tags.rename')} />
            <button type="submit" class="btn small primary">{t('common.save')}</button>
            <button type="button" class="btn small" onclick={() => (editing = null)}>{t('common.cancel')}</button>
          </form>
        {:else}
          <span class="row" style="gap:2px">
            <button
              type="button"
              class="btn small"
              disabled={tag === names[0]}
              aria-label={t('tags.up', { name: tag })}
              onclick={() => void move(tag, -1)}
            >
              ↑
            </button>
            <button
              type="button"
              class="btn small"
              disabled={tag === names[names.length - 1]}
              aria-label={t('tags.down', { name: tag })}
              onclick={() => void move(tag, 1)}
            >
              ↓
            </button>
          </span>
          <div class="grow"><b>{tag}</b> <span class="small muted">{t('tags.count', { n: count(tag) })}</span></div>
          <button
            type="button"
            class="btn small"
            onclick={() => {
              editing = tag;
              draft = tag;
            }}
          >
            {t('tags.rename')}
          </button>
          <button type="button" class="btn small" onclick={() => void remove(tag)}>{t('tags.delete')}</button>
        {/if}
      </li>
    {/each}
  </ul>
  <p class="small muted">{t('tags.help')}</p>
{/if}
