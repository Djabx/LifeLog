<script lang="ts">
  /** Holds the state a real screen would, so the form can be tried alone. */
  import ConnectorForm from '../components/ConnectorForm.svelte';
  import type { Form } from '../../lib/connectors/manifest';
  let {
    form,
    initial,
    stored = {},
  }: { form: Form; initial: Record<string, string | boolean>; stored?: Record<string, boolean> } = $props();
  // svelte-ignore state_referenced_locally
  let values = $state<Record<string, string | boolean>>({ ...initial });
  let valid = $state(false);
</script>

<ConnectorForm {form} bind:values bind:valid {stored} />
<output data-testid="valid">{valid ? 'valid' : 'invalid'}</output>
