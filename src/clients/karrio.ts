import type { KarrioShipmentRequest, KarrioShipmentResponse } from "../types.js";

export interface KarrioClientOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

export class KarrioClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: KarrioClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.apiKey = opts.apiKey;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async createShipment(payload: KarrioShipmentRequest): Promise<KarrioShipmentResponse> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/shipments`, {
      method: "POST",
      headers: {
        Authorization: `Token ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Karrio createShipment failed: ${res.status} ${body}`);
    }

    return (await res.json()) as KarrioShipmentResponse;
  }
}
