import type { KarrioAddress } from "./types.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optional(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value.trim().toLowerCase() === "true";
}

export interface AppConfig {
  ongoing: {
    baseUrl: string;
    username: string;
    password: string;
  };
  karrio: {
    baseUrl: string;
    apiKey: string;
    carrierIds: string[];
    testMode: boolean;
  };
  shipperAddress: KarrioAddress;
  webhookToken: string;
  wmsWriteEnabled: boolean;
  port: number;
}

// Loaded lazily so tests can construct their own config objects without
// needing real env vars set, and so a missing var fails fast at startup
// rather than deep inside a request handler.
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const shipperAddressRaw = env.SHIPPER_ADDRESS_JSON;
  if (!shipperAddressRaw) {
    throw new Error("Missing required environment variable: SHIPPER_ADDRESS_JSON");
  }

  let shipperAddress: KarrioAddress;
  try {
    shipperAddress = JSON.parse(shipperAddressRaw);
  } catch {
    throw new Error("SHIPPER_ADDRESS_JSON is not valid JSON");
  }

  return {
    ongoing: {
      baseUrl: env.ONGOING_WMS_BASE_URL ?? required("ONGOING_WMS_BASE_URL"),
      username: env.ONGOING_WMS_USERNAME ?? required("ONGOING_WMS_USERNAME"),
      password: env.ONGOING_WMS_PASSWORD ?? required("ONGOING_WMS_PASSWORD"),
    },
    karrio: {
      baseUrl: env.KARRIO_API_BASE_URL ?? required("KARRIO_API_BASE_URL"),
      apiKey: env.KARRIO_API_KEY ?? required("KARRIO_API_KEY"),
      carrierIds: optional("KARRIO_CARRIER_IDS", "postnord-shared-sandbox")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      testMode: parseBool(env.KARRIO_TEST_MODE, true),
    },
    shipperAddress,
    webhookToken: env.WMS_WEBHOOK_TOKEN ?? required("WMS_WEBHOOK_TOKEN"),
    // Defaults to false on purpose: the safe state is "never write to WMS".
    wmsWriteEnabled: parseBool(env.WMS_WRITE_ENABLED, false),
    port: Number(optional("PORT", "8787")),
  };
}
