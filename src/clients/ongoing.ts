import type {
  ArticleDimensions,
  OngoingOrder,
  WmsOrderUpdatePayload,
  WmsOrderFileUploadPayload,
  WmsParcelPayload,
  WmsWaybillRowPayload,
} from "../types.js";

export interface OngoingClientOptions {
  baseUrl: string;
  username: string;
  password: string;
  fetchImpl?: typeof fetch;
}

function authHeader(username: string, password: string): string {
  const encoded = Buffer.from(`${username}:${password}`).toString("base64");
  return `Basic ${encoded}`;
}

export class OngoingClient {
  private readonly baseUrl: string;
  private readonly authorization: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OngoingClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.authorization = authHeader(opts.username, opts.password);
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: this.authorization,
        // Ongoing's IIS backend returns 500 when Brotli is offered, and Node's
        // fetch (undici) defaults Accept-Encoding to "br, gzip, deflate" with br
        // first, so it negotiates Brotli and every request fails. Pin to gzip to
        // keep br off the wire.
        "Accept-Encoding": "gzip, deflate",
        ...(init.headers ?? {}),
      },
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Ongoing WMS ${init.method ?? "GET"} ${path} failed: ${res.status} ${body}`);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    return (await res.json()) as T;
  }

  // ---- Reads (always safe, used in every stage) ----

  async getOrder(orderId: number, goodsOwnerId: number): Promise<OngoingOrder> {
    return this.request<OngoingOrder>(`/api/v1/orders/${orderId}?goodsOwnerId=${goodsOwnerId}`);
  }

  async getArticle(goodsOwnerId: number, articleNumber: string): Promise<ArticleDimensions | undefined> {
    const params = new URLSearchParams({
      goodsOwnerId: String(goodsOwnerId),
      articleNumber,
      maxArticlesToGet: "1",
    });
    const results = await this.request<ArticleDimensions[]>(`/api/v1/articles?${params.toString()}`);
    return results[0];
  }

  // ---- Writes (must only be called when the caller has confirmed write-gating) ----

  async updateOrder(orderId: number, payload: WmsOrderUpdatePayload): Promise<void> {
    await this.request<void>(`/api/v1/orders/${orderId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }

  async labelFileUpload(orderId: number, payload: WmsOrderFileUploadPayload): Promise<void> {
    await this.request<void>(`/api/v1/orders/${orderId}/files`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  async createWaybillRows(orderId: number, payload: WmsWaybillRowPayload): Promise<void> {
    await this.request<void>(`/api/v1/orders/${orderId}/wayBillRows`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  async createParcel(orderId: number, payload: WmsParcelPayload): Promise<void> {
    await this.request<void>(`/api/v1/orders/${orderId}/parcels`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }
}
