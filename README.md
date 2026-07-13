# wms-karrio-proxy

Proxy between Ongoing WMS and Karrio: receives an order-ready webhook, pulls
order + article data from Ongoing, creates a shipment/label in Karrio, and
writes the label/tracking/parcel info back to Ongoing.

Plain Node + TypeScript. No web framework (native `http`), no test framework
(native `node:test`), no frontend framework (the dashboard is vanilla
HTML/CSS/JS served as static files).

## Setup

```sh
npm install
cp .env.example .env   # fill in real values
npm run dev             # tsx watch, http://localhost:8787
```

The dashboard is served at `/`. It shows the current write-gate state, a
read-only config snapshot, and the webhook event log (polls `/api/events`
every 5s).

## The safety mechanism: `WMS_WRITE_ENABLED`

One flag gates the three WMS *write* calls (`updateOrder`,
`createWaybillRows`, `createParcel`). Everything else — WMS reads and Karrio
shipment creation — always runs for real, on the same code path, regardless
of this flag. When the flag is `false`:

- The pipeline still fetches the real order and articles from Ongoing.
- It still calls Karrio and creates a real shipment/label in whatever mode
  `KARRIO_TEST_MODE` is set to.
- It computes the exact payloads it *would* send to Ongoing, and logs them
  with `status: "skipped"` instead of sending them.

This means dry-run and live mode exercise identical logic up to the last
step, so tests written against dry-run mode are testing the real thing, not
a stub.

## Staged testing plan

### Stage 0 — Unit tests, fully mocked, no network

```sh
npm test
```

Covers `src/mapping.ts` (weight/dimension aggregation, service-code mapping,
Karrio request building, WMS payload derivation) and `src/pipeline.ts`
(orchestration, short-circuiting on failure, write-gating) against fixtures
in `fixtures/` that mirror the live Ongoing/Karrio response shapes. This is
where most logic bugs should be caught — it's fast and needs no credentials.

Key things asserted here that matter operationally:

- dry-run never calls any WMS write method, but still computes and logs the
  payloads it would have sent
- a failed `getOrder` short-circuits before Karrio is ever called (no orphan
  shipments from broken WMS reads)
- a failed Karrio call means no WMS writes are attempted, even with the gate
  on (never partially update an order)

### Stage 1 — Real WMS reads, no writes, no Karrio

The read-path shapes are now confirmed against live orders. Ongoing's REST
`GET /api/v1/orders/{orderId}` returns a nested payload — `goodsOwner.id`,
`orderInfo.orderId`, `orderLines[].article.articleNumber`,
`orderLines[].orderedNumberOfItems`, and the delivery address under
`consignee` — and `src/types.ts` mirrors that structure. Article
weight/dimensions come from `GET /api/v1/articles` (an array; `length`,
`width`, `height`, `volume` may be `null`).

To re-check against a live order, point `OngoingClient` at the sandbox and
call `getOrder`/`getArticle` against a known `orderId`, then diff the computed
`estimateParcel()` output against hand-calculated expectations.

Note: Ongoing requests must not advertise Brotli in `Accept-Encoding`. The
IIS backend returns HTTP 500 when `br` is offered, and Node's `fetch`
defaults to it, so `OngoingClient` pins `Accept-Encoding: gzip, deflate`.

### Stage 2 — Real Karrio sandbox, synthetic order data

Not yet automated. Skip WMS; feed `buildKarrioShipmentRequest` hand-built
parcel data against `postnord-shared-sandbox` with `test_mode: true` and call
`KarrioClient.createShipment` directly. Confirms auth, carrier id, and
service code validity in isolation from WMS.

### Stage 3 — Full pipeline against both sandboxes, writes disabled

Set `WMS_WRITE_ENABLED=false` and POST a mock webhook carrying a **live**
`orderId` to `/webhook`:

```sh
curl -X POST http://localhost:8787/webhook \
  -H "Content-Type: application/json" \
  -H "X-Auth-Token: $WMS_WEBHOOK_TOKEN" \
  -d @fixtures/webhook.sample.json
```

(swap `orderId`/`goodsOwnerId` in the payload for a real one in your
sandbox). This runs real WMS reads and creates a real shipment/label in
Karrio's sandbox, but only *logs* the WMS write payloads — check the
response body's `steps` array (or the dashboard) for `status: "skipped"`
entries and verify the computed `preparedTransportDocumentId`, waybill
weight, and parcel data look right by eye.

Because Karrio creates a real sandbox shipment on every run, prefer reusing
a small set of disposable order IDs for repeated runs rather than hammering
new ones.

### Stage 4 — Single manual live write (pre-production gate)

Flip `WMS_WRITE_ENABLED=true` for exactly one hand-picked order, run it
once, and manually verify in Ongoing WMS that the order now shows the label,
tracking, parcel, and waybill rows correctly. Do this by hand, watched — not
as part of the automated suite.

### Stage 5 — Production

Same code, `WMS_WRITE_ENABLED=true`, driven by real webhooks from Ongoing.

## Known open questions (flagged in code as `ASSUMPTION`)

These remain unverified because they live on the *write* path, which requires
a successful Karrio shipment response to inspect:

- `preparedTransportDocumentId` is assumed to map to Karrio's
  `meta.booking_id`; unconfirmed against a real Ongoing response.
- `parcelNumber`/`tracking.waybill` are derived from the carrier tracking
  number extracted out of `meta.tracking_url`; Ongoing's own parcel
  numbering scheme isn't documented.

Resolve these against a real Karrio shipment response before Stage 4.

Resolved against live data:

- The Karrio `recipient` address is mapped from the order's `consignee`
  (`mapConsigneeToKarrioAddress`), no longer a shipper placeholder.
- `transporter.serviceCode` is passed through unchanged as Karrio's `service`.
  Orders must therefore already carry a valid Karrio service code
  (`postnord_*`); Ongoing letter products such as `BREVPOSTINT` are not
  shippable through Karrio and Karrio rejects them with `service_unavailable`.
  Karrio also enforces per-service destination coverage, so a valid service
  can still be rejected (`destination_not_supported`) for a lane the carrier
  account does not cover.

## Project layout

```
src/
  config.ts        env loading + validation, WMS_WRITE_ENABLED gate
  types.ts          shared types for WMS/Karrio payloads
  mapping.ts        pure functions: aggregation, request/payload building
  pipeline.ts        orchestration, write-gating, per-step result logging
  clients/
    ongoing.ts       Ongoing WMS HTTP client (reads + writes)
    karrio.ts         Karrio HTTP client
  eventLog.ts         in-memory + append-only file log for the dashboard
  server.ts            native http server: /webhook, /api/*, static dashboard
dashboard/            vanilla HTML/CSS/JS, no build step
fixtures/              sample payloads matching live Ongoing/Karrio shapes
test/                  node:test suites (Stage 0)
```
