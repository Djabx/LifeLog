//! Finds the connectors in `../connectors/<id>/` and tells the crate about them, so that adding a
//! connector is adding a directory:
//! - `manifest.json`: embedded (`connector_manifests.rs`);
//! - `server/mod.rs`: becomes the module `crate::<id>` (`connector_modules.rs`); when it has
//!   `impl Reader for <Type>`, that type is a connector with generic accounts
//!   (`connector_readers.rs`, see `src/accounts.rs`); when it has `pub fn import_routes()`, they
//!   are mounted under `/api/v1/import/<id>` (`connector_imports.rs`, see `src/imports.rs`).
//!
//! It also lists the SQL migrations (`migrations.rs`): `migrations/{postgres,sqlite}/NNNN_name.sql`,
//! the version being the file's number. Both dialects must have the same files, numbered from 1
//! without a gap, or the build fails.

use std::fmt::Write as _;
use std::path::Path;
use std::{env, fs};

/// The migrations of both dialects, checked against each other, as Rust source.
fn migrations() -> String {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    println!("cargo:rerun-if-changed={}", dir.display());
    let list = |dialect: &str| -> Vec<(u32, String)> {
        let mut v: Vec<(u32, String)> = fs::read_dir(dir.join(dialect))
            .expect("migrations directory")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".sql"))
            .map(|n| {
                let number = n
                    .split('_')
                    .next()
                    .and_then(|d| d.parse().ok())
                    .unwrap_or_else(|| panic!("migration {dialect}/{n}: no NNNN_ number"));
                (number, n)
            })
            .collect();
        v.sort();
        for (i, (number, name)) in v.iter().enumerate() {
            assert_eq!(
                *number as usize,
                i + 1,
                "migration {dialect}/{name}: versions must go 1, 2, 3… without a gap or a twin"
            );
        }
        v
    };
    let (pg, sqlite) = (list("postgres"), list("sqlite"));
    let names = |v: &[(u32, String)]| v.iter().map(|m| m.1.clone()).collect::<Vec<_>>();
    assert_eq!(
        names(&pg),
        names(&sqlite),
        "postgres and sqlite migrations must be the same files"
    );
    let mut out = String::new();
    for (dialect, v) in [("PG", &pg), ("SQLITE", &sqlite)] {
        let folder = if dialect == "PG" {
            "postgres"
        } else {
            "sqlite"
        };
        writeln!(out, "pub const {dialect}_MIGRATIONS: &[Migration] = &[").unwrap();
        for (number, name) in v {
            let path = dir
                .join(folder)
                .join(name)
                .canonicalize()
                .expect("migration path");
            writeln!(
                out,
                "    Migration {{ version: {number}, name: {name:?}, sql: include_str!({:?}) }},",
                path.display().to_string()
            )
            .unwrap();
        }
        writeln!(out, "];").unwrap();
    }
    out
}

fn main() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../connectors");
    println!("cargo:rerun-if-changed={}", root.display());
    let mut ids: Vec<String> = fs::read_dir(&root)
        .expect("connectors directory")
        .filter_map(|e| e.ok())
        .filter(|e| e.path().join("manifest.json").is_file())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    ids.sort();

    let (mut manifests, mut modules, mut readers, mut imports) =
        (String::new(), String::new(), String::new(), String::new());
    for id in &ids {
        let dir = root.canonicalize().expect("connectors path").join(id);
        println!("cargo:rerun-if-changed={}", dir.display());
        let manifest = dir.join("manifest.json");
        writeln!(
            manifests,
            "    include_str!({:?}),",
            manifest.display().to_string()
        )
        .unwrap();
        let module = dir.join("server/mod.rs");
        if module.is_file() {
            assert!(
                id.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "connector id {id:?} is not a module name"
            );
            let path = module.display().to_string();
            writeln!(modules, "#[path = {path:?}]\npub mod {id};").unwrap();
            let code = fs::read_to_string(&module).expect("connector module");
            if let Some(i) = code.find("impl Reader for ") {
                let ty: String = code[i + "impl Reader for ".len()..]
                    .chars()
                    .take_while(|c| c.is_alphanumeric() || *c == '_')
                    .collect();
                writeln!(readers, "    {id:?} => crate::{id}::{ty},").unwrap();
            }
            if code.contains("pub fn import_routes()") {
                writeln!(
                    imports,
                    "        .nest(\"/import/{id}\", crate::{id}::import_routes())"
                )
                .unwrap();
            }
        }
    }
    let out = env::var("OUT_DIR").expect("OUT_DIR");
    let out = Path::new(&out);
    let write = |name: &str, body: String| fs::write(out.join(name), body).expect("generated file");
    write("connector_manifests.rs", format!("&[\n{manifests}]"));
    write("connector_modules.rs", modules);
    write("migrations.rs", migrations());
    write(
        "connector_imports.rs",
        format!("axum::Router::new()\n{imports}"),
    );
    write(
        "connector_readers.rs",
        format!("readers! {{\n{readers}}}\n"),
    );
}
