# Architecture

## The problem

A web page runs in the browser's sandbox and cannot reach USB devices like the Epson DS-410. WebUSB exists, but the DS-410 speaks a proprietary protocol that only Epson's drivers implement. So a web app needs something on the user's PC that:

1. talks to the scanner through the installed Windows drivers, and
2. exposes the result in a way a web page is allowed to call.

## The solution: a local bridge

```mermaid
flowchart LR
    subgraph PC["User's Windows PC"]
        S[Epson DS-410] -- USB --> D[Epson driver<br/>WIA + TWAIN]
        D --> B[scanner-bridge<br/>127.0.0.1:8765]
        BR[Browser tab<br/>any web app + scan-bridge-client.js]
        BR <-- "HTTP (CORS + token)" --> B
    end
    BR -- "HTTPS: app's own API" --> SRV[(Web app server<br/>anywhere)]
```

| Component | Runs where | Responsibility |
|---|---|---|
| **scanner-bridge** (`scanner-bridge/bridge.py`) | Each PC with a scanner | Drives the scanner, turns pages into images, applies access control, watches the paper sensor for auto-scan |
| **SDK** (`sdk/scan-bridge-client.js`) | In the web page | Wraps the bridge's HTTP API: `scan()`, `watch()`, `status()`, with typed errors |
| **Web app** (e.g. `web-demo`, `integration-demo`) | Browser plus the app's own server | Decides what to do with the pages (store, attach to a form, export…) |

The bridge **never talks to the web app's server**. Scans travel bridge → browser → the app's own backend, so the app keeps its normal authentication, HTTPS and storage. The bridge stays app-agnostic.

## How the bridge drives the scanner

The bridge has interchangeable backends, chosen with `--backend`:

| Backend | How | When |
|---|---|---|
| `wia` | Windows Image Acquisition through COM (`pywin32`) | Built into Windows; works if Epson's WIA driver is installed |
| `naps2` | Runs `NAPS2.Console.exe`, which uses Epson's **TWAIN** driver | Fallback if WIA misbehaves; TWAIN is Epson's primary driver |
| `mock` | Generates labelled fake pages | Demos and tests without hardware |
| `auto` (default) | WIA first, then NAPS2 if installed | Normal use |

The DS-410 is sheet-fed, so every scan takes **everything in the feeder** (optionally both sides). Drivers vary in which WIA settings they accept, so the WIA backend tries several setups in turn, from full settings to driver defaults, and remembers the first one that works.

## Flows

### Scan now (user clicks a button)

```mermaid
sequenceDiagram
    participant U as User
    participant P as Web page (SDK)
    participant B as scanner-bridge
    participant S as DS-410
    participant A as App server
    U->>P: loads paper, clicks "Scan"
    P->>B: POST /scan {format:"pages", dpi, color, duplex}<br/>X-Scan-Token
    B->>S: scan feeder (WIA / TWAIN)
    S-->>B: page images
    B-->>P: {mime, dpi, pages:[base64…]}
    P->>A: upload pages (app's own API)
    A-->>P: saved
```

### Auto-scan (scanning starts when paper is fed)

```mermaid
sequenceDiagram
    participant P as Web page (SDK watch())
    participant B as scanner-bridge
    participant S as DS-410
    participant A as App server
    P->>B: POST /auto {enabled:true, settings}
    loop every second
        B->>S: read paper sensor (WIA Document Handling Status)
    end
    P->>B: GET /auto/next?wait=25 (long poll)
    Note over S: user feeds paper
    B->>S: scan feeder
    B-->>P: {id, mime, dpi, pages}
    P->>A: upload pages
    A-->>P: saved
    P->>B: DELETE /auto/results/{id} (acknowledge)
```

A finished auto-scan stays queued on the bridge until a page **acknowledges** it. If the upload fails, the SDK doesn't acknowledge, and the scan is delivered again, so nothing is lost while the browser is briefly offline.

## Data formats

- **Pages** are always individual images, in feed order: JPEG (quality 85) for color and grayscale, PNG (1-bit) for black and white. They're sent as base64 in JSON, and the SDK turns them into `Blob`s.
- **dpi** travels with every scan, so apps can rebuild true paper size (the Document app uses it for PDF export).
- What an app does next is up to the app. The Document app stores images and builds PDFs on export. The Expense Claims app stores receipts with the claim.

## Security model

| Threat | Mitigation |
|---|---|
| Another machine on the network uses the scanner | The bridge listens on **127.0.0.1 only**, so it can't be reached from the network |
| A random website the user visits uses the scanner | **Origin allowlist** (`--origins`): requests carry a custom header, so the browser must do a CORS preflight, which only listed origins pass. Then a **token** is required as well |
| A listed site is compromised | Limited by the token. A compromised app page can scan, as the real app can. Remove the origin to cut it off |
| Local malware | Out of scope. Code already running as the user can read `token.txt` and use the scanner directly |
| Data in transit | Bridge ↔ browser stays on the loopback interface. Browser ↔ app server uses the app's own HTTPS |

Other notes:
- `/health` is readable from any origin, so pages can show "not running" or "not allowed" messages. It reveals only the backend name and whether the caller's origin is allowed.
- The token is a per-PC shared secret, created on first start and stored in `scanner-bridge/token.txt`. Each web app keeps its own copy in that origin's `localStorage`.
- For production, consider per-app tokens, a pairing step where the user approves each app on the bridge, and a signed installer. See [Deployment](DEPLOYMENT.md#production-hardening).

## Limitations

| Limitation | Effect | Possible next step |
|---|---|---|
| Auto-scan needs a **browser tab open** (pull model) | Scans are queued on the bridge until a page collects them | Have the bridge push finished scans straight to a server webhook |
| Auto-scan needs the scanner's **paper sensor** through WIA | If the driver doesn't report it, auto-scan shows "unsupported" and only Scan now works | Watch a folder that Epson's button software saves to |
| **One** auto-scan consumer at a time | If two apps watch at once, whichever collects first gets the scan; settings are shared | Per-origin queues |
| The scanner's **start button** isn't used | Pressing it opens Epson's own software | Configure Epson Event Manager to save to a folder the bridge watches |
| **Windows only**, first scanner only | — | SANE (Linux) or ICA (macOS) backends; device selection |
| Bridge needs **Python** installed | More setup per PC | Package as a single `.exe` that starts with Windows (PyInstaller) |
| Demo apps have no login and store data on local disk | They're demos, not products | Use your real app's backend |
