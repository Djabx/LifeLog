<script lang="ts">
  import { confirmAction } from '../../lib/confirm.svelte';
  /** « À propos » content: the idea of LifeLog and where the data lives. Shown by the page
      À propos page and in the tile of the same name in settings. */
  import { t } from '../../lib/i18n/index.svelte';
  import { APP_VERSION } from '../../lib/db/store';
  import Intro from './Intro.svelte';
  import DataModes from './DataModes.svelte';
  import { APP_COMMIT, check, forceReload, pwa, reloadNow } from '../../lib/pwa.svelte';
  import { toast } from '../../lib/state.svelte';

  async function onCheck() {
    // "ready" and "stuck" announce themselves (toast and button below).
    const r = await check();
    if (r === 'current') toast(t('update.upToDate'), { icon: '✅' });
    else if (r === 'offline') toast(t('update.offline'), { icon: '📡' });
    else if (r === 'failed') toast(t('update.failed'), { icon: '📡' });
  }

  const REPO = 'https://github.com/Djabx/lifelog';
</script>

<section class="section">
  <p class="lead">{t('app.tagline')}</p>
  <Intro more={false} />
</section>

<section class="section">
  <h3>{t('about.data')}</h3>
  <DataModes short={false} />
  <p class="small muted">{t('about.privacy')}</p>
</section>

<section class="section">
  <h3>{t('about.export')}</h3>
  <p>{t('about.export.body')}</p>
</section>

<section class="section">
  <h3>{t('about.code')}</h3>
  <p>{t('about.code.body')}</p>
  <a class="btn" href={REPO} target="_blank" rel="noopener">
    <!-- GitHub logo (« GitHub mark »), allowed for a link to a repository. -->
    <svg class="gh" viewBox="0 0 16 16" width="20" height="20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
      />
    </svg>
    {t('about.code.link')}
  </a>
</section>

<section class="section">
  <h3>{t('update.title')}</h3>
  <p>{t('update.body')}</p>
  <div class="row">
    {#if pwa.needRefresh}
      <button class="btn primary" onclick={() => void reloadNow()}>✨ {t('update.reload')}</button>
    {:else}
      <button class="btn" disabled={pwa.checking} onclick={onCheck}>
        {pwa.checking ? t('update.checking') : t('update.check')}
      </button>
    {/if}
    <button
      class={pwa.stuck && !pwa.needRefresh ? 'btn primary' : 'btn'}
      onclick={async () =>
        (await confirmAction(t('update.forceConfirm'), t('update.force'), false)) && void forceReload()}
    >
      {t('update.force')}
    </button>
  </div>
  {#if pwa.stuck && !pwa.needRefresh}
    <p class="small">⚠️ {t('update.stuck', { v: pwa.stuck })}</p>
  {/if}
</section>

<p class="small muted">{t('settings.versionCommit', { v: APP_VERSION, c: APP_COMMIT })} · MIT</p>

<style>
  a.btn {
    text-decoration: none;
    color: inherit;
  }
  .gh {
    flex: none;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .lead {
    font-size: 1.15rem;
    font-weight: 600;
  }
  h3 {
    font-size: 1.05rem;
    font-weight: 700;
    margin: 0 0 10px;
  }
</style>
