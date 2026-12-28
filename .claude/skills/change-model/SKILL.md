---
name: change-model
description: Change a table, a column or a link between objects (tile, stream, event, account, link). Use for any migration or edit of docs/MODEL.md.
---

1. Write the ADR first (skill `new-adr`): a model change is a structuring choice.
2. Add a migration for **both** engines: `server/migrations/sqlite/` and `server/migrations/postgres/` (never edit an applied one; migrations are found from their file names and checksummed, ADR 0009).
3. A synced column needs both sides: `docs/sync-columns.json` (generated, below), the app store and the server. The sync keeps columns it does not know (ADR 0001); an old client must not erase newer columns.
4. Update `docs/MODEL.md` (objects and relations) in the same PR, then run `python3 docs/model-sql.py` to regenerate its SQL view and `docs/sync-columns.json`; CI runs `python3 docs/model-sql.py --check`. The formatting hook already does this after a migration edit.
5. Follow the change in `README.md`, `docs/SPEC.md` and `docs/CONNECTORS.md` where they describe it.
6. Tests: `cargo test` (also with `LIFELOG_TEST_DB=pg` for anything that differs between engines) and the app tests; keep the 80% coverage floor.
7. Privacy: "delete permanently" must remove the rows, no soft-delete leftovers. Memory must not grow with the amount of data.
