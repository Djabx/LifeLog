<script lang="ts">
  import { choose, confirmAction } from '../../lib/confirm.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import type { Key } from '../../lib/i18n/fr';
  import { formDefaults, MANIFESTS, type Form } from '../../lib/connectors/manifest';
  import { submitBody } from '../../lib/connectors/form-hooks';
  import { toast } from '../../lib/state.svelte';
  import { api } from '../../lib/sync/client';
  import { sync } from '../../lib/sync/sync.svelte';
  import type { Tile } from '../../lib/types';
  import { detailOf } from '../../lib/connectors/detail';
  import ConnectorForm from './ConnectorForm.svelte';

  /**
   * What a connector described by its manifest alone (Steam…) brings to one tile: the accounts
   * of the user, the links of this tile with their settings, drawn from the manifest's
   * `settings` form, and a way to add one. All of it is the manifest: a new setting is a new field.
   */
  let { connector, tile, onlinked }: { connector: string; tile: Tile; onlinked?: () => void } = $props();

  interface Account {
    id: string;
    name: string;
    settings?: Record<string, unknown>;
    links: Link[];
  }
  interface Discovered {
    key: string;
    name: string;
    settings: Record<string, string>;
  }
  interface Link {
    id: string;
    tile_id: string;
    account_id: string;
    settings: Record<string, string | boolean | null>;
  }
  // svelte-ignore state_referenced_locally
  const m = MANIFESTS[connector];
  // svelte-ignore state_referenced_locally
  const settings = m.settings as Form;
  const server = $derived(sync.mode === 'server' && !!sync.user);

  let accounts = $state<Account[]>([]);
  let loaded = $state(false);
  let busy = $state(false);
  let error = $state('');
  const mine = $derived(
    accounts.flatMap((a) =>
      a.links
        .filter((l) => l.tile_id === tile.id)
        .map((l) => ({ ...l, account: a.name, detail: detailOf(m, a.settings) })),
    ),
  );

  async function load() {
    try {
      accounts = (await api<{ accounts: Account[] }>(`/api/v1/connectors/${connector}/accounts`)).accounts;
      loaded = true;
      // The account picked may be gone (removed meanwhile).
      if (!accounts.some((a) => a.id === accountId)) accountId = accounts[0]?.id ?? '';
    } catch (e) {
      // Offline is no news; anything else is said, not taken for "no account".
      if (navigator.onLine) error = e instanceof Error ? e.message : String(e);
    }
  }
  $effect(() => {
    if (server) void load();
  });

  async function run(fn: () => Promise<void>) {
    busy = true;
    error = '';
    try {
      await fn();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  // ----- add -----
  let adding = $state(false);
  let accountId = $state('');
  let values = $state<Record<string, string | boolean>>(formDefaults(settings));
  /** The stream this tile will hold (a connector with several: the user picks one; it fixes some of the settings). */
  let streamKey = $state(m.streams?.[0]?.key ?? '');
  const stream = $derived(m.streams?.find((s) => s.key === streamKey));
  /** For a connector that asks the service for its streams (the calendars of an account): those of the account picked. */
  let found = $state<Discovered[]>([]);
  let foundKey = $state('');
  $effect(() => {
    found = [];
    foundKey = '';
    if (!m.discover || !adding || !accountId) return;
    const id = accountId;
    void api<{ streams: Discovered[] }>(`/api/v1/connectors/${connector}/accounts/${id}/streams`)
      .then((r) => {
        if (id !== accountId) return;
        found = r.streams;
        foundKey = r.streams[0]?.key ?? '';
      })
      .catch((e) => (error = e instanceof Error ? e.message : String(e)));
  });
  const chosen = $derived(found.find((d) => d.key === foundKey));
  /** What is left to choose once the stream is: the settings it fixes are not asked again. */
  const rest = $derived<Form>({
    ...settings,
    fields: settings.fields.filter((f) => !(f.key in (stream?.settings ?? {}))),
  });
  function startAdding() {
    adding = true;
    accountId = accounts[0]?.id ?? '';
    values = formDefaults(settings);
    streamKey = m.streams?.[0]?.key ?? '';
  }
  const add = () =>
    run(async () => {
      await api(`/api/v1/connectors/${connector}/links`, {
        method: 'POST',
        json: {
          account_id: accountId,
          tile_id: tile.id,
          settings: submitBody(settings, { ...values, ...stream?.settings, ...chosen?.settings }),
        },
      });
      toast(t('connector.linked'), { icon: m.icon });
      adding = false;
      onlinked?.();
      await load();
    });

  // ----- change -----
  let editing = $state<string | null>(null);
  let edited = $state<Record<string, string | boolean>>({});
  function edit(l: Link) {
    if (editing === l.id) {
      editing = null;
      return;
    }
    editing = l.id;
    edited = {
      ...formDefaults(settings),
      ...Object.fromEntries(Object.entries(l.settings).map(([k, v]) => [k, v ?? ''])),
    };
  }
  const save = (l: Link) =>
    run(async () => {
      const submit = settings.submit!;
      await api(submit.path.replace('{id}', l.id), { method: submit.method, json: submitBody(settings, edited) });
      editing = null;
      toast(t('connector.saved'), { icon: m.icon });
      await load();
    });

  /** Whether what the connector brought says which account it came from (`<account>` in the source key): it can then go to the trash. */
  const trashable = m.source.key.includes('<');
  const unlink = (l: Link & { account: string }) =>
    run(async () => {
      const choice = await choose(
        t('connector.unlinkConfirm'),
        trashable
          ? [
              { label: t('connector.unlinkKeep'), value: 'keep' },
              {
                label: t('connector.unlinkTrash'),
                value: 'trash',
                danger: true,
                fallback: t('origin.trashAsk', { name: l.account }),
              },
            ]
          : [{ label: t('connector.unlinkKeep'), value: 'keep' }],
      );
      if (!choice) return;
      const trash = choice === 'trash';
      await api(`/api/v1/connectors/${connector}/links/${l.id}${trash ? '?entries=trash' : ''}`, {
        method: 'DELETE',
      });
      toast(t('connector.unlinked'));
      await load();
    });

  /**
   * A connector whose ids carry an epoch can forget what was erased for good and put back the whole history. One
   * without may offer to read it again: what is there is completed, nothing is put back (ADR 0098).
   */
  const again = m.ids?.epoch ? 'reimport' : m.reread ? 'reread' : null;
  const reimport = (l: Link & { account: string }) =>
    run(async () => {
      if (!(await confirmAction(t(`${again!}.confirm`, { name: l.account }), t('common.confirm'), false))) return;
      await api(`/api/v1/connectors/${connector}/links/${l.id}/reimport`, { method: 'POST' });
      toast(t('connector.reading'), { icon: m.icon });
      await load();
    });

  /** « Achievements · only Portal »: the choices as the manifest words them, the texts as typed. */
  function summary(l: Link): string {
    return settings.fields
      .map((f) => {
        const v = l.settings[f.key];
        if (f.type === 'choice') return t((f.options?.find((o) => o.value === v)?.label ?? '') as Key);
        return typeof v === 'string' && v ? `${t((f.label ?? '') as Key)} ${v}` : '';
      })
      .filter(Boolean)
      .join(' · ');
  }
</script>

<div class="links">
  {#if !server}
    <p class="small muted">{t('connector.needServer')}</p>
  {:else}
    <p class="small muted intro">{t(m.form!.intro as Key)}</p>
    {#each mine as l (l.id)}
      <div class="link">
        <div class="head">
          <span aria-hidden="true">{m.icon}</span>
          <b>{l.settings.name || l.account}</b>
          {#if l.detail}<span class="small">
              {#if l.detail.href}<a href={l.detail.href} target="_blank" rel="noreferrer">{l.detail.text}</a>{:else}{l
                  .detail.text}{/if}
            </span>{/if}
          <span class="small muted">{summary(l)}</span>
        </div>
        {#if editing === l.id}
          <ConnectorForm form={settings} bind:values={edited} />
          <div class="row">
            <button type="button" class="btn small primary" disabled={busy} onclick={() => save(l)}>
              {t('common.save')}
            </button>
            <button type="button" class="btn small" onclick={() => (editing = null)}>{t('common.cancel')}</button>
          </div>
        {/if}
        <div class="row">
          <button type="button" class="btn small" aria-expanded={editing === l.id} onclick={() => edit(l)}>
            ⚙️ {t('connector.settings')}
          </button>
          {#if again}
            <button type="button" class="btn small" disabled={busy} onclick={() => reimport(l)}>
              🔁 {t(`${again}.button`)}
            </button>
          {/if}
          <button type="button" class="btn small danger" disabled={busy} onclick={() => unlink(l)}>
            {t('connector.unlink')}
          </button>
        </div>
      </div>
    {/each}

    {#if adding}
      <div class="link">
        {#if accounts.length > 1}
          <div class="segmented" role="group" aria-label={t('connector.account')}>
            {#each accounts as a (a.id)}
              <button type="button" aria-pressed={accountId === a.id} onclick={() => (accountId = a.id)}>
                {a.name}
              </button>
            {/each}
          </div>
        {/if}
        {#if found.length > 1}
          <div class="segmented" role="group" aria-label={t('connector.stream')}>
            {#each found as d (d.key)}
              <button type="button" aria-pressed={foundKey === d.key} onclick={() => (foundKey = d.key)}>
                {d.name}
              </button>
            {/each}
          </div>
        {/if}
        {#if (m.streams?.length ?? 0) > 1}
          <div class="segmented" role="group" aria-label={t('connector.stream')}>
            {#each m.streams! as st (st.key)}
              <button type="button" aria-pressed={streamKey === st.key} onclick={() => (streamKey = st.key)}>
                {st.icon}
                {t(st.name as Key)}
              </button>
            {/each}
          </div>
        {/if}
        <ConnectorForm form={rest} bind:values />
        <div class="row">
          <button
            type="button"
            class="btn small primary"
            disabled={busy || !accountId || (!!m.discover && !chosen)}
            onclick={add}
          >
            {t('connector.link')}
          </button>
          <button type="button" class="btn small" onclick={() => (adding = false)}>{t('common.cancel')}</button>
        </div>
      </div>
    {:else if loaded && !accounts.length}
      <p class="small muted">{t('connector.noAccount', { name: t(m.origin as Key) })}</p>
    {:else if loaded}
      <button type="button" class="btn small" onclick={startAdding}>＋ {t('connector.add')}</button>
    {/if}
    {#if error}<p class="banner warn small" role="alert">{error}</p>{/if}
  {/if}
</div>

<style>
  .links,
  .link {
    display: grid;
    gap: 8px;
  }
  .link {
    background: var(--surface-2);
    border-radius: var(--radius-sm);
    padding: 12px 14px;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: baseline;
  }
  .intro {
    margin: 0;
  }
</style>
