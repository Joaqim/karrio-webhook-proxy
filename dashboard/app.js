const POLL_INTERVAL_MS = 5000;

async function fetchJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

function renderConfig(config) {
  const badge = document.getElementById("write-gate-badge");
  if (config.wmsWriteEnabled) {
    badge.textContent = "WMS WRITES: LIVE";
    badge.className = "badge badge--live";
  } else {
    badge.textContent = "WMS WRITES: DRY-RUN";
    badge.className = "badge badge--dryrun";
  }

  const list = document.getElementById("config-list");
  list.innerHTML = "";
  const rows = [
    ["Ongoing WMS base URL", config.ongoingBaseUrl],
    ["Ongoing WMS user", config.ongoingUsername],
    ["Karrio base URL", config.karrioBaseUrl],
    ["Karrio API key", config.karrioApiKeyMasked],
    ["Carrier IDs", config.carrierIds.join(", ")],
    ["Karrio test mode", String(config.karrioTestMode)],
    ["WMS write gate", config.wmsWriteEnabled ? "enabled" : "disabled"],
  ];
  for (const [label, value] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    list.append(dt, dd);
  }
}

function formatDuration(startedAt, finishedAt) {
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  return `${ms}ms`;
}

function statusLabel(status) {
  return { ok: "OK", skipped: "SKIPPED", failed: "FAILED", not_attempted: "—" }[status] ?? status;
}

function renderSteps(steps) {
  const ul = document.createElement("ul");
  ul.className = "step-list";
  for (const step of steps) {
    const li = document.createElement("li");
    const statusSpan = document.createElement("span");
    statusSpan.className = `step-status step-status--${step.status}`;
    statusSpan.textContent = statusLabel(step.status);
    li.appendChild(statusSpan);
    li.appendChild(document.createTextNode(step.name));
    if (step.error) {
      const detail = document.createElement("div");
      detail.className = "step-detail";
      detail.textContent = `error: ${step.error}`;
      li.appendChild(detail);
    } else if (step.detail !== undefined) {
      const detail = document.createElement("div");
      detail.className = "step-detail";
      detail.textContent = JSON.stringify(step.detail, null, 2);
      li.appendChild(detail);
    }
    ul.appendChild(li);
  }
  return ul;
}

function renderEvents(events) {
  const tbody = document.getElementById("events-body");
  const emptyMsg = document.getElementById("events-empty");
  tbody.innerHTML = "";

  emptyMsg.hidden = events.length > 0;

  for (const event of events) {
    const row = document.createElement("tr");
    row.className = "event-row";

    const statusCell = document.createElement("td");
    const dot = document.createElement("span");
    dot.className = `status-dot status-dot--${event.success ? "ok" : "fail"}`;
    statusCell.appendChild(dot);
    statusCell.appendChild(document.createTextNode(event.success ? "success" : "failed"));

    const orderCell = document.createElement("td");
    orderCell.textContent = `#${event.orderId} (owner ${event.goodsOwnerId})`;

    const webhookCell = document.createElement("td");
    webhookCell.textContent = event.webhookOrdersId;

    const startedCell = document.createElement("td");
    startedCell.textContent = new Date(event.startedAt).toLocaleString();

    const durationCell = document.createElement("td");
    durationCell.textContent = formatDuration(event.startedAt, event.finishedAt);

    const toggleCell = document.createElement("td");
    toggleCell.textContent = "▸";

    row.append(statusCell, orderCell, webhookCell, startedCell, durationCell, toggleCell);

    const detailRow = document.createElement("tr");
    const detailCell = document.createElement("td");
    detailCell.colSpan = 6;
    detailCell.hidden = true;
    detailCell.appendChild(renderSteps(event.steps));
    detailRow.appendChild(detailCell);

    row.addEventListener("click", () => {
      detailCell.hidden = !detailCell.hidden;
      toggleCell.textContent = detailCell.hidden ? "▸" : "▾";
    });

    tbody.append(row, detailRow);
  }
}

async function refresh() {
  try {
    const [config, events] = await Promise.all([fetchJson("/api/config"), fetchJson("/api/events")]);
    renderConfig(config);
    renderEvents(events);
  } catch (err) {
    console.error("Dashboard refresh failed", err);
  }
}

document.getElementById("refresh-btn").addEventListener("click", refresh);
refresh();
setInterval(refresh, POLL_INTERVAL_MS);
