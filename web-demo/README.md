# web-demo: Document app (port 3000)

A document-capture app. Every scan becomes a **document** of page images that you can preview, reorder, rotate, delete, rename and export (PDF, or a ZIP of images). Scans arrive with **Scan now** or automatically with **Auto-scan** (scan when paper is fed).

It talks to the bridge only through the shared [SDK](../sdk/README.md) (`/sdk/scan-bridge-client.js`).

## Run
```bat
start-web.bat        REM runs npm install, then starts on http://localhost:3000
```
Requires Node.js 18+. Dependencies: `express`, `multer` (uploads), `pdf-lib` (PDF export), `jszip` (ZIP export), `jimp` (rotating images on export). All are pure JavaScript, with no native builds.

## Files

| File | Purpose |
|---|---|
| `server.js` | Storage API and exports |
| `public/index.html`, `app.css` | UI |
| `public/app.js` | UI logic: scanning through the SDK, document list, page grid, viewer, drag and drop |
| `data/` | Created at runtime: `pages/` (images) and `documents.json` (order, names, rotations). Delete it to reset |

## How it stores documents

`documents.json` is an array in display order:
```json
{ "id": "…", "name": "Scan 12/2/2026…", "createdAt": "…", "dpi": 200, "source": "manual|auto",
  "pages": [ { "id": "…", "file": "<uuid>.jpg", "mime": "image/jpeg", "rotation": 0 } ] }
```
Rotation is stored as clockwise degrees and applied only when previewing and exporting, so the original scans are never re-encoded. The PDF uses page rotation (lossless); ZIP and single-page downloads rotate the pixels.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/documents` | All documents in display order, with page URLs |
| POST | `/api/documents` | Create a document. Multipart: `pages` (JPEG/PNG files, in order), optional `name`, `dpi`, `source` |
| PATCH | `/api/documents/:id` | `{name?, pages?: [{id, rotation?}]}`. The `pages` list is the new order; pages you leave out are deleted; at least one page is required |
| PUT | `/api/documents/order` | `{ids: [...]}`: every document id exactly once |
| DELETE | `/api/documents/:id` | Delete a document and its images |
| GET | `/api/documents/:id/export.pdf` | PDF at real paper size (from the scan dpi), rotations applied |
| GET | `/api/documents/:id/export.zip` | One image per page, rotations applied |
| GET | `/api/documents/:id/pages/:pageId/download` | A single page image |
| GET | `/files/pages/<file>` | Raw page image (used for previews) |
