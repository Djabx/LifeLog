<script lang="ts">
  /** « À propos » page: the idea of LifeLog and where the data lives. */
  import { t } from '../../lib/i18n/index.svelte';
  import { back } from '../../lib/router.svelte';
  import AboutContent from '../components/AboutContent.svelte';
</script>

<div class="page">
  <header class="topbar">
    <button class="icon-btn" onclick={back} aria-label={t('common.back')}>←</button>
    <h1>{t('about.title')}</h1>
  </header>

  <AboutContent />
</div>
