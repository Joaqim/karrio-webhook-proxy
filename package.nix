{
  lib,
  buildNpmPackage,
  nodejs_22,
  makeWrapper,
}:
# The app has no runtime dependencies (package.json "dependencies" is empty);
# the build is just `tsc` -> dist/, and dashboard/ is static. The store output
# is therefore dist/ + dashboard/ + a `node dist/server.js` wrapper, with no
# node_modules. server.ts resolves the dashboard via join(__dirname, "..",
# "dashboard"), so dist/ and dashboard/ must sit as siblings under $out/lib.
buildNpmPackage {
  pname = "karrio-webhook-proxy";
  version = "0.1.0";

  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./package.json
      ./package-lock.json
      ./tsconfig.json
      ./src
      ./dashboard
    ];
  };

  npmDepsHash = "sha256-ARxHEuOeId16sL5rfKO8XiOPe8Lfpa8N3GQHgmNXiV8=";

  nodejs = nodejs_22;

  nativeBuildInputs = [ makeWrapper ];

  # buildNpmPackage's default buildPhase runs `npm run build` (tsc -> dist/).
  # Override installPhase: we ship only the built JS and the static dashboard.
  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib/karrio-webhook-proxy"
    cp -r dist dashboard "$out/lib/karrio-webhook-proxy/"

    makeWrapper ${lib.getExe nodejs_22} "$out/bin/karrio-webhook-proxy" \
      --add-flags "$out/lib/karrio-webhook-proxy/dist/server.js"

    runHook postInstall
  '';

  meta = {
    description = "Proxy between Ongoing WMS and Karrio for shipment/label creation";
    homepage = "https://github.com/joaqim/karrio-webhook-proxy";
    mainProgram = "karrio-webhook-proxy";
    platforms = lib.platforms.unix;
  };
}
