import type {
  ArticleDimensions,
  KarrioAddress,
  KarrioShipmentRequest,
  KarrioShipmentResponse,
  NonTransporterParcel,
  OngoingConsignee,
  OngoingOrder,
  OrderLine,
  ParcelEstimate,
  WmsOrderUpdatePayload,
  WmsOrderFileUploadPayload,
  WmsParcelPayload,
  WmsWaybillRowPayload,
} from "./types.js";

/**
 * Translates an Ongoing order's consignee into a Karrio recipient address.
 * Ongoing has no residential flag on the consignee; we default to residential
 * since these are direct-to-consumer parcels.
 */
export function mapConsigneeToKarrioAddress(consignee: OngoingConsignee): KarrioAddress {
  return {
    postal_code: consignee.postCode,
    city: consignee.city,
    person_name: consignee.name,
    country_code: consignee.countryCode,
    state_code: consignee.countryStateCode || undefined,
    residential: true,
    address_line1: consignee.address1,
    object_type: "address",
  };
}

/**
 * Sum weight across order lines × per-article weight. Dimensions take the
 * largest single-article footprint as a conservative envelope, since Ongoing
 * doesn't give us a bin-packing result — this is a deliberate simplification
 * to revisit once we see real multi-line orders in Stage 1 testing.
 */
export function estimateParcel(
  orderLines: OrderLine[],
  articlesByNumber: Map<string, ArticleDimensions>,
  nonTransporterParcels: NonTransporterParcel[],
): ParcelEstimate {
  let weightKg = 0;
  let maxLength = 0;
  let maxWidth = 0;
  let maxHeight = 0;
  let numberOfPackages = 0;

  for (const line of orderLines) {
    const articleNumber = line.article.articleNumber;
    const article = articlesByNumber.get(articleNumber);
    if (!article) {
      throw new Error(`No article dimensions found for articleNumber "${articleNumber}"`);
    }
    const qty = line.orderedNumberOfItems ?? 1;
    weightKg += article.weight * qty;
    maxLength = Math.max(maxLength, article.length ?? 0);
    maxWidth = Math.max(maxWidth, article.width ?? 0);
    maxHeight = Math.max(maxHeight, article.height ?? 0);
    numberOfPackages += qty;
  }

  // NOTE: This is asserted upon fetch of order
  const parcelType = nonTransporterParcels[0]!.advanced.parcelType;

  return {
    weightKg: round(weightKg, 3),
    lengthCm: maxLength || undefined,
    widthCm: maxWidth || undefined,
    heightCm: maxHeight || undefined,
    // Single parcel per order for now — matches the example payloads, which
    // all show one wayBillRow / one parcel per order.
    numberOfPackages: 1,
    parcelType,
  };
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * transporter.serviceCode is passed through unchanged as Karrio's `service`
 * field: orders are expected to already carry a valid Karrio service code
 * (e.g. "postnord_mypack_collect"). Kept as its own function so a real mapping
 * table can drop in later without touching call sites.
 */
export function mapTransporterServiceToKarrioService(serviceCode: string): string {
  if (!serviceCode) {
    throw new Error("Order transporter.serviceCode is empty; cannot map to a Karrio service");
  }
  return serviceCode;
}

export interface BuildShipmentRequestOptions {
  order: OngoingOrder;
  parcel: ParcelEstimate;
  shipper: KarrioAddress;
  recipient: KarrioAddress;
  carrierIds: string[];
  testMode: boolean;
}

export function buildKarrioShipmentRequest(opts: BuildShipmentRequestOptions): KarrioShipmentRequest {
  const { order, parcel, shipper, recipient, carrierIds, testMode } = opts;

  return {
    shipper,
    recipient,
    payment: { paid_by: "sender" },
    parcels: [{ weight: parcel.weightKg, weight_unit: "KG" }],
    service: mapTransporterServiceToKarrioService(order.transporter.serviceCode),
    label_type: "PDF",
    reference: `${order.goodsOwner.id}-${order.orderInfo.orderId}`,
    test_mode: testMode,
    carrier_ids: carrierIds,
  };
}

export function buildWmsOrderFileUploadPayloads(
  order: OngoingOrder,
  response: KarrioShipmentResponse,
): WmsOrderFileUploadPayload {
  return {
    goodsOwnerId: order.goodsOwner.id,
    fileName: `${order.orderInfo.orderId}-label.pdf`,
    mimeType: "application/pdf",
    fileDataBase64: response.shipping_documents[0]!.base64,
  }
}

export interface WmsUpdatePayloads {
  labelFileUpload: WmsOrderFileUploadPayload;
  orderUpdate: WmsOrderUpdatePayload;
  waybillRow: WmsWaybillRowPayload;
  parcel: WmsParcelPayload;
}

/**
 * Turns a Karrio shipment response + the parcel estimate we already computed
 * into the three write payloads the pipeline may send back to Ongoing WMS.
 * `preparedTransportDocumentId` -> booking_id is a best guess, still
 * unverified against a live Karrio shipment response; flagged as ASSUMPTION
 * below so it's easy to grep for once the real field is confirmed.
 */
export function buildWmsUpdatePayloads(
  goodsOwnerId: number,
  parcel: ParcelEstimate,
  karrioResponse: KarrioShipmentResponse,
): WmsUpdatePayloads {
  const trackingUrl = karrioResponse.meta?.tracking_url ?? karrioResponse.tracking_url;

  return {
    orderUpdate: {
      goodsOwnerId,
      // TODO: confirm against a real Ongoing response before Stage 4.
      preparedTransportDocumentId: karrioResponse.meta.booking_id,
    },
    labelFileUpload: {
      goodsOwnerId,
      fileName: "label.pdf",
      mimeType: "application/pdf",
      fileDataBase64: karrioResponse.shipping_documents[0]!.base64,
    },
    waybillRow: {
      numberOfPackages: parcel.numberOfPackages,
      weight: parcel.weightKg,
      volume: 0,
      length: parcel.lengthCm,
      width: parcel.widthCm,
      height: parcel.heightCm,
      comment: `Karrio shipment ${karrioResponse.meta.request_id}`,
      parcelType: {
        code: parcel.parcelType.code
      },
    },
    parcel: {
      // ASSUMPTION — Ongoing's own parcel numbering scheme isn't documented;
      // using the carrier tracking number as a stand-in until confirmed.
      parcelNumber: extractTrackingNumber(trackingUrl),
      transportAdministrationType: "karrio",
      advanced: {
        length: parcel.parcelType.length,
        width: parcel.parcelType.width,
        height: parcel.parcelType.height,
        weight: parcel.parcelType.weight,
        comment: `${karrioResponse.meta.carrier} / ${karrioResponse.meta.service_name}`,
        parcelType: {
          code: parcel.parcelType.code,
          name: parcel.parcelType.name,
        }
      },
      tracking: {
        waybill: extractTrackingNumber(trackingUrl),
        trackingUrl,
      },
    },
  };
}


function extractTrackingNumber(trackingUrl: string): string {
  const match = trackingUrl.match(/([A-Za-z0-9]+)\/?$/);
  return match?.[1] ?? trackingUrl;
}
