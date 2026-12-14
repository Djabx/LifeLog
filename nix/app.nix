# PWA LifeLog (fichiers statiques). mode = "auto" (servie par le serveur) ou "solo" (GitHub Pages).
{
  lib,
  stdenv,
  nodejs_24,
  pnpm,
  fetchPnpmDeps,
  pnpmConfigHook,
  mode ? "auto",
  # Short commit hash shown in About (no .git inside the build sandbox).
  commit ? "unknown",
}:

stdenv.mkDerivation (finalAttrs: {
  pname = "lifelog-app";
  # Version tenue par release-please dans package.json.
  version = (lib.importJSON ../app/package.json).version;

  # `connectors/` (manifests, strings, fixtures) is shared with the server: the app reads it with
  # `import.meta.glob` (and links the schema), so the build sees both directories and works in `app/`.
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      (lib.fileset.difference ../app (
        lib.fileset.unions [
          (lib.fileset.maybeMissing ../app/node_modules)
          (lib.fileset.maybeMissing ../app/dist)
        ]
      ))
      ../connectors
      # The readable layer of the SQLite export, shared with the server (imported by app/src/lib/db/store.ts).
      ../exports
      # The synced columns, generated from the server migrations: a test checks the app's lists against it.
      ../docs/sync-columns.json
    ];
  };
  sourceRoot = "source/app";

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs)
      pname
      version
      src
      sourceRoot
      ;
    pnpm = pnpm;
    fetcherVersion = 4;
    hash = "sha256-NRYcbQia2/mwS3t7Sm5n06mqDX6gHUXQGKEpus0jpjg=";
  };

  nativeBuildInputs = [
    nodejs_24
    pnpm
    pnpmConfigHook
  ];

  env = {
    LIFELOG_MODE = mode;
    LIFELOG_COMMIT = commit;
  };

  buildPhase = ''
    runHook preBuild
    pnpm test
    pnpm build
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    cp -r dist $out
    runHook postInstall
  '';

  meta = {
    description = "PWA LifeLog";
    license = lib.licenses.mit;
  };
})
