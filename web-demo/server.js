// Demo web app server: stores scanned documents (as ordered page images) and exports them.
import express from "express";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { PDFDocument, degrees } from "pdf-lib";
import JSZip from "jszip";
import { Jimp } from "jimp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(__dirname, "data");
const PAGES = path.join(DATA, "pages");
const INDEX = path.join(DATA, "documents.json");
fs.mkdirSync(PAGES, { recursive: true });

// Page images only; the extension comes from the MIME type, never the client's filename.
const IMAGE_TYPES = { "image/jpeg": ".jpg", "image/png": ".png" };
const ROTATIONS = [0, 90, 180, 270];

// ---------------------------------------------------------------- storage
// documents.json holds an array; array order = order shown in the app.
// doc:  { id, name, createdAt, dpi, source, pages: [page] }
// page: { id, file, mime, rotation }   rotation = clockwise degrees, applied on preview/export

function loadDocs() {
  try {
    return JSON.parse(fs.readFileSync(INDEX, "utf8"));
  } catch {
    return [];
  }
}

function saveDocs(docs) {
  const tmp = `${INDEX}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(docs, null, 2));
  fs.renameSync(tmp, INDEX);
}

function removePageFile(page) {
  try {
    fs.unlinkSync(path.join(PAGES, path.basename(page.file)));
  } catch {}
}

const withUrls = (doc) => ({
  ...doc,
  pages: doc.pages.map((p) => ({ ...p, url: `/files/pages/${p.file}` })),
});

function findDoc(docs, id, res) {
  const doc = docs.find((d) => d.id === id);
  if (!doc) res.status(404).json({ error: "document not found" });
  return doc;
}

const safeName = (s) => (s || "document").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_").slice(0, 80) || "document";

async function pageBytes(page) {
  const raw = fs.readFileSync(path.join(PAGES, page.file));
  if (!page.rotation) return raw;
  const img = await Jimp.read(raw);
  img.rotate(360 - page.rotation); // Jimp rotates counter-clockwise; ours is clockwise
  return img.getBuffer(page.mime, page.mime === "image/jpeg" ? { quality: 92 } : {});
}

// ---------------------------------------------------------------- app
const upload = multer({
  storage: multer.diskStorage({
    destination: PAGES,
    filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${IMAGE_TYPES[file.mimetype]}`),
  }),
  fileFilter: (_req, file, cb) => cb(null, file.mimetype in IMAGE_TYPES),
  limits: { fileSize: 100 * 1024 * 1024, files: 1000 },
});

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));
// Shared browser client for the scanner bridge (the same file other web apps embed).
app.use("/sdk", express.static(path.join(__dirname, "..", "sdk")));
app.use("/files/pages", express.static(PAGES, { maxAge: "1h", immutable: true }));

app.get("/api/documents", (_req, res) => res.json(loadDocs().map(withUrls)));

// Create a document from scanned pages (multipart field "pages", in page order).
app.post("/api/documents", upload.array("pages"), (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: "expected one or more JPEG/PNG files in field 'pages'" });
  const now = new Date();
  const doc = {
    id: crypto.randomUUID(),
    name: (req.body.name || "").trim().slice(0, 120) || `Scan ${now.toLocaleString()}`,
    createdAt: now.toISOString(),
    dpi: Math.min(Math.max(parseInt(req.body.dpi, 10) || 200, 50), 1200),
    source: req.body.source === "auto" ? "auto" : "manual",
    pages: files.map((f) => ({ id: crypto.randomUUID(), file: f.filename, mime: f.mimetype, rotation: 0 })),
  };
  const docs = loadDocs();
  docs.unshift(doc); // newest on top
  saveDocs(docs);
  console.log(`received document "${doc.name}" (${doc.pages.length} page(s), ${doc.source})`);
  res.status(201).json(withUrls(doc));
});

// Update a document: rename, and/or set its pages (new order, rotations; omitted pages are deleted).
app.patch("/api/documents/:id", (req, res) => {
  const docs = loadDocs();
  const doc = findDoc(docs, req.params.id, res);
  if (!doc) return;
  const { name, pages } = req.body || {};

  if (name !== undefined) {
    const n = String(name).trim().slice(0, 120);
    if (!n) return res.status(400).json({ error: "name cannot be empty" });
    doc.name = n;
  }

  if (pages !== undefined) {
    if (!Array.isArray(pages) || !pages.length)
      return res.status(400).json({ error: "a document needs at least one page; delete the document instead" });
    const byId = new Map(doc.pages.map((p) => [p.id, p]));
    const seen = new Set();
    const next = [];
    for (const p of pages) {
      const existing = byId.get(p?.id);
      if (!existing || seen.has(p.id)) return res.status(400).json({ error: `unknown or duplicate page id: ${p?.id}` });
      const rotation = p.rotation === undefined ? existing.rotation : ((Number(p.rotation) % 360) + 360) % 360;
      if (!ROTATIONS.includes(rotation)) return res.status(400).json({ error: "rotation must be 0, 90, 180 or 270" });
      seen.add(p.id);
      next.push({ ...existing, rotation });
    }
    doc.pages.filter((p) => !seen.has(p.id)).forEach(removePageFile);
    doc.pages = next;
  }

  saveDocs(docs);
  res.json(withUrls(doc));
});

// Reorder documents: body { ids: [...] } must list every document exactly once.
app.put("/api/documents/order", (req, res) => {
  const docs = loadDocs();
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length !== docs.length || new Set(ids).size !== ids.length)
    return res.status(400).json({ error: "ids must list every document exactly once" });
  const byId = new Map(docs.map((d) => [d.id, d]));
  if (!ids.every((id) => byId.has(id))) return res.status(400).json({ error: "unknown document id" });
  saveDocs(ids.map((id) => byId.get(id)));
  res.status(204).end();
});

app.delete("/api/documents/:id", (req, res) => {
  const docs = loadDocs();
  const doc = findDoc(docs, req.params.id, res);
  if (!doc) return;
  doc.pages.forEach(removePageFile);
  saveDocs(docs.filter((d) => d.id !== doc.id));
  res.status(204).end();
});

// Export as a single PDF (rotation applied losslessly via the PDF page rotation).
app.get("/api/documents/:id/export.pdf", async (req, res, next) => {
  try {
    const doc = findDoc(loadDocs(), req.params.id, res);
    if (!doc) return;
    const pdf = await PDFDocument.create();
    pdf.setTitle(doc.name);
    pdf.setCreator("DS-410 scan demo");
    for (const p of doc.pages) {
      const bytes = fs.readFileSync(path.join(PAGES, p.file));
      const img = p.mime === "image/png" ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
      const scale = 72 / (doc.dpi || 200); // pixels -> points, so pages come out at real paper size
      const w = img.width * scale;
      const h = img.height * scale;
      const page = pdf.addPage([w, h]);
      page.drawImage(img, { x: 0, y: 0, width: w, height: h });
      if (p.rotation) page.setRotation(degrees(p.rotation));
    }
    const out = await pdf.save({ useObjectStreams: false }); // plain objects: widest viewer compatibility
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName(doc.name)}.pdf"`);
    res.end(Buffer.from(out));
  } catch (e) {
    next(e);
  }
});

// Export all pages as images in a ZIP (rotation applied to the pixels).
app.get("/api/documents/:id/export.zip", async (req, res, next) => {
  try {
    const doc = findDoc(loadDocs(), req.params.id, res);
    if (!doc) return;
    const zip = new JSZip();
    const base = safeName(doc.name);
    const digits = String(doc.pages.length).length;
    for (const [i, p] of doc.pages.entries()) {
      zip.file(`${base}-page-${String(i + 1).padStart(digits, "0")}${IMAGE_TYPES[p.mime]}`, await pageBytes(p));
    }
    const out = await zip.generateAsync({ type: "nodebuffer" });
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${base}-images.zip"`);
    res.end(out);
  } catch (e) {
    next(e);
  }
});

// Download one page as an image (rotation applied).
app.get("/api/documents/:id/pages/:pageId/download", async (req, res, next) => {
  try {
    const doc = findDoc(loadDocs(), req.params.id, res);
    if (!doc) return;
    const idx = doc.pages.findIndex((p) => p.id === req.params.pageId);
    if (idx < 0) return res.status(404).json({ error: "page not found" });
    const p = doc.pages[idx];
    res.setHeader("Content-Type", p.mime);
    res.setHeader("Content-Disposition", `attachment; filename="${safeName(doc.name)}-page-${idx + 1}${IMAGE_TYPES[p.mime]}"`);
    res.end(await pageBytes(p));
  } catch (e) {
    next(e);
  }
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 500).json({ error: err.message });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Web demo on http://localhost:${PORT}`));
