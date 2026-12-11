<script lang="ts">
  import { MANIFESTS } from '../../lib/connectors/manifest';
  import type { CaldavAccount, RemoteCalendar } from '../../lib/caldav';
  import AccountForm from './AccountForm.svelte';

  /**
   * Adds a CalDAV account (iCloud or another server). The server checks it by listing its
   * calendars, keeps the password encrypted, and the account can then feed any tracker. The
   * fields come from the `calendar` manifest.
   */
  let {
    oncreated,
    oncancel,
  }: { oncreated: (account: CaldavAccount, calendars: RemoteCalendar[]) => void; oncancel?: () => void } = $props();
  const form = MANIFESTS.calendar.form!;
</script>

<AccountForm
  {form}
  {oncancel}
  oncreated={(r: { account: CaldavAccount; calendars: RemoteCalendar[] }) => oncreated(r.account, r.calendars)}
/>
