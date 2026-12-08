export interface Health {
  name: string;
  version: string;
  auth: {
    registration: boolean;
    passkey: boolean;
    passkey_registration: boolean;
    oidc: { id: string; name: string }[];
  };
}

export interface Identity {
  id: string;
  kind: 'oidc' | 'passkey';
  provider: string;
  label: string | null;
  created_at: string;
  last_used_at: string | null;
}

/** Sync state (filled by the sync client in self-hosted mode). */
export const sync = $state({
  mode: 'solo' as 'solo' | 'server',
  /** Detection of the server and of the finished session (avoids showing the home screen then sign-in). */
  checked: false,
  health: null as Health | null,
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  status: 'idle' as 'idle' | 'syncing' | 'error',
  error: '',
  /** Files the server could not take (no room): shown beside the sync status, not an error. */
  skippedFiles: 0,
  lastSyncAt: null as string | null,
  user: null as null | { id: string; display_name: string | null },
  identities: [] as Identity[],
});
