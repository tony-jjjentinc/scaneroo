# Integration guide: adding scanning to any web app

This guide shows how an existing web app adds "scan from the DS-410". The **Expense Claims** app in [`integration-demo/`](../integration-demo/) follows it exactly. Its entire scanner code is [`public/scanner-integration.js`](../integration-demo/public/scanner-integration.js), about 40 lines.

You need:
- the **scanner bridge** running on the user's PC ([setup](DEPLOYMENT.md#scanner-pc-setup)), and
- your app's **origin** (scheme + host + port, for example `https://claims.example.com`) added to the bridge's allowlist.

Your backend needs no changes beyond accepting image uploads, which it probably already does.

---

## Step 1: Allow your app's origin on the bridge

The bridge only answers pages whose origin is in its allowlist. Start it with your origin:

```bat
start-bridge.bat --origins https://claims.example.com
```

`--origins` *replaces* the default list (the two demo apps). To keep them, list everything, separated by commas:
`--origins https://claims.example.com,http://localhost:3000,http://localhost:4000`.
You can also set the `SCAN_ALLOWED_ORIGINS` environment variable instead.

> Your page can check this at runtime: `bridge.status()` returns `{running, originAllowed}`.

## Step 2: Add the client library

Copy [`sdk/scan-bridge-client.js`](../sdk/scan-bridge-client.js) into your app's static files. It's a single ES module with no dependencies and no build step.

```html
<script type="module">
  import { ScanBridge } from "/static/scan-bridge-client.js";
</script>
```

Using a bundler (Vite, webpack…)? Import it like any other local module.

## Step 3: Get the token to the browser

Each bridge creates a token on first start, stored in `scanner-bridge\token.txt` on that PC. The page must send it with every request. The demos ask the user to paste it once and keep it in `localStorage`:

```js
const bridge = new ScanBridge({ token: localStorage.getItem("scannerToken") || "" });
// later, from a settings field:
bridge.setToken(value);
localStorage.setItem("scannerToken", value);
```

For other ways to distribute tokens, see [Deployment](DEPLOYMENT.md#distributing-the-token).

## Step 4: Scan

### Option A: a "Scan" button

```js
const scan = await bridge.scan({ dpi: 200, color: "color", duplex: false });
// scan.pages: Blob[] (one image per page, in feed order)
```

### Option B: scan automatically when paper is fed

```js
const watcher = bridge.watch({
  settings: { dpi: 200, color: "color" },
  onScan: async (scan) => { await uploadToMyServer(scan); },   // throw to have it re-delivered
  onStatus: (s) => showStatus(s.status),   // "waiting for paper", "scanning", "error: …", "unsupported: …"
  onError: (e) => console.warn(e),
});
// later
await watcher.stop();
```

A scan is acknowledged, and removed from the bridge, only after `onScan` resolves. If your upload throws, the same scan is delivered again a few seconds later.

## Step 5: Send the pages to your server

The bridge never contacts your server. Your page uploads the pages through your existing API, with your existing auth:

```js
// multipart/form-data
const form = scan.toFormData("pages");   // appends page-1.jpg, page-2.jpg, …
form.append("dpi", scan.dpi);
await fetch("/api/documents", { method: "POST", body: form });
```

or as JSON, as the Expense Claims app does:

```js
const toBase64 = (blob) => new Promise((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(",")[1]);
  r.onerror = () => fail(r.error);
  r.readAsDataURL(blob);
});
const receipts = await Promise.all(scan.pages.map(async (b) => ({ mime: b.type, data: await toBase64(b) })));
await fetch("/api/claims", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...fields, receipts }) });
```

On the server, treat pages like any uploaded image. **Check the type** (accept only `image/jpeg` and `image/png`) and pick file names yourself. Both demo servers show how.

## Step 6: Handle errors and states

Every call throws a `ScanBridgeError` with a `code`:

| `code` | Meaning | Suggested UI |
|---|---|---|
| `unreachable` | Bridge not running, or blocked by the browser | "Start the scanner bridge on this PC" |
| `unauthorized` | Missing or wrong token | Open the token setting |
| `busy` | Another scan is running | "Scanner busy, try again" |
| `bad_request` | Invalid settings | Fix the settings |
| `scan_failed` | Driver or scanner error, or empty feeder ("Feeder is empty…") | Show `error.message` |

Show bridge state up front with `bridge.status()`, which never throws:

```js
const s = await bridge.status();
if (!s.running) show("Scanner bridge not running");
else if (!s.originAllowed) show(`Bridge doesn't allow ${location.origin}`);
```

---

## SDK reference

`new ScanBridge({ url = "http://127.0.0.1:8765", token = "" })`

| Method | Returns | Notes |
|---|---|---|
| `status()` | `{running, originAllowed?, backend?}` | Never throws; no token needed |
| `scan({dpi=200, color="color", duplex=false})` | `ScanResult` | Scans the whole feeder. `color`: `color` \| `gray` \| `bw` |
| `watch({settings, onScan, onStatus?, onError?})` | `{stop(), updateSettings(s)}` | Turns on auto-scan and delivers each scan. Re-arms itself if the bridge restarts |
| `getAutoScan()` | `{enabled, status, queued, settings}` | Low level |
| `setAutoScan(enabled, settings?)` | same | Low level |
| `nextAutoScan({wait=25, signal})` | `ScanResult \| null` | Low level: long poll |
| `ackAutoScan(id)` | — | Low level: remove a delivered scan |
| `simulatePaperLoad()` | — | Only with `--backend mock` |
| `setToken(token)` | — | |

**`ScanResult`**: `{ id, source: "manual"|"auto", mime, dpi, pages: Blob[], createdAt, toFormData(field="pages", form?) }`

## Not using JavaScript in the page?

The SDK is a thin layer over a small HTTP API, so any client that can make HTTP requests from the user's PC can use the bridge. See the [Bridge HTTP API](../scanner-bridge/README.md#http-api). Remember that browsers enforce the origin allowlist, but native clients don't send an `Origin` header; for them the token is the only check.

## Checklist

- [ ] Your origin is in the bridge's `--origins`
- [ ] `scan-bridge-client.js` is served by your app
- [ ] Users have a way to enter the token
- [ ] Your upload endpoint accepts JPEG and PNG, and checks the types
- [ ] The UI handles `unreachable`, `unauthorized` and `busy`
- [ ] Hosted on HTTPS? Read [Deployment → Browser rules](DEPLOYMENT.md#browser-rules-for-hosted-apps)
