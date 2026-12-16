#!/usr/bin/env python3
"""Draws the SQL model of the server database (Mermaid) from the SQLite migrations, and lists
the columns of the synced tables in docs/sync-columns.json (checked by the app and server tests).

    python3 docs/model-sql.py           rewrites the block between the markers of docs/MODEL.md and the JSON file
    python3 docs/model-sql.py --check   fails when either is out of date (run by CI)
"""
import glob, json, os, sqlite3, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
DOC = os.path.join(ROOT, "docs", "MODEL.md")
COLUMNS = os.path.join(ROOT, "docs", "sync-columns.json")
# Tables that travel through the sync, and the server-only columns they carry.
SYNCED = ["tile", "tile_field", "event", "attachment", "source_look", "tag_order", "purge"]
SERVER_ONLY = {"user_id", "server_seq"}
START, END = "<!-- sql:start -->", "<!-- sql:end -->"

# Links that cannot be told from the column name alone: (table, column) -> table.
LINKS = {
    ("connector_link", "account_id"): "connector_account",
    ("out_delivery", "hook_id"): "out_hook",
    ("attachment", "sha256"): "blob",
}


def migrated() -> sqlite3.Connection:
    db = sqlite3.connect(":memory:")
    for f in sorted(glob.glob(os.path.join(ROOT, "server", "migrations", "sqlite", "*.sql"))):
        db.executescript(open(f).read())
    return db


def sync_columns() -> str:
    db = migrated()
    out = {
        t: [name for _, name, *_ in db.execute(f"PRAGMA table_info({t})") if name not in SERVER_ONLY]
        for t in SYNCED
    }
    return json.dumps(out, indent=2) + "\n"


def build() -> str:
    db = migrated()
    tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
    out, rels = ["erDiagram"], []
    for t in tables:
        out.append(f"    {t} {{")
        for _, name, typ, notnull, _, pk in db.execute(f"PRAGMA table_info({t})"):
            tags = []
            if pk:
                tags.append("PK")
            target = LINKS.get((t, name))
            if target is None and name.endswith("_id") and name != "user_id":
                guess = name[: -len("_id")]
                target = guess if guess in tables else None
            if target and target != t:
                tags.append("FK")
                rels.append(f"    {target} ||--o{{ {t} : \"{name}\"")
            out.append(f"        {(typ or 'TEXT').lower()} {name}" + (f" {','.join(tags)}" if tags else ""))
        out.append("    }")
    out += sorted(set(rels))
    return "\n".join(out)


def block() -> str:
    return f"{START}\n```mermaid\n{build()}\n```\n{END}"


def main() -> int:
    doc = open(DOC).read()
    a, b = doc.index(START), doc.index(END) + len(END)
    new = doc[:a] + block() + doc[b:]
    cols = sync_columns()
    old_cols = open(COLUMNS).read() if os.path.exists(COLUMNS) else ""
    if "--check" in sys.argv:
        if new != doc or cols != old_cols:
            print("docs/MODEL.md or docs/sync-columns.json is out of date: run `python3 docs/model-sql.py`")
            return 1
        return 0
    open(DOC, "w").write(new)
    open(COLUMNS, "w").write(cols)
    return 0


sys.exit(main())
