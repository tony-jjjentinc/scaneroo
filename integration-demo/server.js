// "Expense Claims" sample app: a separate web app (own origin, own backend) that integrates
// the scanner bridge to attach scanned receipts. Plain Node.js, no dependencies - the point is
// that the receiving app can use any stack; only the browser side talks to the bridge.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, "public");
const SDK = path.join(__dirname, "..", "sdk");
const DATA = path.join(__dirname, "data");
const FILES = path.join(DATA, "receipts");
const INDEX = path.join(DATA, "claims.json");
const PORT = Number(process.env.PORT) || 4000;
const MAX_BODY = 80 * 1024 * 1024;

fs.mkdirSync(FILES, { recursive: true });

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".json": "application/json",
};
const IMAGE_EXT = { "image/jpeg": ".jpg", "image/png": ".png" };

const loadClaims = () => {
  try {
    return JSON.parse(fs.readFileSync(INDEX, "utf8"));
  } catch {
    return [];
  }
};
const saveClaims = (claims) => {
  fs.writeFileSync(`${INDEX}.tmp`, JSON.stringify(claims, null, 2));
  fs.renameSync(`${INDEX}.tmp`, INDEX);
};

function send(res, status, body, type = "application/json") {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(data) });
  res.end(data);
}

function serveFile(res, root, rel) {
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root + path.sep) && file !== root) return send(res, 403, { error: "forbidden" });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: "not found" });
    send(res, 200, data, TYPES[path.extname(file).toLowerCase()] || "application/octet-stream");
  });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("request too large"), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(Object.assign(new Error("invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

const withUrls = (c) => ({ ...c, receipts: c.receipts.map((r) => ({ ...r, url: `/files/receipts/${c.id}/${r.file}` })) });

// POST /api/claims  { employee, amount, category, description, receipts: [{mime, data(base64)}] }
async function createClaim(req, res) {
  const body = await readJson(req);
  const employee = String(body.employee || "").trim().slice(0, 100);
  const amount = Number(body.amount);
  const category = String(body.category || "Other").slice(0, 40);
  const description = String(body.description || "").trim().slice(0, 500);
  const receipts = Array.isArray(body.receipts) ? body.receipts : [];
  if (!employee) return send(res, 400, { error: "employee is required" });
  if (!(amount > 0)) return send(res, 400, { error: "amount must be greater than 0" });
  if (!receipts.length) return send(res, 400, { error: "attach at least one scanned receipt" });
  if (receipts.some((r) => !IMAGE_EXT[r?.mime] || typeof r.data !== "string"))
    return send(res, 400, { error: "receipts must be JPEG or PNG images (base64)" });

  const id = crypto.randomUUID();
  const dir = path.join(FILES, id);
  fs.mkdirSync(dir);
  const saved = receipts.map((r, i) => {
    const file = `receipt-${i + 1}${IMAGE_EXT[r.mime]}`;
    fs.writeFileSync(path.join(dir, file), Buffer.from(r.data, "base64"));
    return { file, mime: r.mime };
  });
  const claim = { id, employee, amount, category, description, receipts: saved, submittedAt: new Date().toISOString() };
  const claims = loadClaims();
  claims.unshift(claim);
  saveClaims(claims);
  console.log(`claim from ${employee}: ${amount} (${saved.length} receipt image(s))`);
  send(res, 201, withUrls(claim));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (req.method === "GET" && url.pathname === "/api/claims") return send(res, 200, loadClaims().map(withUrls));
    if (req.method === "POST" && url.pathname === "/api/claims") return await createClaim(req, res);
    if (req.method === "DELETE" && url.pathname.startsWith("/api/claims/")) {
      const id = path.basename(url.pathname);
      const claims = loadClaims();
      if (!claims.some((c) => c.id === id)) return send(res, 404, { error: "not found" });
      fs.rmSync(path.join(FILES, id), { recursive: true, force: true });
      saveClaims(claims.filter((c) => c.id !== id));
      return send(res, 204, "");
    }
    if (req.method !== "GET") return send(res, 405, { error: "method not allowed" });
    if (url.pathname.startsWith("/sdk/")) return serveFile(res, SDK, decodeURIComponent(url.pathname.slice(5)));
    if (url.pathname.startsWith("/files/receipts/"))
      return serveFile(res, FILES, decodeURIComponent(url.pathname.slice("/files/receipts/".length)));
    return serveFile(res, PUBLIC, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1)));
  } catch (e) {
    console.error(e);
    send(res, e.status || 500, { error: e.message });
  }
});

server.listen(PORT, () => console.log(`Expense Claims sample app on http://localhost:${PORT}`));
