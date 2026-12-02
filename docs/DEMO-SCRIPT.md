# Demo script (about 10 minutes)

**Message to land:** *A web app can receive documents straight from the office scanner, scanning can start just by feeding paper, and any of our web apps can add this with a few dozen lines.*

## Before the audience arrives

1. Scanner connected and powered on. Epson apps closed.
2. Run `start-demo.bat` (or `start-demo.bat mock` with no scanner). Three console windows open: *Scanner bridge*, *Document app*, *Expense Claims app*.
3. In both browser tabs, paste the token from `scanner-bridge\token.txt` (*Bridge token* in the Document app, *Scanner connection* in Expense Claims). Both headers should show **connected**.
4. Do one test scan in each app, then delete the results.
5. Have 3–4 sheets ready, including a receipt-sized one, and arrange windows so the scanner, browser and bridge console are all visible.

## 1. The problem (1 min)

> "Browsers can't talk to USB scanners. So we run a small *bridge* on the PC. Web pages call it the same way they call any web API."

Optionally show the bridge console: it lists the allowed web apps and its token.

## 2. Scan into a web app (2 min) — Document app, http://localhost:3000

1. Load two sheets, tick **Both sides**, click **Scan now**.
2. The document appears with page previews and a *New document received* message.

> "The page asked the bridge on this PC to scan, got the pages back, and saved them to its server."

## 3. Scanning starts when paper is fed (2 min)

1. Turn on **Auto-scan**. The status reads *Waiting for paper…*
2. Hands off the keyboard: **feed paper into the scanner**. The status changes to *Scanning…*, and the new document appears by itself.

> "No click needed. The bridge watches the scanner's paper sensor and the web app picks up the result."

(Mock mode: click **Simulate paper load** in place of feeding paper.)

## 4. Work with the document (2 min)

- Drag a page to reorder it, rotate one, delete one (click ✕ twice).
- Click a page to view it full size; use ← and →.
- Reorder documents with ▲ ▼ and rename one.
- **Export PDF**, then open it: page order and rotation are kept, at true paper size. **Export images (.zip)** works the same way.

## 5. Any web app can do this (3 min) — Expense Claims, http://localhost:4000

> "This is a completely separate app, with a different server and a different address. It uses the same bridge."

1. Fill in employee and amount, click **Scan receipt**: the receipt is attached as a thumbnail.
2. Turn on **Auto-attach when paper is fed** and feed another receipt. It attaches by itself.
3. **Submit claim**. It appears under *Submitted claims* with its receipt images, stored on *this* app's server.
4. Scroll to **How this app uses the scanner**: the whole integration is the ~40 lines shown.

> "To add scanning to another app: allow its address on the bridge, include one JavaScript file, call `scan()` or `watch()`. Details are in docs/INTEGRATION.md."

## Likely questions

| Question | Answer |
|---|---|
| Does it work with a hosted (cloud) app? | Yes, by design: the browser connects the hosted page to the local bridge. Chrome may ask the user once to allow local network access. See DEPLOYMENT.md |
| Can any website use my scanner? | No. Only allowlisted app addresses, and only with the PC's token. The bridge isn't reachable from the network |
| What if no browser is open? | Auto-scans wait in the bridge until an app page collects them. A push-to-server mode is a possible next step |
| Other scanners? | Any scanner with a WIA or TWAIN driver should work through the same bridge; only the DS-410 is targeted here |
| Mac or Linux? | Not in this proof of concept (Windows drivers only) |

## If something goes wrong live

| Symptom | Quick fix |
|---|---|
| Header says bridge **not running** | Check the *Scanner bridge* console window; restart `start-demo.bat` |
| "doesn't allow http://…" | You opened the app on a different address. Use exactly `http://localhost:3000` or `:4000` |
| Token error | Paste the token again from `scanner-bridge\token.txt` |
| Scan error from the driver | Read the bridge console; close Epson apps; retry. Fall back to `start-demo.bat mock` to finish the demo |
| Auto-scan says **unsupported** | The driver doesn't report the paper sensor. Use **Scan now** / **Scan receipt** instead |
