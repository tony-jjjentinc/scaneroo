# integration-demo: Expense Claims app (port 4000)

A **separate, fictional web app** that shows the bridge can serve *any* web app, not just the Document app. Employees fill in an expense claim and attach receipts straight from the scanner.

What it demonstrates:

| Point | How |
|---|---|
| A different app on a different origin can use the same bridge | Runs on `http://localhost:4000`; the bridge allows it through `--origins` (included by default) |
| Integration is small | All scanner code is in [`public/scanner-integration.js`](public/scanner-integration.js), about 40 lines, and the page shows it live |
| Both trigger styles | **Scan receipt** button, and **Auto-attach when paper is fed** |
| The app's backend needs nothing scanner-specific | `server.js` is plain Node.js with **no dependencies**; it just receives images with the form |

## Run
```bat
start-integration.bat     REM http://localhost:4000 (no npm install needed)
```
Then open *Scanner connection* and paste the token from `scanner-bridge\token.txt`.

## Files

| File | Purpose |
|---|---|
| `public/scanner-integration.js` | **The whole integration**: connect, scan, auto-attach |
| `public/app.js` | Form, receipt thumbnails, submit, claim list; only sees `Blob`s |
| `public/index.html`, `app.css` | UI |
| `server.js` | Stores claims and receipt images, serves the page and the shared SDK |
| `data/` | Created at runtime: `claims.json` and `receipts/<claim id>/`. Delete it to reset |

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/claims` | All claims, newest first, with receipt URLs |
| POST | `/api/claims` | JSON `{employee, amount, category, description, receipts: [{mime, data(base64)}]}`. At least one JPEG or PNG receipt required |
| DELETE | `/api/claims/:id` | Delete a claim and its images |

Follow the same steps for your own app: [docs/INTEGRATION.md](../docs/INTEGRATION.md).
