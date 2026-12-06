// Stand-ins for the outside systems Fernhill connects to:
//
//   TextLine   the SMS gateway           /textline/messages
//   VetSupply  the stock supplier        /vetsupply/catalog/:sku, /vetsupply/orders
//
// GET /vetsupply/orders lists the orders as JSON pages, for a model to land: the history below
// (the same on every start), then the orders placed since. ?page=1&per_page=50 (at most 200),
// and ?updated_since=<ISO time> for those changed after it. Oldest change first.
//
// Open http://127.0.0.1:4020/ to see every text and order the platform sent.
// POST /control/outage {"on": true} makes TextLine answer 503, to see a run fail.
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 4020);
// Loopback only, unless HOST says otherwise: 0.0.0.0 lets the containers of a Compose install reach them.
const HOST = process.env.HOST ?? "127.0.0.1";
const TOKENS = {
  textline: process.env.TEXTLINE_TOKEN ?? "tl_demo_7f3a9c",
  vetsupply: process.env.VETSUPPLY_TOKEN ?? "vs_demo_51be22",
};
const PRICES = {
  "VAC-DHPP": 820,
  "VAC-LEPTO": 640,
  "VAC-FEL": 710,
  "VAC-RHD2": 1150,
  "MED-MELOX": 960,
  "MED-AMOX": 1480,
  "MED-INSUL": 4350,
  "ANA-ISO": 6200,
  "ANA-PROP": 1890,
  "SUP-GLOVE": 690,
  "SUP-SUTURE": 5400,
  "SUP-SYR": 850,
  "FOOD-RENAL": 3150,
  "FOOD-GI": 5620,
};

const CLINICS = ["northside", "riverside", "hilltop"];
const SKUS = Object.keys(PRICES);

/** Fernhill's orders from September to November 2026, the same each time: nested, as the API gives them. */
function history() {
  let state = 518;
  const random = () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x80000000;
  };
  const list = [];
  const start = Date.UTC(2026, 8, 1, 15);
  for (let n = 0; n < 180; n += 1) {
    const placed = start + n * 12 * 3_600_000 + Math.floor(random() * 6) * 3_600_000;
    const clinic = CLINICS[Math.floor(random() * CLINICS.length)];
    const lines = Array.from({ length: 1 + Math.floor(random() * 3) }, () => {
      const sku = SKUS[Math.floor(random() * SKUS.length)];
      const quantity = [6, 12, 24, 60][Math.floor(random() * 4)];
      return {
        sku,
        quantity,
        unit_price_cents: quantity > 50 ? Math.round(PRICES[sku] * 0.9) : PRICES[sku],
      };
    });
    const roll = random();
    const status = roll < 0.06 ? "cancelled" : n > 170 ? "shipped" : "delivered";
    const eta = new Date(placed + 2 * 86_400_000).toISOString().slice(0, 10);
    const changed = placed + (status === "cancelled" ? 3_600_000 : 2 * 86_400_000 + 3_600_000);
    list.push({
      id: `VSD-${800000 + n}`,
      account: `FERNHILL-${clinic.toUpperCase()}`,
      status,
      placed_at: new Date(placed).toISOString(),
      updated_at: new Date(changed).toISOString(),
      currency: "USD",
      lines,
      total_cents: lines.reduce((sum, line) => sum + line.quantity * line.unit_price_cents, 0),
      delivery:
        status === "cancelled"
          ? null
          : { clinic, eta, carrier: random() < 0.5 ? "Cascade Freight" : null },
    });
  }
  return list;
}
const HISTORY = history();

const messages = [];
const orders = [];
const placed = new Map();
let outage = false;

const send = (response, status, body) => {
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(body));
};
const authorized = (request, token) => request.headers.authorization === `Bearer ${token}`;
const escapeHtml = (text) =>
  String(text).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

function page() {
  const rows = (list, cells) =>
    list
      .slice(-100)
      .reverse()
      .map(
        (item) =>
          `<tr>${cells(item)
            .map((cell) => `<td>${escapeHtml(cell)}</td>`)
            .join("")}</tr>`,
      )
      .join("");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Fernhill's outside systems</title>
<meta http-equiv="refresh" content="10">
<style>body{font:14px system-ui;margin:24px;max-width:1100px}table{border-collapse:collapse;width:100%;margin-bottom:28px}td,th{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top}th{color:#555;font-weight:600}code{background:#f3f3f3;padding:1px 4px}</style>
<h1>Fernhill's outside systems</h1>
<p>TextLine is ${outage ? "<strong>down</strong>" : "up"}. Refreshes every 10 seconds.</p>
<h2>TextLine: ${messages.length} texts</h2>
<table><tr><th>When</th><th>To</th><th>Status</th><th>Text</th></tr>${rows(messages, (m) => [m.at, m.to, m.status, m.text])}</table>
<h2>VetSupply: ${orders.length} orders</h2>
<table><tr><th>When</th><th>Reference</th><th>Account</th><th>SKU</th><th>Quantity</th></tr>${rows(orders, (o) => [o.at, o.reference, o.account, o.sku, o.quantity])}</table>`;
}

createServer((request, response) => {
  let raw = "";
  request.on("data", (chunk) => {
    raw += chunk;
  });
  request.on("end", () => {
    const url = new URL(request.url ?? "/", "http://stand-in");
    const body = raw ? JSON.parse(raw) : {};
    const at = new Date().toISOString().slice(0, 19).replace("T", " ");
    const done = (status, payload) => {
      console.log(at, request.method, url.pathname, status);
      if (typeof payload === "string") {
        response.statusCode = status;
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.end(payload);
      } else send(response, status, payload);
    };

    if (url.pathname === "/") return done(200, page());
    if (url.pathname === "/control/outage" && request.method === "POST") {
      outage = Boolean(body.on);
      return done(200, { outage });
    }

    // What a connection's Test asks for: a service that answers nothing at its base address.
    if (
      (url.pathname === "/textline/ping" || url.pathname === "/vetsupply/ping") &&
      request.method === "GET"
    ) {
      const which = url.pathname.startsWith("/textline") ? TOKENS.textline : TOKENS.vetsupply;
      if (!authorized(request, which)) return done(401, { error: "Unknown API token." });
      return done(200, { ok: true });
    }

    if (url.pathname === "/textline/messages" && request.method === "POST") {
      if (!authorized(request, TOKENS.textline)) return done(401, { error: "Unknown API token." });
      if (outage) return done(503, { error: "TextLine is having an outage." });
      if (!body.to || !body.text) return done(400, { error: "to and text are required." });
      // 555-0199 is a landline, so some reminders are refused.
      if (String(body.to).replace(/\D/g, "").endsWith("5550199")) {
        messages.push({ at, to: body.to, text: body.text, status: "refused" });
        return done(422, { error: "That number cannot receive texts." });
      }
      const id = `tl_${Math.random().toString(36).slice(2, 10)}`;
      messages.push({ at, to: body.to, text: body.text, status: "sent" });
      return done(201, { id });
    }

    const item = /^\/vetsupply\/catalog\/([A-Z0-9-]+)$/.exec(url.pathname);
    if (item && request.method === "GET") {
      if (!authorized(request, TOKENS.vetsupply)) return done(401, { error: "Unknown API token." });
      const price = PRICES[item[1]];
      if (!price) return done(404, { error: `No product ${item[1]}.` });
      // Buying more than 50 earns a tenth off.
      const quantity = Number(url.searchParams.get("quantity") ?? 1);
      return done(200, {
        unit_price: quantity > 50 ? Math.round(price * 0.9) : price,
        lead_days: 2,
      });
    }
    if (url.pathname === "/vetsupply/orders" && request.method === "POST") {
      if (!authorized(request, TOKENS.vetsupply)) return done(401, { error: "Unknown API token." });
      const key = request.headers["idempotency-key"];
      if (key && placed.has(key)) return done(200, placed.get(key));
      if (!PRICES[body.sku]) return done(422, { error: `No product ${body.sku}.` });
      const order = { reference: `VSD-${900000 + orders.length}` };
      orders.push({
        at,
        when: new Date().toISOString(),
        ...order,
        account: body.account,
        sku: body.sku,
        quantity: body.quantity,
      });
      if (key) placed.set(key, order);
      return done(201, order);
    }
    if (url.pathname === "/vetsupply/orders" && request.method === "GET") {
      if (!authorized(request, TOKENS.vetsupply)) return done(401, { error: "Unknown API token." });
      const page = Number(url.searchParams.get("page") ?? 1);
      const perPage = Number(url.searchParams.get("per_page") ?? 50);
      const since = url.searchParams.get("updated_since");
      if (!Number.isInteger(page) || page < 1) return done(400, { error: "page is 1 or more." });
      if (!Number.isInteger(perPage) || perPage < 1 || perPage > 200)
        return done(400, { error: "per_page is from 1 to 200." });
      if (since !== null && Number.isNaN(Date.parse(since)))
        return done(400, { error: "updated_since is an ISO time." });
      const placedHere = orders.map((one) => {
        const unit = PRICES[one.sku];
        const price = one.quantity > 50 ? Math.round(unit * 0.9) : unit;
        return {
          id: one.reference,
          account: one.account,
          status: "placed",
          placed_at: one.when,
          updated_at: one.when,
          currency: "USD",
          lines: [{ sku: one.sku, quantity: one.quantity, unit_price_cents: price }],
          total_cents: one.quantity * price,
          delivery: null,
        };
      });
      const all = [...HISTORY, ...placedHere]
        .filter((one) => since === null || Date.parse(one.updated_at) > Date.parse(since))
        .sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.id.localeCompare(b.id));
      const from = (page - 1) * perPage;
      return done(200, {
        data: all.slice(from, from + perPage),
        page,
        per_page: perPage,
        total: all.length,
        next_page: from + perPage < all.length ? page + 1 : null,
      });
    }
    return done(404, { error: "Not found." });
  });
}).listen(PORT, HOST, () => console.log(`Fernhill's outside systems on http://${HOST}:${PORT}/`));
