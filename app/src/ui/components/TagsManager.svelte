<script lang="ts">
  import { confirmAction } from '../../lib/confirm.svelte';
  import { db } from '../../lib/db/client';
  import { t } from '../../lib/i18n/index.svelte';
  import { app, toast } from '../../lib/state.svelte';
  import { tagNames } from '../../lib/domain/groups';
  import { tagsOf } from '../../lib/domain/tags';

  /** General overview of the tags: how many tiles carry each, rename and delete (the tiles stay). */
  const all = $derived([...app.tiles, ...app.archived]);
  const names = $derived(tagNames(all));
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
  async function remove(tag: string) {
    if (!(await confirmAction(t('tags.confirmDelete', { name: tag, n: count(tag) }), t('common.delete')))) return;
    await db.write('deleteTag', tag);
    toast(t('tags.deleted', { name: tag }), { icon: '🏷️' });
  }
</script>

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
