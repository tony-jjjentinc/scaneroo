// Drop-in browser client for the local scan bridge.
const BRIDGE = "http://127.0.0.1:8765";

export async function bridgeAvailable() {
  try {
    return (await fetch(`${BRIDGE}/health`)).ok;
  } catch {
    return false;
  }
}

/**
 * @param {string} token  token printed by bridge.py (store per-workstation in app settings)
 * @param {{format?: "pdf"|"jpeg"|"png", dpi?: number, color?: "color"|"gray"|"bw", duplex?: boolean}} opts
 * @returns {Promise<Blob[]>}  PDF -> [Blob]; images -> one Blob per page
 */
export async function scan(token, opts = {}) {
  const res = await fetch(`${BRIDGE}/scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Scan-Token": token },
    body: JSON.stringify({ format: "pdf", dpi: 300, color: "color", duplex: false, ...opts }),
  });
  if (!res.ok) throw new Error((await res.json()).error || `Scan failed (${res.status})`);
  const type = res.headers.get("Content-Type");
  if (type === "application/json") {
    const { mime, pages } = await res.json();
    return pages.map((b64) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: mime }));
  }
  return [await res.blob()];
}
