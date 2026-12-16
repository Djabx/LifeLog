# NixOS module: services.lifelog
self:
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.lifelog;
  inherit (lib)
    mkOption
    mkEnableOption
    mkIf
    types
    ;
  credDir = "/run/credentials/lifelog.service";

  settingsFile = (pkgs.formats.toml { }).generate "lifelog.toml" (
    lib.recursiveUpdate {
      registration.enabled = cfg.registration.enable;
      webhooks.local_targets = cfg.webhooks.localTargets;
      trusted_proxies = cfg.trustedProxies;
      allow_private_hosts = cfg.allowPrivateHosts;
      attachments = {
        dir = cfg.attachments.dir;
        max_per_user = cfg.attachments.maxPerUser;
      };
      auth.passkey = {
        enabled = cfg.auth.passkey.enable;
        allow_registration = cfg.auth.passkey.allowRegistration;
      };
      auth.oidc = lib.mapAttrs (
        name: p:
        {
          display_name = p.displayName;
          inherit (p) issuer scopes;
          client_id = p.clientId;
          allow_registration = p.allowRegistration;
        }
        // lib.optionalAttrs (p.clientSecretFile != null) {
          client_secret_file = "${credDir}/oidc-${name}";
        }
      ) cfg.auth.oidc;
    } cfg.extraSettings
  );

  databaseUrl =
    if cfg.database.url != null then
      cfg.database.url
    else if cfg.database.createLocally then
      "postgres:///lifelog?host=/run/postgresql&user=lifelog"
    else
      "sqlite:///var/lib/lifelog/lifelog.db?mode=rwc";
in
{
  options.services.lifelog = {
    enable = mkEnableOption "LifeLog, the self-hosted sync server";

    package = mkOption {
      type = types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.server;
      defaultText = lib.literalExpression "lifelog.packages.\${system}.server";
      description = "Server package (with the embedded PWA).";
    };

    listen = mkOption {
      type = types.str;
      default = "127.0.0.1:8080";
      description = "HTTP listen address. Keep a local address behind a reverse proxy (Caddy, nginx).";
    };

    publicUrl = mkOption {
      type = types.str;
      example = "https://lifelog.example.com";
      description = "Public URL, needed for passkeys and OIDC callbacks.";
    };

    timezone = mkOption {
      type = types.str;
      default = config.time.timeZone or "UTC";
      defaultText = lib.literalExpression "config.time.timeZone";
      description = "Time zone for events received by webhook without an explicit UTC offset.";
    };

    database = {
      url = mkOption {
        type = types.nullOr types.str;
        default = null;
        example = "postgres:///lifelog?host=/run/postgresql&user=lifelog";
        description = "Database URL (postgres:// or sqlite://). Default: local PostgreSQL if createLocally, otherwise SQLite in /var/lib/lifelog.";
      };
      createLocally = mkOption {
        type = types.bool;
        default = false;
        description = "Create the \"lifelog\" database and role in services.postgresql (peer authentication).";
      };
    };

    trustedProxies = mkOption {
      type = types.listOf types.str;
      default = [
        "127.0.0.1"
        "::1"
      ];
      description = "Addresses of the reverse proxies whose X-Forwarded-For header is believed. It tells who is calling, so that sign-in and webhook-guessing limits apply per caller instead of to the proxy. The default is a proxy on the same machine.";
    };

    allowPrivateHosts = mkOption {
      type = types.listOf types.str;
      default = [ ];
      example = [
        "git.example.org"
        "192.168.1.0/24"
      ];
      description = "Private hosts the connectors (forges, calendars, CalDAV, Lichess) may reach. By default the server only connects to public addresses, which refuses a forge or calendar server whose name resolves to a LAN address (split-horizon DNS, self-hosting). Entries are host names (\"git.example.org\", \"*.home.lan\" for sub-domains), addresses or networks (\"192.168.1.0/24\"). Redirects are still checked, so an allowed host cannot send the server somewhere else on the network. When webhooks.localTargets is false, also add the addresses to ipAddressAllow.";
    };

    ipAddressAllow = mkOption {
      type = types.listOf types.str;
      default = [ ];
      example = [ "192.168.1.10" ];
      description = "Only used when webhooks.localTargets is false: the service is then denied every private-network address (RFC 1918, link-local, CGNAT, unique-local) at the kernel level, as a second wall behind the server's own checks. List here the private addresses it must still talk to: a reverse proxy or database on another machine, or the proxy when listen is not a loopback address. Loopback is always allowed.";
    };

    webhooks.localTargets = mkOption {
      type = types.bool;
      default = true;
      description = "Outgoing webhooks may call addresses of the local network (Home Assistant next door). Set to false on a server shared with people you do not trust.";
    };

    attachments = {
      dir = mkOption {
        type = types.str;
        default = "/var/lib/lifelog/attachments";
        description = "Where the files attached to entries (photos, GPX traces) are kept. Keep it inside the state directory /var/lib/lifelog, the only place the service may write.";
      };
      maxPerUser = mkOption {
        type = types.either types.int types.str;
        default = "1GB";
        example = "500MB";
        description = "Room one user may fill with attached files: a size such as \"1GB\" or \"500MB\", or a number of bytes. 0 means no limit. A single file is limited to 25 MB.";
      };
    };

    registration.enable = mkOption {
      type = types.bool;
      default = true;
      description = "Allow creating new accounts. Existing accounts can always sign in.";
    };

    auth.passkey = {
      enable = mkOption {
        type = types.bool;
        default = true;
        description = "Sign-in with a passkey.";
      };
      allowRegistration = mkOption {
        type = types.bool;
        default = true;
        description = "A passkey alone can create an account. Otherwise, it is added from an already signed-in account.";
      };
    };

    auth.oidc = mkOption {
      default = { };
      description = "OpenID Connect providers (Google, Pocket ID, Authelia…), as many as you like.";
      example = lib.literalExpression ''
        {
          pocket-id = {
            displayName = "Pocket ID";
            issuer = "https://id.example.com";
            clientId = "lifelog";
            clientSecretFile = config.sops.secrets."lifelog/pocket-id".path;
          };
          google = {
            displayName = "Google";
            issuer = "https://accounts.google.com";
            clientId = "1234.apps.googleusercontent.com";
            clientSecretFile = config.sops.secrets."lifelog/google".path;
            allowRegistration = false;
          };
        }
      '';
      type = types.attrsOf (
        types.submodule (
          { name, ... }:
          {
            options = {
              displayName = mkOption {
                type = types.str;
                default = name;
                description = "Name shown on the sign-in button.";
              };
              issuer = mkOption {
                type = types.str;
                description = "OIDC issuer URL.";
              };
              clientId = mkOption {
                type = types.str;
                description = "Client ID.";
              };
              clientSecretFile = mkOption {
                type = types.nullOr types.path;
                default = null;
                description = "File holding the client secret (sops-nix, agenix…). Loaded via LoadCredential.";
              };
              allowRegistration = mkOption {
                type = types.bool;
                default = true;
                description = "This provider can create new accounts (if registration.enable).";
              };
              scopes = mkOption {
                type = types.listOf types.str;
                default = [
                  "openid"
                  "email"
                  "profile"
                ];
                description = "Requested scopes.";
              };
            };
          }
        )
      );
    };

    extraSettings = mkOption {
      type = types.attrs;
      default = { };
      description = "Extra TOML settings, merged into the configuration file.";
    };

    environmentFile = mkOption {
      type = types.nullOr types.path;
      default = null;
      description = "File with extra LIFELOG_* variables (secrets, if any).";
    };
  };

  config = mkIf cfg.enable {
    services.postgresql = mkIf cfg.database.createLocally {
      enable = true;
      ensureDatabases = [ "lifelog" ];
      ensureUsers = [
        {
          name = "lifelog";
          ensureDBOwnership = true;
        }
      ];
    };

    systemd.services.lifelog = {
      description = "LifeLog";
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" ] ++ lib.optional cfg.database.createLocally "postgresql.service";
      wants = [ "network-online.target" ];
      requires = lib.optional cfg.database.createLocally "postgresql.service";
      environment = {
        LIFELOG_CONFIG = "${settingsFile}";
        LIFELOG_LISTEN = cfg.listen;
        LIFELOG_PUBLIC_URL = cfg.publicUrl;
        LIFELOG_DATABASE_URL = databaseUrl;
        LIFELOG_TIMEZONE = cfg.timezone;
        # Encrypts linked calendar links and passwords; created on first start.
        LIFELOG_SECRET_KEY_FILE = "/var/lib/lifelog/secret-key";
        TMPDIR = "/var/lib/lifelog/tmp";
      };
      preStart = "mkdir -p /var/lib/lifelog/tmp";
      serviceConfig = {
        ExecStart = lib.getExe cfg.package;
        User = "lifelog";
        DynamicUser = true;
        StateDirectory = "lifelog";
        EnvironmentFile = lib.optional (cfg.environmentFile != null) cfg.environmentFile;
        LoadCredential = lib.mapAttrsToList (name: p: "oidc-${name}:${p.clientSecretFile}") (
          lib.filterAttrs (_: p: p.clientSecretFile != null) cfg.auth.oidc
        );
        Restart = "on-failure";
        # Hardening
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        ProtectClock = true;
        ProtectHostname = true;
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_UNIX"
        ];
        RestrictNamespaces = true;
        LockPersonality = true;
        MemoryDenyWriteExecute = true;
        NoNewPrivileges = true;
        SystemCallArchitectures = "native";
        SystemCallFilter = [
          "@system-service"
          "~@privileged"
        ];
        CapabilityBoundingSet = "";
        UMask = "0077";
        ProtectProc = "invisible";
        ProcSubset = "pid";
        ProtectKernelLogs = true;
        RestrictSUIDSGID = true;
        RemoveIPC = true;
        # A private user namespace hides every other user from the service. The local PostgreSQL
        # (peer authentication over its socket) is left out of it: it is checked against the real uid.
        PrivateUsers = !cfg.database.createLocally;
      }
      // lib.optionalAttrs (!cfg.webhooks.localTargets) {
        # The server refuses private addresses for webhooks and connectors; this makes the kernel
        # refuse them too, so a missed check cannot reach the local network.
        IPAddressDeny = [
          "10.0.0.0/8"
          "172.16.0.0/12"
          "192.168.0.0/16"
          "169.254.0.0/16"
          "100.64.0.0/10"
          "fc00::/7"
          "fe80::/10"
        ];
        IPAddressAllow = [ "localhost" ] ++ cfg.ipAddressAllow;
      };
    };
  };
}
