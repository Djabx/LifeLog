<script lang="ts">
  import { app, toast } from '@app/lib/state.svelte';
  import { db } from '@app/lib/db/client';
  import { go } from '@app/lib/router.svelte';
  import { t } from '@app/lib/i18n/index.svelte';
  import { LichessError, PUZZLE_TOKEN_PAGE } from './io';
  import {
    followTile,
    forgetAccount,
    readAccount,
    saveAccount,
    syncLichess,
    type Backend,
    type Kind,
    type LichessAccount,
  } from './account';
  import type { Key } from '@app/lib/i18n/fr';

  let { onchange = () => {} }: { onchange?: (hasAccount: boolean) => void } = $props();

  /** The Lichess account: the games and puzzles are read from this device. See `account.ts`. */
  let account = $state<LichessAccount>(readAccount());
  let name = $state(readAccount().username);
  let token = $state(readAccount().token);
  let busy = $state<Kind | null>(null);
  let progress = $state(0);

  const dirty = $derived(name.trim() !== account.username || token.trim() !== account.token);

  const backend: Backend = {
    getMeta: (key) => db.call('getMeta', key),
    getTile: (id) => db.call('getTile', id),
    listFields: (id) => db.call('listFields', id),
    saveTile: (input, fields) => db.write('saveTile', input, fields),
    importLichess: async (id, items) =>
      (await db.write('importFrom', 'lichess', id, items)) as { added: number; unchanged: number; skipped: number },
  };

  /** The tile each kind goes to, for the « open » button: looked up again when tiles are merged or trashed. */
  let tiles = $state<Record<Kind, string | null>>({ game: null, puzzle: null });
  $effect(() => {
    void app.tiles;
    let current = true;
    const own = { game: account.games, puzzle: account.puzzles };
    void (async () => {
      const of = async (id: string | null) => (id ? ((await followTile(id, backend))?.id ?? null) : null);
      const found = { game: await of(own.game), puzzle: await of(own.puzzle) };
      if (current) tiles = found;
    })();
    return () => (current = false);
  });

  function save() {
    account = { ...account, username: name.trim(), token: token.trim() };
    saveAccount(account);
    onchange(!!account.username);
  }

  async function read(kind: Kind, full: boolean) {
    save();
    busy = kind;
    progress = 0;
    try {
      const { result, account: next } = await syncLichess(kind, account, backend, {
        full,
        onProgress: (n) => (progress = n),
      });
      account = next;
      saveAccount(account);
      toast(
        t('lichess.done', {
          read: result.read,
          added: result.added,
          unchanged: result.unchanged,
          skipped: result.skipped,
        }),
        { icon: kind === 'game' ? '♟️' : '🧩' },
        6000,
      );
    } catch (err) {
      toast(
        err instanceof LichessError
          ? t(`lichess.err.${err.code}` as Key)
          : err instanceof Error
            ? err.message
            : String(err),
        {},
        8000,
      );
    } finally {
      busy = null;
    }
  }

  function forget() {
    forgetAccount();
    account = readAccount();
    name = token = '';
    toast(t('lichess.forgotten'));
    onchange(false);
  }
</script>

<div class="card lichess">
  <p class="small muted" style="margin-top:0">{t('lichess.help')}</p>
  <label class="field">
    <span>{t('lichess.user')}</span><input
      type="text"
      bind:value={name}
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      maxlength="40"
    />
  </label>
  <label class="field">
    <span>{t('lichess.token')}</span><input
      type="password"
      bind:value={token}
      autocomplete="off"
      spellcheck="false"
      maxlength="100"
    />
  </label>
  <p class="small muted">
    {t('lichess.token.help')} <a href={PUZZLE_TOKEN_PAGE} target="_blank" rel="noreferrer">{t('lichess.token.make')}</a>
  </p>
  {#if dirty}<div class="row"><button class="btn" onclick={save}>{t('lichess.save')}</button></div>{/if}

  {#each ['game', 'puzzle'] as const as kind (kind)}
    {const tile = $derived(tiles[kind])}
    {const blocked = $derived(!name.trim() || (kind === 'puzzle' && !token.trim()))}
    <h3>{kind === 'game' ? '♟️' : '🧩'} {t(kind === 'game' ? 'lichess.games.title' : 'lichess.puzzles.title')}</h3>
    <div class="row">
      <button class="btn primary" disabled={!!busy || blocked} onclick={() => read(kind, false)}>
        {busy === kind ? t('lichess.reading', { n: progress }) : t('lichess.read')}
      </button>
      <button class="btn" disabled={!!busy || blocked} onclick={() => read(kind, true)}>{t('lichess.readAll')}</button>
      {#if tile}<button class="btn" onclick={() => go(`t/${tile}`)}>{t('lichess.open')}</button>{/if}
    </div>
    {#if kind === 'puzzle' && !token.trim()}<p class="small muted">{t('lichess.needToken')}</p>{/if}
  {/each}
  <p class="small muted">{t('lichess.rate.help')}</p>
  {#if account.username || account.token}
    <div class="row"><button class="btn small danger" onclick={forget}>{t('lichess.forget')}</button></div>
  {/if}
</div>
