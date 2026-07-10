import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { OngoingClient } from "./clients/ongoing.js";
import { KarrioClient } from "./clients/karrio.js";
import { processWebhook } from "./pipeline.js";
import { EventLog } from "./eventLog.js";
import type { WebhookPayload } from "./types.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const DASHBOARD_DIR = join(__dirname, "..", "dashboard");

const config = loadConfig();
const ongoing = new OngoingClient(config.ongoing);
const karrio = new KarrioClient(config.karrio);

// EVENT_LOG_PATH is opt-in: unset means in-memory only, which is the correct
// default under a read-only Nix store / stateless systemd unit. Set it in dev
// (.env) to persist the dashboard log across restarts.
const eventLog = new EventLog(process.env.EVENT_LOG_PATH);
await eventLog.loadFromDisk();

// CLI flags win over env so the systemd unit's ExecStart (--host/--port) is
// authoritative; host left undefined binds all interfaces (dev default).
function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 ? process.argv[idx + 1] : undefined;
}
const port = argValue("--port") !== undefined ? Number(argValue("--port")) : config.port;
const host = argValue("--host") ?? process.env.HOST;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body, null, 2);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(data);
}

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = req.url === "/" ? "/index.html" : (req.url ?? "/index.html");
  const safePath = join(DASHBOARD_DIR, decodeURIComponent(url.split("?")[0] ?? "/index.html"));
  if (!safePath.startsWith(DASHBOARD_DIR)) {
    res.writeHead(403).end("Forbidden");
    return;
  }
  try {
    const data = await readFile(safePath);
    const mime = MIME[extname(safePath)] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": mime });
    res.end(data);
  } catch {
    res.writeHead(404).end("Not found");
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);

    if (req.method === "POST" && url.pathname === "/webhook") {
      const token = req.headers["auth-x-token"];
      if (token !== config.webhookToken) {
        sendJson(res, 401, { error: "Invalid or missing Auth-X-Token" });
        return;
      }

      let payload: WebhookPayload;
      try {
        payload = JSON.parse(await readBody(req));
      } catch {
        sendJson(res, 400, { error: "Invalid JSON body" });
        return;
      }

      const result = await processWebhook(payload, { ongoing, karrio, config });
      await eventLog.record(result);

      // A 200 here is a guarantee the label was created and (when writes are
      // enabled) the order was updated. Anything else means WMS should treat
      // this as a failed integration attempt.
      sendJson(res, result.success ? 200 : 502, result);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/events") {
      const limit = Number(url.searchParams.get("limit") ?? "50");
      sendJson(res, 200, eventLog.list(limit));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/config") {
      sendJson(res, 200, {
        ongoingBaseUrl: config.ongoing.baseUrl,
        ongoingUsername: config.ongoing.username,
        karrioBaseUrl: config.karrio.baseUrl,
        karrioApiKeyMasked: maskSecret(config.karrio.apiKey),
        carrierIds: config.karrio.carrierIds,
        karrioTestMode: config.karrio.testMode,
        wmsWriteEnabled: config.wmsWriteEnabled,
        note: "Config is read-only via this API; edit .env and restart to change it.",
      });
      return;
    }

    if (req.method === "GET" && !url.pathname.startsWith("/api")) {
      await serveStatic(req, res);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    console.error("Unhandled server error", err);
    sendJson(res, 500, { error: "Internal error" });
  }
});

function maskSecret(value: string): string {
  if (value.length <= 4) return "****";
  return `${value.slice(0, 4)}${"*".repeat(Math.max(4, value.length - 4))}`;
}

server.listen(port, host, () => {
  console.log(`wms-karrio-proxy listening on ${host ?? "0.0.0.0"}:${port}`);
  console.log(`  WMS write gate: ${config.wmsWriteEnabled ? "ENABLED (live writes)" : "disabled (dry-run)"}`);
});
