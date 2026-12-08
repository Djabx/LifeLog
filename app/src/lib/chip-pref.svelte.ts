import { readJson, writeJson } from './local-json';

/** A choice remembered per home chip on this device (tiles or list, sort order…). */
export function chipPref<T extends string>(storageKey: string) {
  let map = $state<Record<string, T>>(readJson(storageKey, {}));
  return {
    /** The remembered choice for this chip, `undefined` when none: the caller picks a default. */
    get: (chip: string): T | undefined => map[chip],
    set(chip: string, value: T) {
      map = { ...map, [chip]: value };
      writeJson(storageKey, map);
    },
  };
}
