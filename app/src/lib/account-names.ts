import { caldavName } from './caldav';
import type { CaldavAccount } from './caldav';
import { forgeName } from './forges';
import type { ForgeAccount, ForgeKind } from './forges';
import { t } from './i18n/index.svelte';

/** « GitHub », « Forgejo »… in the current language. */
export const kindLabel = (k: ForgeKind) => t(`forge.kind.${k}`);

/** How a forge account is named in a list. */
export const nameOf = (a: Pick<ForgeAccount, 'kind' | 'base_url' | 'login'> & { name?: string | null }) => forgeName(a, kindLabel(a.kind));

/** How a CalDAV account is named in a list. */
export const calName = (a: CaldavAccount) => caldavName(a, t('cal.dav.icloud'));
