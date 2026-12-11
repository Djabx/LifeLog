<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { MAX_TAG_LENGTH, normalizeTags } from '../../lib/domain/tags';

  /** Tags of one tracker as removable chips, with a field (suggesting the tags already in use) to add more. */
  let { value = $bindable(), suggestions }: { value: string[]; suggestions: string[] } = $props();
  let text = $state('');
  const free = $derived(suggestions.filter((s) => !value.some((v) => v.toLowerCase() === s.toLowerCase())));

  function commit() {
    const next = normalizeTags([...value, ...text.split(',')]);
    value = next;
    text = '';
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Backspace' && !text && value.length) value = value.slice(0, -1);
  }
</script>

<div class="taginput">
  {#if value.length}
    <div class="chips" role="list">
      {#each value as tag (tag)}
        <span class="chip on" role="listitem">
          {tag}<button
            type="button"
            aria-label={t('form.tagRemove', { name: tag })}
            onclick={() => (value = value.filter((x) => x !== tag))}
          >
            ✕
          </button>
        </span>
      {/each}
    </div>
  {/if}
  <input
    type="text"
    bind:value={text}
    maxlength={MAX_TAG_LENGTH}
    list="tag-suggestions"
    aria-label={t('form.tags')}
    placeholder={t('form.tagPlaceholder')}
    onkeydown={key}
    onblur={commit}
  />
  <datalist id="tag-suggestions">
    {#each free as s (s)}<option value={s}></option>{/each}
  </datalist>
</div>

<style>
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 8px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border-radius: 999px;
    padding: 5px 12px;
    font-weight: 700;
    background: var(--primary, #5b3df5);
    color: #fff;
  }
  .chip button {
    background: none;
    border: 0;
    color: inherit;
    cursor: pointer;
    padding: 0;
    opacity: 0.8;
  }
</style>
