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
          # GitHub Pages version: never a server.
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

      checks = forAll (
        pkgs:
        {
          inherit (self.packages.${pkgs.stdenv.hostPlatform.system}) app server;
          # The Nix files are formatted (nix fmt).
          format = pkgs.runCommand "check-nix-format" { nativeBuildInputs = [ pkgs.nixfmt ]; } ''
            nixfmt --check ${./flake.nix} ${./nix}/*.nix
            touch $out
          '';
        }
        // nixpkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
          # The NixOS module evaluates and its unit keeps its hardening (SEC-8): the kernel-level
          # network wall only when webhooks may not reach the local network.
          module =
            let
              unit =
                local:
                (nixpkgs.lib.nixosSystem {
                  system = pkgs.stdenv.hostPlatform.system;
                  modules = [
                    self.nixosModules.default
                    {
                      boot.loader.grub.enable = false;
                      fileSystems."/" = {
                        device = "none";
                        fsType = "tmpfs";
                      };
                      system.stateVersion = "26.11";
                      services.lifelog = {
                        enable = true;
                        publicUrl = "https://lifelog.example.org";
                        webhooks.localTargets = local;
                        ipAddressAllow = [ "192.168.1.10" ];
                      };
                    }
                  ];
                }).config.systemd.services.lifelog.serviceConfig;
              open = unit true;
              closed = unit false;
            in
            assert open.ProtectProc == "invisible" && open.ProcSubset == "pid";
            assert open.RestrictSUIDSGID && open.RemoveIPC && open.ProtectKernelLogs && open.PrivateUsers;
            assert !(open ? IPAddressDeny);
            assert builtins.elem "192.168.0.0/16" closed.IPAddressDeny;
            assert
              closed.IPAddressAllow == [
                "localhost"
                "192.168.1.10"
              ];
            pkgs.runCommand "check-nixos-module" { } "touch $out";
        }
      );

      nixosModules.default = import ./nix/module.nix self;
      nixosModules.lifelog = self.nixosModules.default;

      formatter = forAll (pkgs: pkgs.nixfmt);
    };
}
