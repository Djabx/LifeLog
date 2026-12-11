<script lang="ts">
  import { db } from '../../lib/db/client';
  import type { Attachment } from '../../lib/db/attachments';
  import { t } from '../../lib/i18n/index.svelte';
  import { app } from '../../lib/state.svelte';
  import TrackView from './TrackView.svelte';
  import { attachAll, downloadAttachment, fileBytes, fmtBytes, readFile, type PendingFile } from '../../lib/attach';

  /**
   * The files of an entry: the ones already attached, and, for an entry not saved yet, the ones
   * waiting for it (`pending`, attached when the dialog saves).
   */
  let { eventId, pending = $bindable([]) }: { eventId: string | null; pending?: PendingFile[] } = $props();

  let list = $state<Attachment[]>([]);
  let busy = $state(false);
  /** The trace currently shown (one at a time, its bytes dropped when closed). */
  let open = $state<{ id: string; bytes: Uint8Array | null | undefined } | null>(null);

  const viewable = (a: Attachment) => a.kind === 'trace' && /\.(gpx|tcx|fit)$/i.test(a.name);

  async function toggle(a: Attachment) {
    if (open?.id === a.id) {
      open = null;
      return;
    }
    open = { id: a.id, bytes: undefined };
    const bytes = await fileBytes(a);
    if (open?.id === a.id) open = { id: a.id, bytes };
  }

  $effect(() => {
    void app.rev;
    if (!eventId) return;
    const id = eventId;
    void db.call('listAttachments', id).then((rows) => {
      if (id === eventId) list = rows;
    });
  });

  async function pick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    busy = true;
    try {
      const read = await Promise.all(files.map(readFile));
      if (eventId) await attachAll(eventId, read);
      else pending = [...pending, ...read];
    } finally {
      busy = false;
    }
  }

  async function remove(a: Attachment) {
    await db.write('removeAttachment', a.id);
  }

  const icon = (kind: string) => (kind === 'trace' ? '📍' : kind === 'photo' ? '🖼️' : '📄');
</script>

<section class="attach" aria-label={t('attach.title')}>
  <strong class="title">
    {t('attach.title')}{#if list.length + pending.length}{' · '}{list.length + pending.length}{/if}
  </strong>
  {#if list.length || pending.length}
    <ul class="list">
      {#each list as a (a.id)}
        <li class="row">
          {#if a.thumb}<img src={a.thumb} alt="" width="40" height="40" />{:else}<span class="ico" aria-hidden="true">
              {icon(a.kind)}
            </span>{/if}
          <span class="grow name"><span>{a.name}</span> <span class="small muted">{fmtBytes(a.size)}</span></span>
          {#if viewable(a)}
            <button
              type="button"
              class="btn small"
              onclick={() => void toggle(a)}
              aria-expanded={open?.id === a.id}
              aria-label="{open?.id === a.id ? t('track.hide') : t('track.view')} {a.name}"
              title={open?.id === a.id ? t('track.hide') : t('track.view')}
            >
              🗺️
            </button>
          {/if}
          <button
            type="button"
            class="btn small"
            onclick={() => void downloadAttachment(a)}
            aria-label="{t('attach.download')} {a.name}"
          >
            ⬇
          </button>
          <button
            type="button"
            class="btn small danger"
            onclick={() => void remove(a)}
            aria-label="{t('attach.remove')} {a.name}"
          >
            ✕
          </button>
        </li>
        {#if open?.id === a.id}
          <li class="viewer">
            {#if open.bytes}<TrackView bytes={open.bytes} />{:else if open.bytes === null}<p class="muted">
                {t('attach.err.gone')}
              </p>{/if}
          </li>
        {/if}
      {/each}
      {#each pending as p, i (i)}
        <li class="row">
          {#if p.thumb}<img src={p.thumb} alt="" width="40" height="40" />{:else}<span class="ico" aria-hidden="true">
              📄
            </span>{/if}
          <span class="grow name">
            <span>{p.name}</span>
            <span class="small muted">{fmtBytes(p.bytes.byteLength)} · {t('attach.pending')}</span>
          </span>
          <button
            type="button"
            class="btn small danger"
            onclick={() => (pending = pending.filter((_, k) => k !== i))}
            aria-label="{t('attach.remove')} {p.name}"
          >
            ✕
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  <label class="btn small add" class:busy>
    ＋ {t('attach.add')}
    <input type="file" multiple onchange={pick} disabled={busy} aria-label={t('attach.add')} />
  </label>
</section>

<style>
  .attach {
    margin: 4px 0 12px;
  }
  .title {
    display: block;
    margin: 0 0 6px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 0;
  }
  .name {
    display: flex;
    flex-direction: column;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .ico {
    width: 40px;
    height: 40px;
    display: grid;
    place-items: center;
    font-size: 1.4rem;
    background: var(--surface-2);
    border-radius: var(--radius-sm);
  }
  img {
    object-fit: cover;
    border-radius: var(--radius-sm);
  }
  .add {
    position: relative;
    display: inline-block;
    cursor: pointer;
  }
  .add input {
    position: absolute;
    inset: 0;
    opacity: 0;
    cursor: pointer;
    width: 100%;
  }
  .busy {
    opacity: 0.6;
  }
</style>
