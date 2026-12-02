# Testing & status

## Verification record

### Verified on 2026-12-02 (development PC, no scanner attached; bridge in `--backend mock`; Chrome)

**Bridge HTTP API**: automated script, 26 of 26 checks passed:
- scan in `pages` format, color (JPEG) and black & white (PNG), CORS headers for allowed origins, token required, invalid settings rejected, `409 busy` on concurrent scans
- auto-scan: enable, status "waiting for paper", `204` while idle, long poll delivers after a simulated paper load (~3 s), result stays queued until acknowledged, acknowledgement removes it
- `/health` reports `originAllowed` correctly for allowed and unknown origins

**Document app (`web-demo`)**, in the browser and through its API:
- Scan now → document with previews; auto-scan → document appears on its own, marked "auto"
- Page reorder (buttons and drag-and-drop), rotate, delete (with confirmation), single-page download, full-size viewer (keyboard navigation, rotate)
- Document reorder (buttons and drag), rename, delete; everything persists across reloads
- PDF export: correct page count, rotation, real paper size from dpi. ZIP export: one image per page, rotation applied clockwise (pixel-checked)
- Uploads other than JPEG or PNG are rejected
- No console errors

**Expense Claims app (`integration-demo`)**, in the browser:
- Runs on its own origin (port 4000) and is accepted by the bridge's default allowlist
- Scan receipt → thumbnails; auto-attach → receipt attached when paper was (simulated) fed; submit → claim stored with receipt images on its own server
- Validation (amount, at least one receipt, images only); path-traversal attempts on static and receipt URLs rejected
- Turning auto-attach off disables auto-scan on the bridge
- No console errors

**Bridge without a scanner (WIA backend)**: returns "WIA sees no scanner…" instead of crashing.

### Not yet verified

| Item | Why it matters | How to verify |
|---|---|---|
| A real DS-410 scan through **WIA** | The only real attempt (before the current fixes) failed with `The parameter is incorrect` (0x80070057) | [Test-PC procedure](#test-pc-procedure), step 3 |
| The **NAPS2/TWAIN** fallback | Built from NAPS2's documented options and never executed | Step 4 |
| **Auto-scan** with the real paper sensor | Needs the DS-410 WIA driver to report *Document Handling Status* | Step 5 |
| A web app on a **remote HTTPS origin** | Browser local-network rules ([Deployment](DEPLOYMENT.md#browser-rules-for-hosted-apps)) | [Hosted-app check](#hosted-app-check) |

> Note: on the development PC, Python 3.15's own HTTP client had connection resets on POST requests with large responses, even against a minimal standard-library server. curl and Chrome were unaffected, so the test script uses curl. The bridge uses HTTP/1.1 keep-alive, which is the more robust setting.

---

## Test-PC procedure

Record the result of each step. If a step fails, keep the **bridge console output**.

1. **Driver check:** scan a page with Epson ScanSmart / Epson Scan 2, then close it.
2. **WIA visibility:** in `scanner-bridge`, run `py diag.py`. Expect a device named like *DS-410* followed by property lists. *No device* means the WIA driver is missing, so go to step 4.
3. **WIA scan:** run `start-demo.bat`, paste the token, load 2 sheets, click **Scan now** in the Document app.
   The bridge console shows `WIA attempt: …` lines, then `WIA scan OK using <attempt>` or the error for each attempt.
4. **TWAIN scan (if WIA fails):** install NAPS2, then run `scanner-bridge\start-bridge.bat --backend naps2` and scan again.
   If the device isn't found: `"C:\Program Files\NAPS2\NAPS2.Console.exe" --listdevices --driver twain`, then pass the name with `--naps2-device`.
5. **Auto-scan:** with the WIA backend working, turn on **Auto-scan** and feed paper.
   - Status *Waiting for paper…* changes to *Scanning…* and a document appears: ✅
   - Status *unsupported: …*: the driver doesn't report the paper sensor; auto-scan isn't available with this driver
   - Scanning repeats or never stops: report the console output
6. **Integration app:** repeat steps 3 and 5 in the Expense Claims app (**Scan receipt**, **Auto-attach**), then submit a claim.
7. **Duplex and color modes:** try *Both sides*, *Grayscale* and *Black & white*.

## Hosted-app check

1. Host `integration-demo` (or your app) on an HTTPS address, for example a staging server.
2. Start the bridge with `--origins https://your-staging-address`.
3. Open the hosted page on the scanner PC in Chrome or Edge. Note any **permission prompt** about local network or device access, and allow it.
4. The header should show *Scanner: connected*. Scan a receipt and submit a claim.
5. Record the browser version and whether a prompt appeared.

## Running the automated checks

[`tests/api_test.py`](../tests/api_test.py) runs the 26 API checks against a mock bridge and the Document app:

```bat
start-demo.bat mock
py tests\api_test.py scanner-bridge\token.txt
```

It needs `curl` (included with Windows 10 and later) and Pillow (installed by the bridge). It creates two test documents and deletes them again. The browser checks in the record above were done by hand, following the [demo script](DEMO-SCRIPT.md).

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| App says **bridge not running** | The bridge window is closed or crashed. Start `scanner-bridge\start-bridge.bat` |
| App says the bridge **doesn't allow** its address | The page's origin isn't in `--origins`. Use the exact origin (scheme, host, port) |
| `Invalid or missing scanner token` | Paste the current `scanner-bridge\token.txt` value into the app |
| `WIA sees no scanner` | Scanner off or unplugged, or the Epson driver isn't installed. Check Device Manager → Imaging devices |
| `All WIA attempts failed: …` | Driver rejects WIA settings. Install NAPS2 (used automatically), or use `--backend naps2` |
| `Feeder is empty` | Load paper before Scan now |
| `Scanner is busy` | A scan or auto-scan is already running; wait and retry |
| Auto-scan **unsupported** | Driver doesn't report the paper sensor, or you're on `--backend naps2`. Use Scan now |
| Pressing the scanner's button opens Epson software | That's Epson Event Manager; this project doesn't use the button |
| `npm install failed` | No internet or a proxy. Install once with network access; `integration-demo` needs no packages |
