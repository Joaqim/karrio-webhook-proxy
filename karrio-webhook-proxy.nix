{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.karrio-webhook-proxy;
in
{
  options.services.karrio-webhook-proxy = {
    enable = lib.mkEnableOption "karrio webhook proxy (Ongoing WMS -> Karrio)";

    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.callPackage ./package.nix { };
      defaultText = lib.literalExpression "<karrio-webhook-proxy built from the in-repo source>";
      description = "The karrio-webhook-proxy derivation (provides bin/karrio-webhook-proxy).";
    };

    host = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1";
      description = "Bind address for the HTTP server.";
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = 8787;
      description = "TCP port for the HTTP server.";
    };

    environment = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = { };
      description = ''
        Non-secret environment variables passed via systemd Environment=.
        The operator sets the non-secret configuration here: ONGOING_WMS_BASE_URL,
        KARRIO_API_BASE_URL, SHIPPER_ADDRESS_JSON (required), and optionally
        KARRIO_CARRIER_IDS, KARRIO_TEST_MODE, WMS_WRITE_ENABLED, EVENT_LOG_PATH.
        Secrets go in environmentFiles instead.
      '';
    };

    environmentFiles = lib.mkOption {
      type = lib.types.listOf lib.types.path;
      default = [ ];
      description = ''
        EnvironmentFile paths for the proxy unit. Must supply the secrets:
        ONGOING_WMS_USERNAME + ONGOING_WMS_PASSWORD for the Ongoing read,
        KARRIO_API_KEY for Karrio, and WMS_WEBHOOK_TOKEN for the inbound webhook.
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.environmentFiles != [ ];
        message = "services.karrio-webhook-proxy: environmentFiles is required to supply the secrets (ONGOING_WMS_USERNAME + ONGOING_WMS_PASSWORD, KARRIO_API_KEY, WMS_WEBHOOK_TOKEN); no insecure default.";
      }
    ];

    systemd.services.karrio-webhook-proxy = {
      description = "karrio webhook proxy (Ongoing WMS -> Karrio, PostNord)";
      after = [ "network.target" ];
      wantedBy = [ "multi-user.target" ];
      environment = cfg.environment;
      serviceConfig = {
        ExecStart = "${cfg.package}/bin/karrio-webhook-proxy --host ${cfg.host} --port ${toString cfg.port}";
        Type = "simple";
        Restart = "always";
        EnvironmentFile = cfg.environmentFiles;

        # Stateless service: a DynamicUser with no StateDirectory (nothing is
        # persisted). All work is in-memory request handling plus outbound HTTPS.
        DynamicUser = true;

        # Systemd sandboxing for a stateless outbound-HTTP service. Extends the
        # karrio.nix hardening block: the proxy writes nothing to disk, so the
        # filesystem is fully locked down (ProtectSystem=strict, no
        # StateDirectory). Egress stays open — the service must reach Ongoing
        # and Karrio over HTTPS — so there is deliberately no PrivateNetwork or
        # IP filtering; AF_INET/AF_INET6 remain in RestrictAddressFamilies.
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectHome = true;
        ProtectSystem = "strict";
        ProtectControlGroups = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectClock = true;
        ProtectHostname = true;
        ProtectProc = "invisible";
        ProcSubset = "pid";
        RestrictSUIDSGID = true;
        RestrictRealtime = true;
        RestrictNamespaces = true;
        LockPersonality = true;
        PrivateDevices = true;
        # V8's JIT allocates writable+executable memory, which
        # MemoryDenyWriteExecute forbids; with it on, Node aborts at startup as
        # soon as it runs JS ("Check failed: 12 == errno" / ENOMEM). Leave it
        # off for this Node service; run node with --jitless if W^X is required.
        MemoryDenyWriteExecute = false;
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_UNIX"
        ];
        SystemCallFilter = [ "@system-service" ];
        SystemCallArchitectures = "native";
        CapabilityBoundingSet = "";
        AmbientCapabilities = "";
        UMask = "0077";
      };
    };
  };
}
