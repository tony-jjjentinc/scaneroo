// scanner-integration.js - ALL the scanner code this Expense Claims app needs.
// The rest of the app only sees "here are some page images (Blobs)".
import { ScanBridge } from "/sdk/scan-bridge-client.js";

const SETTINGS = { dpi: 200, color: "color", duplex: false };

function savedToken() {
  try { return localStorage.getItem("scannerToken") || ""; } catch { return ""; }
}

// 1. Connect to the bridge running on this PC (token comes from scanner-bridge/token.txt).
export const bridge = new ScanBridge({ token: savedToken() });

export function setToken(token) {
  bridge.setToken(token);
  try { localStorage.setItem("scannerToken", bridge.token); } catch {}
}

// 2. "Scan receipt" button: scan whatever is in the feeder right now.
export async function scanReceipt() {
  const scan = await bridge.scan(SETTINGS);
  return scan.pages; // Blob[] - one image per page
}

// 3. "Auto-attach" toggle: every time paper is fed into the scanner, attach the pages.
let watcher = null;

export function startAutoAttach({ onPages, onStatus, onError }) {
  watcher = bridge.watch({
    settings: SETTINGS,
    onScan: (scan) => onPages(scan.pages),
    onStatus,
    onError,
  });
}

export async function stopAutoAttach() {
  await watcher?.stop();
  watcher = null;
}
