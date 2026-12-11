/**
 * CalDAV accounts (iCloud, Nextcloud…), set once in the general settings: each of their
 * calendars can then feed a tracker (server mode). The password stays on the server.
 */
import { t } from '@app/lib/i18n/index.svelte';

export const ICLOUD = 'https://caldav.icloud.com/';

/** A CalDAV account of the user. */
export interface CaldavAccount {
  id: string;
  server: string;
  username: string;
  /** « alex · caldav.icloud.com ». */
  hint: string;
  created_at: string;
}

/** A calendar of an account, to pick one. */
export interface RemoteCalendar {
  url: string;
  name: string;
  color: string | null;
}

/** How an account is named in a list: « iCloud · me@icloud.com » or its hint. */
export function caldavName(a: Pick<CaldavAccount, 'server' | 'username' | 'hint'>, icloud: string): string {
  return a.server === ICLOUD ? `${icloud} · ${a.username}` : a.hint;
}

/** How a CalDAV account is named in a list, in the current language. */
export const calName = (a: CaldavAccount) => caldavName(a, t('calendar.dav.icloud'));
