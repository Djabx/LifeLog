/** Text as searches compare it: no case, no accents. */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

export const searchWords = (query: string) => fold(query).split(/\s+/).filter(Boolean);
