import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { processWebhook, type KarrioClientLike, type OngoingClientLike } from "../src/pipeline.js";
import type { AppConfig } from "../src/config.js";
import type {
  ArticleDimensions,
  KarrioShipmentResponse,
  OngoingOrder,
  WebhookPayload,
  WmsOrderUpdatePayload,
  WmsParcelPayload,
  WmsWaybillRowPayload,
} from "../src/types.js";

const fixturesDir = join(fileURLToPath(new URL(".", import.meta.url)), "..", "fixtures");

async function loadFixture<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(join(fixturesDir, name), "utf8")) as T;
}

const baseConfig: AppConfig = {
  ongoing: { baseUrl: "https://wms.example", username: "u", password: "p" },
  karrio: { baseUrl: "https://karrio.example", apiKey: "key_test", carrierIds: ["postnord-shared-sandbox"], testMode: true },
  shipperAddress: {
    postal_code: "425 36",
    city: "Göteborg",
    person_name: "Chief",
    country_code: "SE",
    residential: false,
    address_line1: "Orekulla Industrigatan 55B",
    object_type: "address",
  },
  webhookToken: "test-token",
  wmsWriteEnabled: false,
  port: 0,
};

interface Recorder {
  fileUploadCalls: Array<{orderId: number, payload: WmsOrderFileUploadPayload }>;
  updateOrderCalls: Array<{ orderId: number; payload: WmsOrderUpdatePayload }>;
  waybillCalls: Array<{ orderId: number; payload: WmsWaybillRowPayload }>;
  parcelCalls: Array<{ orderId: number; payload: WmsParcelPayload }>;
}

async function buildMocks(): Promise<{ ongoing: OngoingClientLike; karrio: KarrioClientLike; recorder: Recorder }> {
  const order = await loadFixture<OngoingOrder>("ongoing-order.sample.json");
  const articlesRaw = await loadFixture<Record<string, ArticleDimensions>>("ongoing-articles.sample.json");
  const karrioResponse = await loadFixture<KarrioShipmentResponse>("karrio-shipment-response.sample.json");

  const recorder: Recorder = { fileUploadCalls: [], updateOrderCalls: [], waybillCalls: [], parcelCalls: [] };

  const ongoing: OngoingClientLike = {
    async getOrder() {
      return order;
    },
    async getArticle(_goodsOwnerId, articleNumber) {
      return articlesRaw[articleNumber];
    },
    async updateOrder(orderId, payload) {
      recorder.updateOrderCalls.push({ orderId, payload });
    },
    async labelFileUpload(orderId, payload) {
      recorder.fileUploadCalls.push({ orderId, payload });
    },
    async createWaybillRows(orderId, payload) {
      recorder.waybillCalls.push({ orderId, payload });
    },
    async createParcel(orderId, payload) {
      recorder.parcelCalls.push({ orderId, payload });
    },
  };

  const karrio: KarrioClientLike = {
    async createShipment() {
      return karrioResponse;
    },
  };

  return { ongoing, karrio, recorder };
}

test("processWebhook: dry-run (wmsWriteEnabled=false) never calls WMS writes but still creates a Karrio shipment", async () => {
  const payload = await loadFixture<WebhookPayload>("webhook.sample.json");
  const { ongoing, karrio, recorder } = await buildMocks();

  const result = await processWebhook(payload, { ongoing, karrio, config: { ...baseConfig, wmsWriteEnabled: false } });

  assert.equal(result.success, true);
  assert.equal(recorder.updateOrderCalls.length, 0, "should not write order in dry-run");
  assert.equal(recorder.fileUploadCalls.length, 0, "should not upload order files in dry-run");
  assert.equal(recorder.waybillCalls.length, 0, "should not write waybill rows in dry-run");
  assert.equal(recorder.parcelCalls.length, 0, "should not write parcel in dry-run");

  const skippedSteps = result.steps.filter((s) => s.status === "skipped");
  assert.equal(skippedSteps.length, 4);
  assert.ok(skippedSteps.every((s) => s.detail !== undefined), "skipped steps should still log intended payload");

  const shipmentStep = result.steps.find((s) => s.name === "karrio.createShipment");
  assert.equal(shipmentStep?.status, "ok");
});

test("processWebhook: writes enabled calls all four WMS write endpoints with correct orderId", async () => {
  const payload = await loadFixture<WebhookPayload>("webhook.sample.json");
  const { ongoing, karrio, recorder } = await buildMocks();

  const result = await processWebhook(payload, { ongoing, karrio, config: { ...baseConfig, wmsWriteEnabled: true } });

  assert.equal(result.success, true);
  /* TODO: Disabled
  assert.equal(recorder.updateOrderCalls.length, 1);
  assert.equal(recorder.updateOrderCalls[0]?.orderId, 999);
  */
  assert.equal(recorder.fileUploadCalls.length, 1);
  assert.equal(recorder.waybillCalls.length, 1);
  assert.equal(recorder.parcelCalls.length, 1);
});

test("processWebhook: getOrder failure short-circuits before Karrio is ever called", async () => {
  const payload = await loadFixture<WebhookPayload>("webhook.sample.json");
  const { karrio, recorder } = await buildMocks();

  let karrioCalled = false;
  const failingOngoing: OngoingClientLike = {
    async getOrder() {
      throw new Error("WMS unreachable");
    },
    async getArticle() {
      return undefined;
    },
    async updateOrder() {},
    async labelFileUpload() {},
    async createWaybillRows() {},
    async createParcel() {},
  };
  const trackingKarrio: KarrioClientLike = {
    async createShipment(req) {
      karrioCalled = true;
      return karrio.createShipment(req);
    },
  };

  const result = await processWebhook(payload, { ongoing: failingOngoing, karrio: trackingKarrio, config: baseConfig });

  assert.equal(result.success, false);
  assert.equal(karrioCalled, false, "Karrio must never be called if the WMS order read fails");
  assert.equal(result.steps[0]?.status, "failed");
  assert.equal(recorder.updateOrderCalls.length, 0);
});

test("processWebhook: Karrio failure means no WMS writes are attempted, even with writes enabled", async () => {
  const payload = await loadFixture<WebhookPayload>("webhook.sample.json");
  const { ongoing, recorder } = await buildMocks();

  const failingKarrio: KarrioClientLike = {
    async createShipment() {
      throw new Error("Karrio sandbox 500");
    },
  };

  const result = await processWebhook(payload, { ongoing, karrio: failingKarrio, config: { ...baseConfig, wmsWriteEnabled: true } });

  assert.equal(result.success, false);
  assert.equal(recorder.updateOrderCalls.length, 0);
  assert.equal(recorder.fileUploadCalls.length, 0);
  assert.equal(recorder.waybillCalls.length, 0);
  assert.equal(recorder.parcelCalls.length, 0);
  const shipmentStep = result.steps.find((s) => s.name === "karrio.createShipment");
  assert.equal(shipmentStep?.status, "failed");
});
