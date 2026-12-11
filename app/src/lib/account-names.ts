import { caldavName } from '@connectors/calendar/app/caldav';
import type { CaldavAccount } from '@connectors/calendar/app/caldav';
import { forgeIcon, forgeName } from './forges';
import { lookOf } from './sources.svelte';
import type { ForgeAccount, ForgeKind } from './forges';
import { t } from './i18n/index.svelte';

/** « GitHub », « Forgejo »… in the current language. */
export const kindLabel = (k: ForgeKind) => t(`forge.kind.${k}`);

type Named = Pick<ForgeAccount, 'kind' | 'base_url' | 'login'> & {
  name?: string | null;
  icon?: string | null;
  id?: string;
  account_id?: string;
};
/** The look of a forge account is kept under the key of the account (a link to it carries `account_id`). */
const lookKey = (a: Named) => `forge:${a.account_id ?? a.id}`;

/** How a forge account is named in a list: what the user chose, else the server's name, else the default. */
export const nameOf = (a: Named) => lookOf(lookKey(a))?.label || forgeName(a, kindLabel(a.kind));

/** The icon of a forge account in a list, with the same precedence. */
export const iconOf = (a: Named) => lookOf(lookKey(a))?.icon || forgeIcon(a);

/** How a CalDAV account is named in a list. */
export const calName = (a: CaldavAccount) => caldavName(a, t('calendar.dav.icloud'));
