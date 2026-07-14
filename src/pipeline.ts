import {
  buildKarrioShipmentRequest,
  buildWmsUpdatePayloads,
  estimateParcel,
  mapConsigneeToKarrioAddress,
} from "./mapping.js";
import type { AppConfig } from "./config.js";
import type {
  ArticleDimensions,
  KarrioShipmentRequest,
  KarrioShipmentResponse,
  OngoingOrder,
  PipelineResult,
  PipelineStepResult,
  WebhookPayload,
  WmsOrderUpdatePayload,
  WmsOrderFileUploadPayload,
  WmsParcelPayload,
  WmsWaybillRowPayload,
} from "./types.js";

// Structural interfaces (rather than the concrete client classes) so that
// Stage 0 tests can pass plain mock objects without needing to construct a
// real OngoingClient/KarrioClient (which would require fetchImpl wiring).
// The real clients satisfy these interfaces automatically.
export interface OngoingClientLike {
  getOrder(orderId: number, goodsOwnerId: number): Promise<OngoingOrder>;
  getArticle(goodsOwnerId: number, articleNumber: string): Promise<ArticleDimensions | undefined>;
  updateOrder(orderId: number, payload: WmsOrderUpdatePayload): Promise<void>;
  labelFileUpload(orderId: number, payload: WmsOrderFileUploadPayload): Promise<void>;
  createWaybillRows(orderId: number, payload: WmsWaybillRowPayload): Promise<void>;
  createParcel(orderId: number, payload: WmsParcelPayload): Promise<void>;
}

export interface KarrioClientLike {
  createShipment(payload: KarrioShipmentRequest): Promise<KarrioShipmentResponse>;
}

export interface PipelineDeps {
  ongoing: OngoingClientLike;
  karrio: KarrioClientLike;
  config: AppConfig;
}

/**
 * Runs the full webhook -> WMS reads -> Karrio shipment -> WMS writes flow.
 *
 * The `wmsWriteEnabled` flag from config gates *only* the three WMS write
 * calls. Every read and the Karrio shipment creation always happen for real —
 * this is what lets Stage 3 integration tests exercise the real pipeline
 * against real sandboxes while guaranteeing Ongoing WMS is never mutated.
 *
 * Any point of failure must be captured before the webhook response is
 * returned, and the proxy does not own failure state beyond this log entry —
 * so every step is wrapped and recorded, and the function never throws; it
 * always resolves with a PipelineResult.
 */
export async function processWebhook(payload: WebhookPayload, deps: PipelineDeps): Promise<PipelineResult> {
  const { ongoing, karrio, config } = deps;
  const startedAt = new Date().toISOString();
  const steps: PipelineStepResult[] = [];

  const finish = (success: boolean): PipelineResult => ({
    success,
    webhookOrdersId: payload.webhookOrdersId,
    orderId: payload.orderId,
    goodsOwnerId: payload.goodsOwnerId,
    startedAt,
    finishedAt: new Date().toISOString(),
    steps,
    wmsWriteEnabled: config.wmsWriteEnabled,
  });

  // --- 1. Fetch order ---
  let order: OngoingOrder;
  try {
    order = await ongoing.getOrder(payload.orderId, payload.goodsOwnerId);

    // TODO: Move gate logic somewhere else
    if (order.nonTransporterParcels.length !== 1) {
      throw new Error(`Unexpected amount of 'nonTransporterParcels', expected 1, got: ${order.nonTransporterParcels.length}`)
    }

    steps.push({ name: "wms.getOrder", status: "ok", detail: { orderId: order.orderInfo.orderId } });
  } catch (err) {
    steps.push({ name: "wms.getOrder", status: "failed", error: describeError(err) });
    return finish(false);
  }

  // --- 2. Fetch per-article weight/dimensions ---
  const articlesByNumber = new Map<string, ArticleDimensions>();
  try {
    const uniqueArticleNumbers = [...new Set(order.orderLines.map((l) => l.article.articleNumber))];
    for (const articleNumber of uniqueArticleNumbers) {
      const article = await ongoing.getArticle(order.goodsOwner.id, articleNumber);
      if (!article) {
        throw new Error(`Article "${articleNumber}" not found for goodsOwnerId ${order.goodsOwner.id}`);
      }
      articlesByNumber.set(articleNumber, article);
    }
    steps.push({
      name: "wms.getArticles",
      status: "ok",
      detail: { count: articlesByNumber.size },
    });
  } catch (err) {
    steps.push({ name: "wms.getArticles", status: "failed", error: describeError(err) });
    return finish(false);
  }

  // --- 3. Aggregate parcel weight/dimensions and transporter parcel code used by Ongoing WMS ---
  const parcel = estimateParcel(order.orderLines, articlesByNumber, order.nonTransporterParcels);
  steps.push({ name: "mapping.estimateParcel", status: "ok", detail: parcel });

  // --- 4. Create shipment + label in Karrio ---
  let karrioResponse;
  try {
    const shipmentRequest = buildKarrioShipmentRequest({
      order,
      parcel,
      shipper: config.shipperAddress,
      recipient: mapConsigneeToKarrioAddress(order.consignee),
      carrierIds: config.karrio.carrierIds,
      testMode: config.karrio.testMode,
    });
    karrioResponse = await karrio.createShipment(shipmentRequest);
    steps.push({
      name: "karrio.createShipment",
      status: "ok",
      detail: { trackingUrl: karrioResponse.meta.tracking_url, carrier: karrioResponse.meta.carrier },
    });
  } catch (err) {
    steps.push({ name: "karrio.createShipment", status: "failed", error: describeError(err) });
    return finish(false);
  }

  // --- 5. Build WMS write payloads (always computed, even in dry-run) ---
  const wmsPayloads = buildWmsUpdatePayloads(order.goodsOwner.id, parcel, karrioResponse);

  // --- 6. Write back to WMS, gated by config.wmsWriteEnabled ---
  if (!config.wmsWriteEnabled) {
    steps.push({ name: "wms.labelFileUpload", status: "skipped", detail: wmsPayloads.labelFileUpload });
    steps.push({ name: "wms.updateOrder", status: "skipped", detail: wmsPayloads.orderUpdate });
    steps.push({ name: "wms.createWaybillRows", status: "skipped", detail: wmsPayloads.waybillRow });
    steps.push({ name: "wms.createParcel", status: "skipped", detail: wmsPayloads.parcel });
    return finish(true);
  }

  try {
    await ongoing.labelFileUpload(order.orderInfo.orderId, wmsPayloads.labelFileUpload);
    steps.push({
      name: "wms.labelFileUpload",
      status: "ok",
      detail: { 
        ...wmsPayloads.labelFileUpload, 
        fileDataBase64: "<truncated>" 
      },
    });
  } catch (err) {
    steps.push({
      name: "wms.labelFileUpload",
      status: "failed",
      detail: describeError(err),
    });
    return finish(false);
  }

  try {
    // TODO: Skip
    //await ongoing.updateOrder(order.orderInfo.orderId, wmsPayloads.orderUpdate);
    steps.push({ name: "wms.updateOrder", status: "skipped", detail: "<disabled>" });
  } catch (err) {
    steps.push({ name: "wms.updateOrder", status: "failed", error: describeError(err) });
    return finish(false);
  }

/* Consider:
https://developer.ongoingwarehouse.com/REST/v1/index.html#/Orders/Orders_PutParcel
https://developer.ongoingwarehouse.com/REST/v1/index.html#/Orders/Orders_PutOrderTracking

For updating tracking and/or weight and dimensions on existing Parcel and WayBillRows instead of creating new ones

*/
  try {
    // TODO: Skip
    //await ongoing.createWaybillRows(order.orderInfo.orderId, wmsPayloads.waybillRow);
    steps.push({ name: "wms.createWaybillRows", status: "skipped", detail: wmsPayloads.waybillRow });
  } catch (err) {
    steps.push({ name: "wms.createWaybillRows", status: "failed", error: describeError(err) });
    return finish(false);
  }

  try {
    // TODO: Skip
    //await ongoing.createParcel(order.orderInfo.orderId, wmsPayloads.parcel);
    steps.push({ name: "wms.createParcel", status: "skipped", detail: wmsPayloads.parcel });
  } catch (err) {
    steps.push({ name: "wms.createParcel", status: "failed", error: describeError(err) });
    return finish(false);
  }

  return finish(true);
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
