/** A set of folds where only one is open at a time: opening one closes the previous. */
export function createFolds(initial: string | null = null) {
  let open = $state<string | null>(initial);
  return {
    get open() {
      return open;
    },
    set open(id: string | null) {
      open = id;
    },
    /** Props for a `<Fold>`: whether it is open, and how to toggle it. */
    fold: (id: string) => ({ open: open === id, ontoggle: () => (open = open === id ? null : id) }),
  };
}
