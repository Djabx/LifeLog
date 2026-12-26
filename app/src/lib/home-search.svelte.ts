/** The home screen's search, kept while an event it found is being read (ADR 0086). */
export const homeSearch = $state({
  open: false,
  query: '',
  /** How many events are listed. */
  limit: 20,
  /** The event opened from the results, and where the results were scrolled to. */
  opened: null as { id: string; scroll: number } | null,
});

export function closeHomeSearch() {
  Object.assign(homeSearch, { open: false, query: '', limit: 20, opened: null });
}
