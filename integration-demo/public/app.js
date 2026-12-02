// Expense Claims app logic. Scanner access lives entirely in scanner-integration.js.
import { bridge, setToken, scanReceipt, startAutoAttach, stopAutoAttach } from "./scanner-integration.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
};

/** Receipts attached to the claim being filled in: [{ blob, url }] */
let receipts = [];

// ---------------------------------------------------------------- feedback

let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3500);
}

function scanStatus(text, kind = "") {
  $("scanStatus").textContent = text;
  $("scanStatus").className = `status ${kind}`;
}

function scannerError(e) {
  if (e.code === "unauthorized") {
    $("settings").open = true;
    $("token").focus();
    scanStatus("The scanner bridge rejected the token. Paste it under “Scanner connection”.", "err");
  } else {
    scanStatus(e.message, "err");
  }
}

// ---------------------------------------------------------------- receipts

function attach(blobs) {
  const added = blobs.map((blob) => ({ blob, url: URL.createObjectURL(blob), isNew: true }));
  receipts.forEach((r) => (r.isNew = false));
  receipts.push(...added);
  renderReceipts();
  $("formError").textContent = "";
  return added.length;
}

function renderReceipts() {
  $("noReceipts").hidden = receipts.length > 0;
  $("receiptList").replaceChildren(
    ...receipts.map((r, i) => {
      const remove = el("button", { type: "button", className: "remove", textContent: "✕", title: "Remove receipt" });
      remove.setAttribute("aria-label", `Remove receipt ${i + 1}`);
      remove.onclick = () => {
        URL.revokeObjectURL(r.url);
        receipts.splice(i, 1);
        renderReceipts();
      };
      const link = el("a", { href: r.url, target: "_blank", title: "Open full size" },
        el("img", { src: r.url, alt: `Receipt ${i + 1}` }));
      return el("li", { className: r.isNew ? "new" : "" }, link, remove);
    }),
  );
}

$("scanBtn").addEventListener("click", async () => {
  const btn = $("scanBtn");
  btn.disabled = true;
  scanStatus("Scanning… make sure the receipt is in the feeder.", "busy");
  try {
    const n = attach(await scanReceipt());
    scanStatus(`Attached ${n} page${n === 1 ? "" : "s"} from the scanner.`);
  } catch (e) {
    scannerError(e);
  } finally {
    btn.disabled = false;
  }
});

const STATUS_TEXT = {
  "waiting for paper": "Waiting for paper… feed a receipt into the scanner.",
  scanning: "Scanning…",
};

$("autoAttach").addEventListener("change", async (e) => {
  if (!e.target.checked) {
    await stopAutoAttach();
    return scanStatus("");
  }
  scanStatus(STATUS_TEXT["waiting for paper"]);
  startAutoAttach({
    onPages: (pages) => {
      const n = attach(pages);
      toast(`Receipt scanned and attached (${n} page${n === 1 ? "" : "s"})`);
    },
    onStatus: (s) => scanStatus(STATUS_TEXT[s.status] ?? s.status,
      s.status === "scanning" ? "busy" : /^(error|unsupported)/.test(s.status) ? "err" : ""),
    onError: (err) => {
      scannerError(err);
      if (err.code === "unauthorized") e.target.checked = false;
    },
  });
});

$("simulateBtn").addEventListener("click", async () => {
  try {
    await bridge.simulatePaperLoad();
    if (!$("autoAttach").checked) scanStatus("Paper loaded (simulated). Click “Scan receipt” or turn on auto-attach.");
  } catch (e) {
    scannerError(e);
  }
});

// ---------------------------------------------------------------- claims

const blobToBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",", 2)[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

$("claimForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("formError");
  const employee = $("employee").value.trim();
  const amount = Number($("amount").value);
  if (!employee) return (err.textContent = "Enter the employee name.");
  if (!(amount > 0)) return (err.textContent = "Enter an amount greater than 0.");
  if (!receipts.length) return (err.textContent = "Attach at least one scanned receipt.");
  err.textContent = "";

  const btn = $("submitBtn");
  btn.disabled = true;
  btn.textContent = "Submitting…";
  try {
    const body = {
      employee,
      amount,
      category: $("category").value,
      description: $("description").value.trim(),
      receipts: await Promise.all(receipts.map(async (r) => ({ mime: r.blob.type, data: await blobToBase64(r.blob) }))),
    };
    const res = await fetch("/api/claims", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    receipts.forEach((r) => URL.revokeObjectURL(r.url));
    receipts = [];
    renderReceipts();
    $("claimForm").reset();
    scanStatus($("autoAttach").checked ? STATUS_TEXT["waiting for paper"] : "");
    toast("Claim submitted");
    loadClaims();
  } catch (e2) {
    err.textContent = `Could not submit: ${e2.message}`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Submit claim";
  }
});

async function loadClaims() {
  const claims = await (await fetch("/api/claims")).json();
  $("claimCount").textContent = claims.length ? `(${claims.length})` : "";
  $("noClaims").hidden = claims.length > 0;
  $("claims").replaceChildren(
    ...claims.map((c) => {
      const del = el("button", { className: "link-btn", textContent: "Delete" });
      del.onclick = async () => {
        if (del.dataset.armed) {
          await fetch(`/api/claims/${c.id}`, { method: "DELETE" });
          return loadClaims();
        }
        del.dataset.armed = "1";
        del.textContent = "Click again to delete";
        setTimeout(() => { delete del.dataset.armed; del.textContent = "Delete"; }, 3000);
      };
      return el(
        "li",
        { className: "claim" },
        el("div", { className: "claim-head" },
          el("strong", { textContent: c.employee }),
          el("span", { className: "claim-amount", textContent: c.amount.toFixed(2) })),
        el("div", { className: "claim-meta", textContent: `${c.category} · ${new Date(c.submittedAt).toLocaleString()} · ${c.receipts.length} receipt image${c.receipts.length === 1 ? "" : "s"}` }),
        c.description ? el("p", { className: "claim-desc", textContent: c.description }) : "",
        el("div", { className: "claim-thumbs" },
          ...c.receipts.map((r, i) => el("a", { href: r.url, target: "_blank" }, el("img", { src: r.url, alt: `Receipt ${i + 1}`, loading: "lazy" })))),
        del,
      );
    }),
  );
}

// ---------------------------------------------------------------- scanner status + setup

async function checkScanner() {
  const s = await bridge.status();
  const chip = $("scannerChip");
  if (!s.running) {
    chip.textContent = "Scanner: bridge not running";
    chip.className = "chip err";
  } else if (!s.originAllowed) {
    chip.textContent = `Scanner: bridge does not allow ${location.origin}`;
    chip.className = "chip err";
  } else {
    chip.textContent = s.backend === "mock" ? "Scanner: connected (mock)" : "Scanner: connected";
    chip.className = "chip ok";
  }
  $("simulateBtn").hidden = s.backend !== "mock";
  if (!$("autoAttach").checked) $("scanBtn").disabled = !(s.running && s.originAllowed);
}

$("token").value = bridge.token;
$("token").addEventListener("input", (e) => setToken(e.target.value));
if (!bridge.token) $("settings").open = true;

fetch("scanner-integration.js")
  .then((r) => r.text())
  .then((src) => ($("integrationSource").textContent = src.trim()))
  .catch(() => ($("integrationSource").textContent = "(could not load source)"));

renderReceipts();
loadClaims();
checkScanner();
setInterval(checkScanner, 5000);
