# scanner-bridge

A small Windows service that exposes the Epson DS-410 to web pages at `http://127.0.0.1:8765`.
Background is in [Architecture](../docs/ARCHITECTURE.md); installation on PCs is in [Deployment](../docs/DEPLOYMENT.md).

## Files

| File | Purpose |
|---|---|
| `bridge.py` | The bridge (HTTP server, scanner backends, auto-scan watcher) |
| `start-bridge.bat` | Installs the Python requirements, then starts the bridge; passes its arguments through |
| `requirements.txt` | `pywin32` (WIA through COM), `Pillow` (image handling) |
| `diag.py` | Lists WIA scanners and every property their driver exposes; use it to debug drivers |
| `token.txt` | Created on first start. The shared secret web apps must send. Don't commit it |

## Run

```bat
start-bridge.bat                                   REM WIA, with NAPS2/TWAIN fallback if installed
start-bridge.bat --backend naps2                   REM TWAIN through NAPS2 only (no auto-scan)
start-bridge.bat --backend mock                    REM simulated scanner
start-bridge.bat --origins https://app.example.com REM allow your web app
```

All options are in [Deployment → Bridge options](../docs/DEPLOYMENT.md#bridge-options). On start, the bridge prints its backend, the NAPS2 path, the allowed origins and the token.

## HTTP API

Base URL `http://127.0.0.1:8765`. Every endpoint except `GET /health` and `OPTIONS` requires the header **`X-Scan-Token: <token.txt>`**.
CORS: responses include `Access-Control-Allow-Origin` only for origins in `--origins`. The JavaScript [SDK](../sdk/README.md) wraps all of this.

### `GET /health`
No token. Readable from any origin.
```json
{ "ok": true, "backend": "auto", "originAllowed": true }
```

### `POST /scan`
Scans everything in the feeder.

Request:
```json
{ "format": "pages", "dpi": 200, "color": "color", "duplex": false }
```
| Field | Values | Default |
|---|---|---|
| `format` | `pages` (recommended), `pdf`, `jpeg`, `png` | `pdf` |
| `dpi` | 50–1200 | 200 |
| `color` | `color`, `gray`, `bw` | `color` |
| `duplex` | `true` / `false` | `false` |

Responses:
- `pages`: `200 application/json` `{ "mime": "image/jpeg", "dpi": 200, "pages": ["<base64>", …] }`. JPEG for color and gray, PNG for bw.
- `pdf`: `200 application/pdf`, one multi-page PDF.
- `jpeg` / `png`: one page returns the image bytes; several pages return `{ "mime", "pages": [base64…] }`.
- `400` invalid settings · `401` bad token · `409` scanner busy · `500` `{ "error": "…" }` (driver error, empty feeder…)

### `GET /auto`
```json
{ "enabled": true, "status": "waiting for paper", "queued": 0, "settings": { "dpi": 200, "color": "color", "duplex": false } }
```
`status` is one of: `off`, `waiting for paper`, `scanning`, `error: …`, `unsupported: …` (driver doesn't report the paper sensor).

### `POST /auto`
Body `{ "enabled": true, "settings": { "dpi": 200, "color": "color", "duplex": false } }` (`settings` optional). Returns the same object as `GET /auto`.

### `GET /auto/next?wait=25`
Long poll (0–60 s). Returns the **oldest** finished auto-scan without removing it:
```json
{ "id": "3f2a…", "mime": "image/jpeg", "dpi": 200, "pages": ["<base64>", …], "createdAt": "2026-12-02T11:26:25+0800" }
```
or `204 No Content` if nothing arrived in time.

### `DELETE /auto/results/{id}`
Acknowledge, which removes the scan from the queue. `204`.

### `POST /mock/feed`
Only with `--backend mock`: simulate loading paper. `{ "loaded": true }`.

## How it works

- **HTTP:** standard-library `ThreadingHTTPServer`, HTTP/1.1 keep-alive, bound to `127.0.0.1`. Only one scan runs at a time (`409` otherwise).
- **WIA backend:** connects to the first WIA scanner and prefers its *Feeder* item. It tries up to 7 setups, from feeder + all pages + dpi + BMP down to driver defaults, and remembers the first that works. Scanning stops when the driver reports the feeder is empty (`WIA_ERROR_PAPER_EMPTY`) or the paper sensor reads empty.
- **NAPS2 backend:** `NAPS2.Console.exe -o scan.tif -f --noprofile --driver twain --source feeder|duplex --dpi N --bitdepth color|gray|bw --device DS-410`, then splits the multi-page TIFF into pages.
- **Auto-scan:** a background thread checks the paper sensor every second while auto-scan is on. When paper is present it waits 1 s (to let the user finish loading), scans, and queues the result. After an error it waits until the paper is removed before trying again.

## Logs

The console shows each scan request, every WIA attempt and its result, auto-scan state changes, and errors. Routine polling of `/health` and `/auto` isn't logged.
