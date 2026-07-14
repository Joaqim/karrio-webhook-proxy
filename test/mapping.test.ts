import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  buildKarrioShipmentRequest,
  buildWmsUpdatePayloads,
  estimateParcel,
  mapTransporterServiceToKarrioService,
} from "../src/mapping.js";
import type { ArticleDimensions, KarrioAddress, KarrioShipmentResponse, OngoingOrder } from "../src/types.js";

const fixturesDir = join(fileURLToPath(new URL(".", import.meta.url)), "..", "fixtures");

async function loadFixture<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(join(fixturesDir, name), "utf8")) as T;
}

const shipperAddress: KarrioAddress = {
  postal_code: "425 36",
  city: "Göteborg",
  person_name: "Chief",
  country_code: "SE",
  state_code: "Västra Götaland",
  residential: false,
  address_line1: "Orekulla Industrigatan 55B",
  object_type: "address",
};

test("estimateParcel sums weight across order lines and takes max dimensions", async () => {
  const order = await loadFixture<OngoingOrder>("ongoing-order.sample.json");
  const articlesRaw = await loadFixture<Record<string, ArticleDimensions>>("ongoing-articles.sample.json");
  const articlesByNumber = new Map(Object.entries(articlesRaw));

  const parcel = estimateParcel(order.orderLines, articlesByNumber, order.nonTransporterParcels);

  // SKU-100: 0.5kg x 2 = 1.0kg, SKU-200: 1.2kg x 1 = 1.2kg -> 2.2kg total
  assert.equal(parcel.weightKg, 2.2);
  assert.equal(parcel.lengthCm, 30);
  assert.equal(parcel.widthCm, 20);
  assert.equal(parcel.heightCm, 10);
  assert.equal(parcel.numberOfPackages, 1);
});

test("estimateParcel throws a clear error when an article is missing", () => {
  assert.throws(
    () =>
      estimateParcel(
        [{ article: { articleSystemId: 0, articleNumber: "MISSING" }, orderedNumberOfItems: 1 }],
        new Map(),
        [{}]
      ),
    /No article dimensions found for articleNumber "MISSING"/,
  );
});

test("mapTransporterServiceToKarrioService is a pass-through", () => {
  assert.equal(mapTransporterServiceToKarrioService("postnord_mypack_collect"), "postnord_mypack_collect");
});

test("mapTransporterServiceToKarrioService rejects an empty service code", () => {
  assert.throws(() => mapTransporterServiceToKarrioService(""), /empty/);
});

test("buildKarrioShipmentRequest builds a well-formed request", async () => {
  const order = await loadFixture<OngoingOrder>("ongoing-order.sample.json");

  const request = buildKarrioShipmentRequest({
    order,
    parcel: { weightKg: 2.2, numberOfPackages: 1 },
    shipper: shipperAddress,
    recipient: shipperAddress,
    carrierIds: ["postnord-shared-sandbox"],
    testMode: true,
  });

  assert.equal(request.service, "postnord_mypack_collect");
  assert.equal(request.reference, "0-999");
  assert.equal(request.test_mode, true);
  assert.deepEqual(request.carrier_ids, ["postnord-shared-sandbox"]);
  assert.equal(request.parcels[0]?.weight, 2.2);
  assert.equal(request.parcels[0]?.weight_unit, "KG");
});

test("buildWmsUpdatePayloads derives all three write payloads from a Karrio response", async () => {
  const karrioResponse = await loadFixture<KarrioShipmentResponse>("karrio-shipment-response.sample.json");

  const mockParcel: ParcelEstimate = 
    { 
      weightKg: 2.2,
      lengthCm: 30, 
      widthCm: 20, 
      heightCm: 10, 
      numberOfPackages: 1,
      parcelType: {
        length: 40,
        width: 30,
        height: 20,
        weight: 0.005,
        code: "PAR",
        name: "parcel",
      }
    };
  const payloads = buildWmsUpdatePayloads(0, mockParcel, karrioResponse);

  assert.equal(payloads.orderUpdate.goodsOwnerId, 0);
  assert.equal(payloads.orderUpdate.preparedTransportDocumentId, "ILPN0010HO09PFNBHTUMLSXKGMKUVH");

  assert.equal(payloads.waybillRow.weight, 2.2);
  assert.equal(payloads.waybillRow.numberOfPackages, 1);
  assert.match(payloads.waybillRow.comment ?? "", /req_3de9e9832d06441b8210eedef08a1ce1/);

  assert.equal(payloads.parcel.tracking.waybill, "00173215400193120904");
  assert.equal(payloads.parcel.tracking.trackingUrl, karrioResponse.meta.tracking_url);
  assert.equal(payloads.parcel.advanced.weight, 0.005);
});
