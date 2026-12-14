# The LifeLog server, with the PWA built in (served on the same origin).
{
  lib,
  rustPlatform,
  makeWrapper,
  pkg-config,
  sqlite,
  app,
}:

rustPlatform.buildRustPackage {
  pname = "lifelog-server";
  # Version kept by release-please in Cargo.toml.
  version = (lib.importTOML ../server/Cargo.toml).package.version;

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      # The connectors (manifests, strings, Rust modules): build.rs reads ../connectors.
      ../connectors
      # The readable layer of the SQLite export, shared with the app (included by server/src/export.rs).
      ../exports
      ../server/Cargo.toml
      ../server/build.rs
      ../server/Cargo.lock
      ../server/src
      ../server/migrations
      ../server/tests
    ];
  };

  sourceRoot = "source/server";

  cargoLock.lockFile = ../server/Cargo.lock;

  # The tests (SQLite and PostgreSQL) run in the GitHub CI (server jobs);
  # running them here would build the whole project a second time.
  doCheck = false;

  # libsqlite3-sys no longer bundles SQLite: it links to the system library
  # (without it: « cannot find -lsqlite3 » with nixpkgs 26.11).
  nativeBuildInputs = [
    makeWrapper
    pkg-config
  ];

  buildInputs = [ sqlite ];

  postInstall = ''
    mkdir -p $out/share/lifelog
    ln -s ${app} $out/share/lifelog/www
    wrapProgram $out/bin/lifelog-server \
      --set-default LIFELOG_STATIC_DIR $out/share/lifelog/www
  '';

  passthru = { inherit app; };

  meta = {
    description = "Self-hosted sync server for LifeLog";
    license = lib.licenses.mit;
    mainProgram = "lifelog-server";
  };
}
