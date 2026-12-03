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

  src = lib.fileset.toSource {
    root = ../app;
    fileset = lib.fileset.difference ../app (
      lib.fileset.unions [
        (lib.fileset.maybeMissing ../app/node_modules)
        (lib.fileset.maybeMissing ../app/dist)
      ]
    );
  };

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    pnpm = pnpm;
    fetcherVersion = 4;
    hash = "sha256-0WCnVqAPgPtUgdzFPHLbXsxCdo9ZrrrFZoN99HKZQRE=";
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
