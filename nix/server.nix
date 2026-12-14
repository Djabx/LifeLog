# Serveur LifeLog, avec la PWA embarquée (servie sur la même origine).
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
  # Version tenue par release-please dans Cargo.toml.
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

  # Les tests (SQLite et PostgreSQL) tournent dans la CI GitHub (job server) ;
  # les relancer ici recompilerait tout le projet une seconde fois.
  doCheck = false;

  # libsqlite3-sys n'embarque plus SQLite : il se lie à la bibliothèque du
  # système (sans elle : « cannot find -lsqlite3 » avec nixpkgs 26.11).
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
