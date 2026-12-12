#!/usr/bin/env python3
"""Draws the SQL model of the server database (Mermaid) from the SQLite migrations.

    python3 docs/model-sql.py           rewrites the block between the markers of docs/MODEL.md
    python3 docs/model-sql.py --check   fails when that block is out of date (run by CI)
"""
import glob, os, sqlite3, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
DOC = os.path.join(ROOT, "docs", "MODEL.md")
START, END = "<!-- sql:start -->", "<!-- sql:end -->"

# Links that cannot be told from the column name alone: (table, column) -> table.
LINKS = {
    ("forge_link", "account_id"): "forge_account",
    ("calendar_feed", "account_id"): "caldav_account",
    ("connector_link", "account_id"): "connector_account",
    ("out_delivery", "hook_id"): "out_hook",
    ("lichess_account", "games_tile"): "tile",
    ("lichess_account", "puzzles_tile"): "tile",
    ("attachment", "sha256"): "blob",
}


def build() -> str:
    db = sqlite3.connect(":memory:")
    for f in sorted(glob.glob(os.path.join(ROOT, "server", "migrations", "sqlite", "*.sql"))):
        db.executescript(open(f).read())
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
    if "--check" in sys.argv:
        if new != doc:
            print("docs/MODEL.md is out of date: run `python3 docs/model-sql.py`")
            return 1
        return 0
    open(DOC, "w").write(new)
    return 0


sys.exit(main())
