# sdk: `scan-bridge-client.js`

The browser client for the scanner bridge. It's **one ES module file with no dependencies and no build step**. Copy it into any web app.

```js
import { ScanBridge } from "./scan-bridge-client.js";

const bridge = new ScanBridge({ token });          // token from scanner-bridge\token.txt

// Scan button
const scan = await bridge.scan({ dpi: 200 });      // scan.pages: Blob[]

// Scan whenever paper is fed
const watcher = bridge.watch({ onScan: (scan) => upload(scan.toFormData()) });
```

Both demo apps use this file: they serve it at `/sdk/scan-bridge-client.js` straight from this folder.

- Step-by-step guide and full reference: [docs/INTEGRATION.md](../docs/INTEGRATION.md)
- Underlying HTTP API: [scanner-bridge/README.md](../scanner-bridge/README.md#http-api)
- Real usage: [`integration-demo/public/scanner-integration.js`](../integration-demo/public/scanner-integration.js) (minimal) and [`web-demo/public/app.js`](../web-demo/public/app.js) (full app)
