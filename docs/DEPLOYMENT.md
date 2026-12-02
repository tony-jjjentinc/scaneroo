# Deployment

A deployment has two halves:

1. **The web app**, hosted wherever you like (HTTPS), and
2. **The scanner bridge**, installed on **every PC that has a DS-410**.

```mermaid
flowchart LR
    subgraph Cloud
        APP[(https://claims.example.com)]
    end
    subgraph PC1[Front-desk PC 1]
        B1[bridge + DS-410] --- BR1[Browser]
    end
    subgraph PC2[Front-desk PC 2]
        B2[bridge + DS-410] --- BR2[Browser]
    end
    BR1 -- HTTPS --> APP
    BR2 -- HTTPS --> APP
```

---

## Scanner PC setup

Do this on every PC with a scanner.

1. **Scanner driver**: install **Epson Scan 2** for the DS-410 from Epson's support site. Scan a page in Epson ScanSmart or Epson Scan 2 to confirm the scanner works, then **close the Epson apps**, because they can keep the scanner busy.
2. **Python 3.9+** from python.org (tick *Add python.exe to PATH*).
3. **Recommended: NAPS2** (free, https://www.naps2.com/download). The bridge uses it as a TWAIN fallback if WIA fails.
4. Copy the `scanner-bridge` folder to the PC and run:
   ```bat
   start-bridge.bat --origins https://claims.example.com
   ```
   The first run installs `pywin32` and `Pillow` and creates `token.txt`.
5. To start it automatically at login, put a shortcut to `start-bridge.bat` (with your arguments) in `shell:startup`.

### Bridge options

| Option | Default | Purpose |
|---|---|---|
| `--origins` | the two demo apps on ports 3000 and 4000 | Comma-separated web app origins allowed to use the bridge (replaces the default) |
| `--backend` | `auto` | `auto`, `wia`, `naps2` or `mock` |
| `--port` | `8765` | Change it only if it clashes; the SDK takes `url` |
| `--naps2-path` | auto-detected | Path to `NAPS2.Console.exe` |
| `--naps2-device` | `DS-410` | Device name, partial match |
| `--naps2-driver` | `twain` | `twain` or `wia` |

Environment variables: `SCAN_ALLOWED_ORIGINS`, `SCAN_BACKEND`, `SCAN_PORT`, `NAPS2_CONSOLE`, `NAPS2_DEVICE`, `NAPS2_DRIVER`.

---

## Browser rules for hosted apps

A page on `https://claims.example.com` calling `http://127.0.0.1:8765` crosses from a public website into the user's machine. Browsers handle this specially:

| Rule | What it means here | Status in this project |
|---|---|---|
| **CORS** | The bridge must answer with the page's origin | Handled with `--origins` |
| **Mixed content** | An HTTPS page calling `http://` is normally blocked, but Chrome, Edge and Firefox treat `127.0.0.1` as trustworthy and allow it | Expected to work; **not yet verified from a hosted app** |
| **Local Network Access** (Chrome/Edge) | Recent Chromium versions ask the user for permission the first time a public site reaches local devices or the loopback address. The site must be HTTPS. The bridge also sends the older `Access-Control-Allow-Private-Network` preflight header | **Not yet verified.** Expect a one-time permission prompt; administrators can pre-allow the site with Chrome enterprise policy |
| Plain-HTTP site on the LAN (e.g. `http://192.168.1.20:4000`) | Likely blocked from reaching local devices | Host the app on **HTTPS**, or use `localhost` for demos |

**Before a real rollout**, test once from the actual hosted URL in the browser your users run, and note any permission prompt in your user instructions. See [Testing → Hosted-app check](TESTING.md#hosted-app-check).

---

## Distributing the token

Each PC's bridge has its own token in `scanner-bridge\token.txt`. Options:

| Approach | Effort | Notes |
|---|---|---|
| User pastes it once per app (what the demos do) | None | Fine for a pilot; stored in that app's `localStorage` |
| Use the **same token on every PC**: copy one `token.txt` to all PCs | Low | One value to configure in the app. Your app can deliver it to signed-in staff from its server |
| Pairing: the bridge shows a code, and the user approves the app | Needs development | Best user experience and per-app revocation; see below |

Keep `token.txt` out of source control (it's in `.gitignore`).

---

## Multiple PCs

- Each PC runs its own bridge. The browser always talks to **its own PC's** bridge at `127.0.0.1`, so there's nothing to route.
- The web app needs **no** per-PC configuration beyond the token.
- For 2–10 PCs, copy the folder and add the startup shortcut. For more, package the bridge as a single `.exe` with PyInstaller and deploy it with your usual software-distribution tool.

---

## Production hardening

This is a proof of concept. Before production, consider:

- **Packaging:** a single `.exe` (PyInstaller), code-signed, started at user login. A Windows *service* isn't recommended, because scanning through WIA and TWAIN generally needs the interactive user session.
- **Pairing and per-app tokens** in place of one shared token, so one app can be revoked without the others.
- **Push delivery (webhook):** have the bridge upload finished auto-scans straight to the app's server. Then nothing is lost if no browser tab is open, at the cost of the bridge needing server credentials.
- **Logging:** write the bridge's logs to a rotating file for support.
- **Updates:** version the bridge API (`/health` could report a version) so apps can detect outdated bridges.
- **The demo apps** have no login and store files on local disk. Use your real app's backend and storage.
