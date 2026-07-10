// --- Ongoing WMS ---

export interface WebhookPayload {
  webhookOrdersId: number;
  webhookEventId: number;
  system: string;
  timestamp: string;
  orderId: number;
  orderNumber: string;
  goodsOwnerId: number;
  goodsOwnerOrderId: string;
  consigneeOrderNumber?: string;
  path?: string;
  webhookTemplate: string;
  goodsOwnerName?: string;
  [key: string]: unknown;
}

export interface Transporter {
  transporterName: string;
  name: string;
  code: string;
  serviceCode: string;
}

export interface OrderLine {
  articleNumber: string;
  numberOfItems: number;
  [key: string]: unknown;
}

export interface OngoingOrder {
  orderId: number;
  goodsOwnerId: number;
  orderNumber?: string;
  transporter: Transporter;
  orderLines: OrderLine[];
  [key: string]: unknown;
}

export interface ArticleDimensions {
  articleNumber: string;
  weight: number;
  length: number;
  width: number;
  height: number;
  volume: number;
}

export interface ParcelEstimate {
  weightKg: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  numberOfPackages: number;
}

export interface WmsOrderUpdatePayload {
  goodsOwnerId: number;
  preparedTransportDocumentId: string;
}

export interface WmsWaybillRowPayload {
  numberOfPackages: number;
  weight: number;
  volume: number;
  length?: number;
  width?: number;
  height?: number;
  comment?: string;
}

export interface WmsParcelPayload {
  parcelNumber: string;
  advanced: {
    length?: number;
    width?: number;
    height?: number;
    weight?: number;
    comment?: string;
  };
  tracking: {
    waybill: string;
    trackingUrl: string;
  };
}

// --- Karrio ---

export interface KarrioAddress {
  postal_code: string;
  city: string;
  person_name: string;
  country_code: string;
  state_code?: string;
  residential: boolean;
  address_line1: string;
  validate_location?: boolean;
  object_type: "address";
}

export interface KarrioShipmentRequest {
  shipper: KarrioAddress;
  recipient: KarrioAddress;
  payment: { paid_by: "sender" | "recipient" | "third_party" };
  parcels: Array<{ weight: number; weight_unit: "KG" | "LB" }>;
  service: string;
  label_type: "PDF" | "ZPL" | "PNG";
  reference: string;
  test_mode: boolean;
  carrier_ids: string[];
}

export interface KarrioShipmentResponse {
  tracking_url: string;
  label_url: string;
  shipping_documents: Array<{
    category: string;
    format: string;
    url: string;
    base64: string;
  }>;
  meta: {
    request_id: string;
    booking_id: string;
    tracking_url: string;
    carrier_tracking_link: string;
    ext: string;
    carrier: string;
    service_name: string;
    rate_provider: string;
  };
  [key: string]: unknown;
}

// --- Pipeline / event log ---

export type StepStatus = "ok" | "skipped" | "failed" | "not_attempted";

export interface PipelineStepResult {
  name: string;
  status: StepStatus;
  detail?: unknown;
  error?: string;
}

export interface PipelineResult {
  success: boolean;
  webhookOrdersId: number;
  orderId: number;
  goodsOwnerId: number;
  startedAt: string;
  finishedAt: string;
  steps: PipelineStepResult[];
  wmsWriteEnabled: boolean;
}
