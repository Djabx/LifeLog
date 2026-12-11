<script lang="ts">
  import { MANIFESTS } from '../../lib/connectors/manifest';
  import type { ForgeAccount } from '../../lib/forges';
  import AccountForm from './AccountForm.svelte';

  /**
   * Adds a forge account (GitHub, GitLab, Forgejo/Gitea) with a read-only token. The server
   * checks the token, keeps it encrypted, and the account can then feed any tracker. The fields
   * come from the `forge` manifest.
   */
  let { oncreated, oncancel }: { oncreated: (account: ForgeAccount, repos: number) => void; oncancel?: () => void } =
    $props();
  const form = MANIFESTS.forge.form!;
</script>

<AccountForm
  {form}
  {oncancel}
  oncreated={(r: { account: ForgeAccount; repos: number }) => oncreated(r.account, r.repos)}
/>
