<script lang="ts">
  /**
   * Icon choice: free field (the system's emoji keyboard, notably on mobile)
   * + full picker with search (emoji-picker-element), data embedded
   * in the app to work offline.
   */
  import 'emoji-picker-element';
  import type { EmojiClickEvent } from 'emoji-picker-element/shared';
  import frI18n from 'emoji-picker-element/i18n/fr.js';
  import frData from 'emoji-picker-element-data/fr/emojibase/data.json?url';
  import enData from 'emoji-picker-element-data/en/emojibase/data.json?url';
  import { i18n, t } from '../../lib/i18n/index.svelte';

  let { value = $bindable() }: { value: string } = $props();

  let open = $state(false);
  let host: HTMLElement | undefined = $state();

  const fr = $derived(i18n.lang === 'fr');

  $effect(() => {
    const el = host as (HTMLElement & Record<string, unknown>) | undefined;
    if (!el) return;
    el.dataSource = fr ? frData : enData;
    el.locale = fr ? 'fr' : 'en';
    if (fr) el.i18n = frI18n;
    const onClick = (e: Event) => {
      value = (e as EmojiClickEvent).detail.unicode ?? value;
      open = false;
    };
    el.addEventListener('emoji-click', onClick);
    return () => el.removeEventListener('emoji-click', onClick);
  });
</script>

<div class="picker">
  <div class="row">
    <input class="current" type="text" bind:value maxlength="8" aria-label={t('form.icon')} />
    <button type="button" class="btn small" aria-expanded={open} onclick={() => (open = !open)}>
      {open ? t('form.iconClose') : t('form.iconChoose')}
    </button>
  </div>
  <span class="small muted">{t('form.iconHelp')}</span>
  {#if open}
    <emoji-picker bind:this={host}></emoji-picker>
  {/if}
</div>

<style>
  .picker {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    gap: 8px;
  }
  .row {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .current {
    width: 72px !important;
    text-align: center;
    font-size: 1.4rem;
  }
  emoji-picker {
    width: 100%;
    min-width: 0;
    max-width: 100%;
    --num-columns: 8;
    --emoji-size: 1.5rem;
    --background: var(--surface);
    --border-color: var(--border);
    --input-border-color: var(--border);
    --input-font-color: var(--text);
    --button-active-background: var(--surface-2);
    --button-hover-background: var(--surface-2);
    --indicator-color: var(--accent);
    --outline-color: var(--accent);
    --category-font-color: var(--muted);
  }
  /* Narrow phones: fewer columns, and smaller category buttons, so none is cut off
     (the row of categories is a grid of fixed-size buttons that must fit the width). */
  @media (max-width: 430px) {
    emoji-picker {
      --num-columns: 6;
      --category-emoji-size: 1.1rem;
      --category-emoji-padding: 0.35rem;
    }
  }
</style>
