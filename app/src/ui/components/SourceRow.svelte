<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { isTrashed } from '../../lib/account-names';
  import { go } from '../../lib/router.svelte';
  import { chosenLook, setLook } from '../../lib/sources.svelte';
  import SourceLookForm from './SourceLookForm.svelte';

  /**
   * One source of entries, the same line everywhere in the settings (a calendar, a forge account,
   * Lichess, an import, what is typed by hand): its name and icon, when it last brought entries, the
   * tiles it feeds, and two buttons that always do the same thing: 🎨 changes the name and icon,
   * ⚙️ opens the settings of the source under the line.
   */
  let {
    lookKey,
    icon,
    name,
    sub = '',
    problem = null,
    detail = null,
    feeds = [],
    defaultName,
    defaultIcon,
    settings,
    diagnostics,
  }: {
    /** Key of the source in the app's look table (a connector's id, `forge:<id>`…). */
    lookKey: string;
    icon: string;
    name: string;
    /** « Read on 10/12 · 1 240 entries », « Never imported »… */
    sub?: string;
    /** What failed, in red under the name: the only thing a live account says on its line, the rest is in the 🩺 panel. */
    problem?: string | null;
    /** What tells this account apart from others of the same kind (the forge instance), linked when it is an address. */
    detail?: { text: string; href: string | null } | null;
    /** The tiles the source feeds, each opens its tile; an error, if the last reading failed. */
    feeds?: { id: string; name: string; error?: string | null }[];
    defaultName: string;
    defaultIcon: string;
    /** What the ⚙️ opens; no button when there is none. */
    settings?: Snippet;
    /** What the 🩺 opens (the diagnostic panel); no button when there is none. */
    diagnostics?: Snippet;
  } = $props();

  let panel = $state<'look' | 'settings' | 'diag' | null>(null);
  const toggle = (p: 'look' | 'settings' | 'diag') => (panel = panel === p ? null : p);
</script>

<li class="source">
  <div class="row">
    <span aria-hidden="true">{icon}</span>
    <strong class="grow">{name}</strong>
    <span class="tools">
      {#if diagnostics}<button
          class="btn small tool"
          aria-expanded={panel === 'diag'}
          aria-label={t('diag.open')}
          onclick={() => toggle('diag')}
        >
          🩺
        </button>{/if}
      <button
        class="btn small tool"
        aria-expanded={panel === 'look'}
        aria-label={t('look.edit')}
        onclick={() => toggle('look')}
      >
        🎨
      </button>
      {#if settings}<button
          class="btn small tool"
          aria-expanded={panel === 'settings'}
          aria-label={t('source.settings')}
          onclick={() => toggle('settings')}
        >
          ⚙️
        </button>{/if}
    </span>
  </div>
  {#if detail || sub || problem}
    <p class="under small">
      {#if detail}<span>
          {#if detail.href}<a href={detail.href} target="_blank" rel="noreferrer">
              {detail.text}
            </a>{:else}{detail.text}{/if}
        </span>{/if}
      {#if sub}<span class="muted">{sub}</span>{/if}
      {#if problem}<span class="danger">⚠️ {problem}</span>{/if}
    </p>
  {/if}
  {#if feeds.length}
    <div class="row feeds">
      <span class="small muted">{t('source.feeds')}</span>
      {#each feeds as f (f.id)}
        {#if isTrashed(f.id)}
          <button class="chip" onclick={() => go('settings?fold=trash')}>
            {f.name} ({t('source.trashed')}){#if f.error}{' '}⚠️{/if}
          </button>
        {:else}
          <button class="chip" onclick={() => go(`t/${f.id}`)}>
            {f.name}{#if f.error}{' '}⚠️{/if}
          </button>
        {/if}
      {/each}
    </div>
    {#each feeds.filter((f) => f.error) as f (f.id)}<p class="small danger" style="margin:0">
        ⚠️ {f.name} · {f.error}
      </p>{/each}
  {/if}
  {#if panel === 'look'}
    <SourceLookForm
      name={chosenLook(lookKey)?.name ?? null}
      icon={chosenLook(lookKey)?.icon ?? null}
      {defaultName}
      {defaultIcon}
      onsave={async (n, i) => {
        await setLook(lookKey, n, i);
        panel = null;
      }}
      oncancel={() => (panel = null)}
    />
  {:else if panel === 'diag' && diagnostics}
    <div class="settings">{@render diagnostics()}</div>
  {:else if panel === 'settings' && settings}
    <div class="settings">{@render settings()}</div>
  {/if}
</li>

<style>
  .source {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    padding: 10px 0;
  }
  .row {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    flex-wrap: wrap;
  }
  /* The name takes what is left and wraps in its own column; the buttons never leave the line. */
  .grow {
    flex: 1 1 0;
    min-width: 0;
    overflow-wrap: break-word;
  }
  .under {
    display: grid;
    gap: 2px;
    margin: 0;
    overflow-wrap: anywhere;
  }
  .tools {
    display: flex;
    gap: 6px;
    flex: none;
  }
  /* The touch target of the app's frequent actions: at least 44 px (ADR 0053). */
  .tool {
    min-width: 44px;
    min-height: 44px;
    padding: 0;
  }
  /* A button stays pressed as long as its panel is open, whatever is tapped meanwhile. */
  .tool[aria-expanded='true'] {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-text);
    box-shadow: inset 0 2px 5px rgb(0 0 0 / 0.4);
    transform: translateY(1px);
  }
  .feeds {
    gap: 6px;
  }
  .chip {
    border: 1px solid var(--border, currentColor);
    border-radius: 999px;
    padding: 0 12px;
    min-height: 44px;
    font: inherit;
    font-size: 0.85rem;
    background: var(--surface);
    color: inherit;
    cursor: pointer;
  }
  .settings {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
</style>
