<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import EmojiPicker from './EmojiPicker.svelte';

  /**
   * The name and icon of a source of entries (a forge account, a calendar), shown in the
   * journal and the statistics. Empty fields keep the default ones.
   */
  let {
    name: initialName,
    icon: initialIcon,
    defaultName,
    defaultIcon,
    onsave,
    oncancel,
  }: {
    name: string | null;
    icon: string | null;
    /** What shows when the name is left empty. */
    defaultName: string;
    defaultIcon: string;
    onsave: (name: string, icon: string) => Promise<void>;
    oncancel: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let name = $state(initialName ?? '');
  // svelte-ignore state_referenced_locally
  let icon = $state(initialIcon ?? '');
  let busy = $state(false);
  let error = $state('');

  async function save() {
    busy = true;
    error = '';
    try {
      await onsave(name.trim(), icon.trim());
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
</script>

<div class="look">
  <label class="field">
    <span>{t('look.name')}</span>
    <input type="text" bind:value={name} maxlength="60" placeholder={defaultName} autocomplete="off" />
  </label>
  <div class="field">
    <span>{t('look.icon')}</span>
    <EmojiPicker bind:value={icon} />
  </div>
  <p class="small muted">{t('look.help', { icon: defaultIcon })}</p>
  {#if error}<p class="banner warn small" role="alert">{error}</p>{/if}
  <div class="row end">
    <button type="button" class="btn" onclick={oncancel}>{t('common.cancel')}</button>
    <button type="button" class="btn primary" disabled={busy} onclick={save}>{t('look.save')}</button>
  </div>
</div>

<style>
  .look {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
  .field {
    margin-bottom: 0;
  }
  .banner {
    margin: 0;
  }
  .end {
    justify-content: flex-end;
  }
  p {
    margin: 0;
  }
</style>
