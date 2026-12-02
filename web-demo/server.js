import express from "express";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPLOADS = path.join(__dirname, "uploads");
fs.mkdirSync(UPLOADS, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS,
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
    },
  }),
  limits: { fileSize: 100 * 1024 * 1024 },
});

const app = express();
app.use(express.static(path.join(__dirname, "public")));
app.use("/files", express.static(UPLOADS));

// Receive a scanned document from the browser.
app.post("/api/documents", upload.single("file"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "no file" });
  res.status(201).json({ name: req.file.filename, size: req.file.size });
});

// List stored documents, newest first.
app.get("/api/documents", (_req, res) => {
  const docs = fs
    .readdirSync(UPLOADS)
    .map((name) => ({ name, mtime: fs.statSync(path.join(UPLOADS, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .map(({ name, mtime }) => ({ name, url: `/files/${name}`, scannedAt: new Date(mtime).toISOString() }));
  res.json(docs);
});

app.delete("/api/documents/:name", (req, res) => {
  const file = path.join(UPLOADS, path.basename(req.params.name));
  if (fs.existsSync(file)) fs.unlinkSync(file);
  res.status(204).end();
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Web demo on http://localhost:${PORT}`));
