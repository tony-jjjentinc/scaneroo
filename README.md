# DS-410 Scanner → Web Apps

A proof of concept showing that **web apps, including ones hosted on a server, can receive documents scanned on a user's Epson DS-410**. This includes scans that start automatically when paper is fed into the scanner. **Any web app can add this with a small, documented integration.**

A browser cannot talk to a USB scanner. So a small **scanner bridge** runs on the PC the scanner is plugged into. Web pages talk to it over `http://127.0.0.1`, and a tiny JavaScript client library makes that one function call.

```mermaid
flowchart LR
    S[Epson DS-410<br/>USB] -- WIA / TWAIN --> B[scanner-bridge<br/>127.0.0.1:8765<br/>on the user's PC]
    B <-- HTTP + token --> P1[Browser: Document app<br/>web-demo]
    B <-- HTTP + token --> P2[Browser: Expense Claims app<br/>integration-demo]
    P1 -- upload scans --> A1[(web-demo server)]
    P2 -- upload with claim --> A2[(integration-demo server)]
```

## What's in this repository

| Folder | What it is |
|---|---|
| [`scanner-bridge/`](scanner-bridge/README.md) | The bridge, a Python service for Windows. It drives the scanner and offers scan-now, auto-scan-on-paper-load, and a mock scanner for rehearsals. |
| [`sdk/`](sdk/README.md) | `scan-bridge-client.js`, the one file a web app embeds to use the bridge. |
| [`web-demo/`](web-demo/README.md) | **Document app** (port 3000). Scans become documents you can preview, reorder, rotate, delete and export as PDF or images. |
| [`integration-demo/`](integration-demo/README.md) | **Expense Claims app** (port 4000). A separate sample app that attaches scanned receipts to a form, with about 40 lines of scanner code. |
| [`docs/`](docs/) | Architecture, integration guide, deployment, demo script and test record. |

## Quick start (5 minutes)

Requirements: Windows, Python 3.9+, Node.js 18+. For the real scanner you also need Epson Scan 2; see [Deployment](docs/DEPLOYMENT.md#scanner-pc-setup).

```bat
start-demo.bat mock     REM rehearse with a simulated scanner - no hardware needed
start-demo.bat          REM use the real DS-410
```

This opens three console windows (the bridge and the two apps) and two browser tabs. In each tab, paste the token from `scanner-bridge\token.txt` under *Bridge token* or *Scanner connection*. Then:
- **Document app:** click **Scan now**, or turn on **Auto-scan** and feed paper (in mock mode, click **Simulate paper load**).
- **Expense Claims app:** fill in the form, click **Scan receipt** or turn on **Auto-attach**, then **Submit claim**.

## Documentation

| Document | Read it when you want to… |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | understand why the bridge exists, how the pieces fit together, and the security model and limitations |
| [Integration guide](docs/INTEGRATION.md) | add scanning to another web app (SDK and raw HTTP API) |
| [Deployment](docs/DEPLOYMENT.md) | run a hosted (HTTPS) web app against bridges on users' PCs |
| [Demo script](docs/DEMO-SCRIPT.md) | present the proof of concept to an audience |
| [Testing & status](docs/TESTING.md) | see what has and hasn't been verified, run the test-PC checklist, troubleshoot |
| [Bridge API reference](scanner-bridge/README.md#http-api) | look up an exact endpoint |

## Status

| Area | Status |
|---|---|
| Bridge API, SDK, both web apps, auto-scan flow | ✅ Tested end to end in Chrome with the mock scanner |
| Real DS-410 scanning | ⚠️ **Not yet verified.** The one earlier attempt hit a WIA error. Fallbacks have been added; see [Testing](docs/TESTING.md) |
| Auto-scan on real hardware | ⚠️ Depends on the DS-410 driver reporting its paper sensor through WIA; unverified |
| Web app hosted on a remote HTTPS origin | ⚠️ Designed for it, but not yet tried; see [Deployment](docs/DEPLOYMENT.md) |
