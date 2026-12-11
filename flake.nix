{
  description = "LifeLog: track what matters";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAll (
        pkgs:
        let
          app = pkgs.callPackage ./nix/app.nix {
            commit = self.shortRev or self.dirtyShortRev or "unknown";
          };
          server = pkgs.callPackage ./nix/server.nix { inherit app; };
        in
        {
          inherit app server;
          # Version GitHub Pages : jamais de serveur.
          app-solo = app.override { mode = "solo"; };
          default = server;
        }
        // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
          docker = pkgs.callPackage ./nix/docker.nix { inherit server; };
        }
      );

      devShells = forAll (pkgs: {
        default = pkgs.mkShell {
          packages = with pkgs; [
            cargo
            rustc
            rustfmt
            clippy
            rust-analyzer
            nodejs_24
            pnpm
            sqlite
            postgresql
          ];
          RUST_SRC_PATH = "${pkgs.rustPlatform.rustLibSrc}";
        };
      });

      checks = forAll (pkgs: {
        inherit (self.packages.${pkgs.stdenv.hostPlatform.system}) app server;
        # The Nix files are formatted (nix fmt).
        format = pkgs.runCommand "check-nix-format" { nativeBuildInputs = [ pkgs.nixfmt ]; } ''
          nixfmt --check ${./flake.nix} ${./nix}/*.nix
          touch $out
        '';
      });

      nixosModules.default = import ./nix/module.nix self;
      nixosModules.lifelog = self.nixosModules.default;

      formatter = forAll (pkgs: pkgs.nixfmt);
    };
}
