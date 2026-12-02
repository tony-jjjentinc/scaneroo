/**
 * scan-bridge-client.js — browser client for the DS-410 scanner bridge.
 *
 * Drop this single ES module into any web app (no build step, no dependencies).
 * The bridge runs on the user's PC at http://127.0.0.1:8765; this client talks to it
 * from the browser, so your web app can be hosted anywhere.
 *
 *   import { ScanBridge } from "./scan-bridge-client.js";
 *   const bridge = new ScanBridge({ token });
 *   const scan = await bridge.scan({ dpi: 200 });         // user loaded paper and clicked a button
 *   const watcher = bridge.watch({ onScan: async (scan) => upload(scan) });  // scan when paper is loaded
 *
 * Full reference: docs/INTEGRATION.md
 */

export const DEFAULT_BRIDGE_URL = "http://127.0.0.1:8765";

/**
 * Error thrown by every ScanBridge call. `code` is one of:
 *   "unreachable"  bridge not running / blocked by the browser
 *   "unauthorized" missing or wrong token (HTTP 401)
 *   "busy"         another scan is in progress (HTTP 409)
 *   "bad_request"  invalid settings (HTTP 400)
 *   "scan_failed"  the scanner/driver reported an error (HTTP 500)
 *   "http"         any other HTTP error
 */
export class ScanBridgeError extends Error {
  constructor(message, { status = 0, code = "http" } = {}) {
    super(message);
    this.name = "ScanBridgeError";
    this.status = status;
    this.code = code;
  }
}

const CODES = { 401: "unauthorized", 409: "busy", 400: "bad_request", 500: "scan_failed" };

function base64ToBlob(b64, mime) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/**
 * A finished scan.
 * @typedef {Object} ScanResult
 * @property {string|null} id        auto-scan result id (null for manual scans)
 * @property {"manual"|"auto"} source
 * @property {string} mime           "image/jpeg" (color/gray) or "image/png" (black & white)
 * @property {number} dpi
 * @property {Blob[]} pages          one image per page, in feed order
 * @property {string} createdAt      ISO-ish timestamp
 * @property {(field?: string, form?: FormData) => FormData} toFormData  pages as multipart files
 */
function toScanResult(payload, source) {
  const ext = payload.mime === "image/png" ? "png" : "jpg";
  const pages = payload.pages.map((b64) => base64ToBlob(b64, payload.mime));
  return {
    id: payload.id ?? null,
    source,
    mime: payload.mime,
    dpi: payload.dpi,
    pages,
    createdAt: payload.createdAt ?? new Date().toISOString(),
    toFormData(field = "pages", form = new FormData()) {
      pages.forEach((blob, i) => form.append(field, blob, `page-${i + 1}.${ext}`));
      return form;
    },
  };
}

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });

export class ScanBridge {
  /**
   * @param {{url?: string, token?: string}} [options]
   *   url   - bridge address (default http://127.0.0.1:8765)
   *   token - from scanner-bridge/token.txt on the scanner PC
   */
  constructor({ url = DEFAULT_BRIDGE_URL, token = "" } = {}) {
    this.url = url.replace(/\/+$/, "");
    this.token = token;
  }

  setToken(token) {
    this.token = (token || "").trim();
  }

  async #request(method, path, body, { signal } = {}) {
    let res;
    try {
      res = await fetch(this.url + path, {
        method,
        signal,
        cache: "no-store",
        headers: { "X-Scan-Token": this.token, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      if (e.name === "AbortError") throw e;
      throw new ScanBridgeError(
        "Could not reach the scanner bridge. Is it running on this PC, and does it allow this site's address?",
        { code: "unreachable" },
      );
    }
    if (!res.ok) {
      let message = `Scanner bridge error (HTTP ${res.status})`;
      try { message = (await res.json()).error || message; } catch {}
      throw new ScanBridgeError(message, { status: res.status, code: CODES[res.status] || "http" });
    }
    return res;
  }

  /**
   * Is the bridge running, and does it accept requests from this page's origin?
   * Never throws. Does not need the token.
   * @returns {Promise<{running: boolean, originAllowed?: boolean, backend?: string}>}
   */
  async status() {
    try {
      const res = await fetch(`${this.url}/health`, { cache: "no-store" });
      if (!res.ok) return { running: false };
      const h = await res.json();
      return { running: true, originAllowed: !!h.originAllowed, backend: h.backend };
    } catch {
      return { running: false };
    }
  }

  /**
   * Scan everything in the feeder now.
   * @param {{dpi?: number, color?: "color"|"gray"|"bw", duplex?: boolean}} [settings]
   * @returns {Promise<ScanResult>}
   */
  async scan({ dpi = 200, color = "color", duplex = false } = {}) {
    const res = await this.#request("POST", "/scan", { format: "pages", dpi, color, duplex });
    return toScanResult(await res.json(), "manual");
  }

  /** @returns {Promise<{enabled: boolean, status: string, queued: number, settings: object}>} */
  async getAutoScan() {
    return (await this.#request("GET", "/auto")).json();
  }

  /** Turn auto-scan (scan as soon as paper is loaded) on or off. */
  async setAutoScan(enabled, settings) {
    return (await this.#request("POST", "/auto", settings ? { enabled, settings } : { enabled })).json();
  }

  /**
   * Wait up to `wait` seconds for the next finished auto-scan.
   * The result stays queued on the bridge until you call ackAutoScan(result.id).
   * @returns {Promise<ScanResult|null>} null if nothing arrived in time
   */
  async nextAutoScan({ wait = 25, signal } = {}) {
    const res = await this.#request("GET", `/auto/next?wait=${wait}`, null, { signal });
    return res.status === 204 ? null : toScanResult(await res.json(), "auto");
  }

  /** Confirm an auto-scan was saved, so the bridge does not deliver it again. */
  async ackAutoScan(id) {
    await this.#request("DELETE", `/auto/results/${encodeURIComponent(id)}`);
  }

  /** Mock bridge only (`--backend mock`): pretend paper was loaded into the feeder. */
  async simulatePaperLoad() {
    await this.#request("POST", "/mock/feed", {});
  }

  /**
   * Turn on auto-scan and deliver every scan to `onScan` until stopped.
   * A scan is acknowledged only after `onScan` resolves; if it throws, the scan is
   * delivered again a few seconds later (so nothing is lost if your upload fails).
   *
   * @param {Object} options
   * @param {{dpi?: number, color?: string, duplex?: boolean}} [options.settings]
   * @param {(scan: ScanResult) => (void|Promise<void>)} options.onScan
   * @param {(state: {enabled: boolean, status: string, queued: number}) => void} [options.onStatus]
   *        called about every 1.5 s; status is "waiting for paper", "scanning", "error: …" or "unsupported: …"
   * @param {(err: Error) => void} [options.onError]
   * @returns {{stop: () => Promise<void>, updateSettings: (s: object) => Promise<void>}}
   */
  watch({ settings = {}, onScan, onStatus = () => {}, onError = () => {} }) {
    if (typeof onScan !== "function") throw new TypeError("watch() needs an onScan callback");
    const ctrl = new AbortController();
    const { signal } = ctrl;
    let current = { dpi: 200, color: "color", duplex: false, ...settings };

    const collect = async () => {
      while (!signal.aborted) {
        let scan = null;
        try {
          scan = await this.nextAutoScan({ wait: 25, signal });
          if (!scan) continue;
          await onScan(scan);
          await this.ackAutoScan(scan.id);
        } catch (e) {
          if (signal.aborted) return;
          onError(e);
          if (e.code === "unauthorized") return ctrl.abort();
          await sleep(3000, signal);
        }
      }
    };

    const poll = async () => {
      while (!signal.aborted) {
        try {
          const state = await this.getAutoScan();
          if (signal.aborted) return;
          if (!state.enabled) await this.setAutoScan(true, current); // bridge restarted: re-arm
          else onStatus(state);
        } catch (e) {
          if (signal.aborted) return;
          onStatus({ enabled: false, status: e.code === "unauthorized" ? "error: wrong bridge token" : "error: bridge not reachable", queued: 0 });
          if (e.code === "unauthorized") return;
        }
        await sleep(1500, signal);
      }
    };

    this.setAutoScan(true, current)
      .then(() => { collect(); poll(); })
      .catch((e) => { onError(e); ctrl.abort(); });

    return {
      stop: async () => {
        ctrl.abort();
        try { await this.setAutoScan(false); } catch {}
      },
      updateSettings: async (s) => {
        current = { ...current, ...s };
        await this.setAutoScan(true, current);
      },
    };
  }
}
