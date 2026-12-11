<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import type { Key } from '../../lib/i18n/fr';
  import type { Form } from '../../lib/connectors/manifest';

  /**
   * The account form of a connector, built from its manifest: text and secret fields, checkboxes,
   * their help and the rules between them. `values` holds what is typed (a checkbox is a boolean);
   * `stored` says which secrets the server already keeps (leaving them empty keeps them); `valid`
   * says whether the account can be saved.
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

  const text = (k: string | undefined) => (k ? t(k as Key) : '');
  const has = (key: string) =>
    (typeof values[key] === 'string' && (values[key] as string).trim() !== '') || !!stored[key];

  /** The checkboxes that are on but wait for a secret that is missing. */
  const missing = $derived(form.fields.filter((f) => f.needs && values[f.key] === true && !has(f.needs.field)));
  const complete = $derived(
    form.fields.every((f) => !f.required || (f.type === 'checkbox' ? values[f.key] === true : has(f.key))) &&
      (form.at_least_one ?? []).every((group) => group.some((k) => values[k] === true)) &&
      missing.length === 0,
  );
  $effect(() => {
    valid = complete;
  });
</script>

<div class="connector-form">
  {#if form.intro}<p class="small muted" style="margin-top:0">{text(form.intro)}</p>{/if}
  {#each form.fields as f (f.key)}
    {#if f.type === 'checkbox'}
      <label class="check">
        <input type="checkbox" bind:checked={values[f.key] as boolean} />
        {f.icon ?? ''}
        {text(f.label)}
      </label>
    {:else}
      <label class="field">
        <span>{text(f.label)}</span>
        <input
          type={f.type === 'secret' ? 'password' : 'text'}
          bind:value={values[f.key] as string}
          autocomplete="off"
          autocapitalize={f.autocapitalize}
          spellcheck="false"
          maxlength={f.maxlength}
        />
      </label>
      {#if f.help || f.link}
        <p class="small muted">
          {stored[f.key] && f.help_stored ? text(f.help_stored) : text(f.help)}
          {#if f.link}<a href={f.link.url} target="_blank" rel="noreferrer">{text(f.link.label)}</a>{/if}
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
    gap: 6px;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 6px 0;
  }
</style>
