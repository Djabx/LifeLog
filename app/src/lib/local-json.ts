/** Reads a JSON object remembered on this device; `fallback` when missing, broken or unavailable. */
export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null');
    return raw && typeof raw === 'object' ? (raw as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Remembers a JSON value on this device. Silent when storage is unavailable (private mode). */
export function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode: it is simply not remembered */
  }
}
