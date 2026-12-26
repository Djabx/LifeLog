<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import type { Key } from '../../lib/i18n/fr';
  import type { FieldVariant, Form, FormField, FormLink, When } from '../../lib/connectors/manifest';
  import { linkHooks } from '../../lib/connectors/form-hooks';

  /**
   * The account form of a connector, built from its manifest: text and secret fields, checkboxes,
   * buttons to choose one thing, notes, their help and the rules between them. `values` holds what
   * is typed (a checkbox is a boolean); `stored` says which secrets the server already keeps
   * (leaving them empty keeps them); `valid` says whether the account can be saved.
   */
  let {
    form,
    values = $bindable({}),
    stored = {},
    valid = $bindable(false),
  }: {
    form: Form;
    values: Record<string, string | boolean>;
    stored?: Record<string, boolean>;
    valid?: boolean;
  } = $props();

  const text = (k: string | undefined, args?: Record<string, string>) => (k ? t(k as Key, args) : '');
  const has = (key: string) =>
    (typeof values[key] === 'string' && (values[key] as string).trim() !== '') || !!stored[key];

  const holds = (w: When | undefined) => !w || w.in.includes(String(values[w.field] ?? ''));
  /** The field as it is for the current values: its base, changed by the first variant that applies. */
  const now = (f: FormField): FormField & Partial<FieldVariant> => {
    const v = f.variants?.find((x) => holds(x.when));
    return v ? { ...f, ...v } : f;
  };
  const shown = $derived(form.fields.filter((f) => !f.hidden && holds(f.show_when)).map(now));

  /** The checkboxes that are on but wait for a secret that is missing. */
  const missing = $derived(shown.filter((f) => f.needs && values[f.key] === true && !has(f.needs.field)));
  const complete = $derived(
    shown.every((f) => !f.required || (f.type === 'checkbox' ? values[f.key] === true : has(f.key))) &&
      (form.at_least_one ?? []).every((group) => group.some((k) => values[k] === true)) &&
      missing.length === 0,
  );
  $effect(() => {
    valid = complete;
  });

  function pick(f: FormField, value: string) {
    values[f.key] = value;
    for (const [k, v] of Object.entries(f.options?.find((o) => o.value === value)?.set ?? {})) values[k] = v;
  }

  /** A link's address and label values: fixed, or worked out by its hook from what is typed. */
  function linkOf(l: FormLink) {
    if (l.hook) {
      const r = linkHooks()[l.hook]?.(values);
      return r?.url ? { url: r.url, args: r.args } : null;
    }
    return l.url ? { url: l.url, args: undefined } : null;
  }
</script>

<div class="connector-form">
  {#if form.intro}<p class="small muted" style="margin-top:0">{text(form.intro)}</p>{/if}
  {#each shown as f (f.key)}
    {#if f.type === 'checkbox'}
      <label class="check">
        <input type="checkbox" bind:checked={values[f.key] as boolean} />
        {f.icon ?? ''}
        {text(f.label)}
      </label>
      {#if f.help}<p class="small muted">{text(f.help)}</p>{/if}
    {:else if f.type === 'choice'}
      <div class="field">
        {#if !f.hide_label}<span>{text(f.label)}</span>{/if}
        <div class="segmented" role="group" aria-label={f.hide_label ? text(f.label) : undefined}>
          {#each f.options ?? [] as o (o.value)}
            <button type="button" aria-pressed={values[f.key] === o.value} onclick={() => pick(f, o.value)}>
              {o.icon ? `${o.icon} ` : ''}{text(o.label)}
            </button>
          {/each}
        </div>
      </div>
    {:else if f.type === 'note'}
      {const link = $derived(f.link ? linkOf(f.link) : null)}
      <p class={f.tone === 'warn' ? 'banner warn small' : f.help ? 'small muted' : 'small'}>
        {text(f.help)}
        {#if f.link && link}<a href={link.url} target="_blank" rel="noreferrer">{text(f.link.label, link.args)}</a>{/if}
      </p>
    {:else}
      {const link = $derived(f.link ? linkOf(f.link) : null)}
      <label class="field">
        <span>{text(f.label)}</span>
        <input
          type={f.type === 'secret' ? 'password' : 'text'}
          class={{ mono: f.mono }}
          bind:value={values[f.key] as string}
          autocomplete={(f.autocomplete ?? 'off') as 'off'}
          autocapitalize={f.autocapitalize}
          spellcheck="false"
          maxlength={f.maxlength}
          placeholder={f.placeholder ? text(f.placeholder) : undefined}
        />
      </label>
      {#if f.link?.standalone && link}
        <p class="small"><a href={link.url} target="_blank" rel="noreferrer">{text(f.link.label, link.args)}</a></p>
      {/if}
      {#if f.help || (link && !f.link?.standalone)}
        <p class="small muted">
          {stored[f.key] && f.help_stored ? text(f.help_stored) : text(f.help)}
          {#if f.link && link && !f.link.standalone}<a href={link.url} target="_blank" rel="noreferrer">
              {text(f.link.label, link.args)}
            </a>{/if}
        </p>
      {/if}
    {/if}
  {/each}
  {#each missing as f (f.key)}<p class="small danger">{text(f.needs?.message)}</p>{/each}
  {#if form.outro}<p class="small muted">{text(form.outro)}</p>{/if}
</div>

<style>
  .connector-form {
    display: grid;
    gap: var(--connector-gap, 6px);
  }
  .check {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 6px 0;
  }
  .mono {
    font-family: ui-monospace, monospace;
    font-size: 0.9rem;
  }
</style>
