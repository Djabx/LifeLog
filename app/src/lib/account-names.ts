import { app } from './state.svelte';

/** A tile's name, also when it is in the trash (never its raw id unless it is unknown). */
export const tileName = (id: string) =>
  (app.tiles.find((x) => x.id === id) ?? app.deleted.find((x) => x.id === id))?.name ?? id;

/** True when the tile is in the trash (its page does not exist, it is restored from Settings). */
export const isTrashed = (id: string) => !app.tiles.some((x) => x.id === id) && app.deleted.some((x) => x.id === id);
