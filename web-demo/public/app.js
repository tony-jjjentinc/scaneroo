// The same client any other web app uses to talk to the scanner bridge (see docs/INTEGRATION.md).
import { ScanBridge } from "/sdk/scan-bridge-client.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
};

const store = {
  get: (k, d = "") => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

const state = {
  docs: [],
  selectedId: null,
  fresh: null, // id of a just-received document (highlighted once)
  backend: null,
  watcher: null, // auto-scan watcher from bridge.watch()
  lightbox: null, // { docId, index }
};

const bridge = new ScanBridge();
const token = () => $("token").value.trim();
const settings = () => ({ dpi: +$("dpi").value, color: $("color").value, duplex: $("duplex").checked });
const selectedDoc = () => state.docs.find((d) => d.id === state.selectedId);

// ---------------------------------------------------------------- toasts

function toast(msg, kind = "") {
  const t = el("div", { className: `toast ${kind}`, textContent: msg });
  $("toasts").append(t);
  setTimeout(() => t.remove(), kind === "err" ? 7000 : 4000);
}

function bridgeError(e) {
  if (e.code === "unauthorized") {
    $("conn").open = true;
    $("token").focus();
    toast("The bridge token is missing or wrong. Paste it from scanner-bridge/token.txt.", "err");
  } else {
    toast(e.message, "err");
  }
}

// ---------------------------------------------------------------- web app API

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {},
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = `Request failed (HTTP ${res.status})`;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return res.status === 204 ? null : res.json();
}

async function loadDocs() {
  state.docs = await api("GET", "/api/documents");
  if (!selectedDoc()) state.selectedId = state.docs[0]?.id ?? null;
  render();
}

/** Save a ScanResult from the bridge as a new document in this web app. */
async function saveScan(scan) {
  const fd = scan.toFormData("pages");
  fd.append("dpi", scan.dpi);
  fd.append("source", scan.source);
  const doc = await api("POST", "/api/documents", fd);
  state.docs = state.docs.filter((d) => d.id !== doc.id);
  state.docs.unshift(doc);
  state.selectedId = doc.id;
  state.fresh = doc.id;
  render();
  toast(`New document received: ${doc.pages.length} page${doc.pages.length === 1 ? "" : "s"}`, "ok");
}

async function patchDoc(doc, body) {
  try {
    const updated = await api("PATCH", `/api/documents/${doc.id}`, body);
    state.docs = state.docs.map((d) => (d.id === updated.id ? updated : d));
    render();
  } catch (e) {
    toast(e.message, "err");
    await loadDocs();
  }
}

const pagesBody = (pages) => ({ pages: pages.map(({ id, rotation }) => ({ id, rotation })) });

function updatePages(doc, mutate) {
  const pages = doc.pages.map((p) => ({ ...p }));
  mutate(pages);
  // optimistic: show the change immediately, then persist
  doc.pages = pages;
  render();
  return patchDoc(doc, pagesBody(pages));
}

async function reorderDocs(ids) {
  const byId = new Map(state.docs.map((d) => [d.id, d]));
  state.docs = ids.map((id) => byId.get(id));
  render();
  try {
    await api("PUT", "/api/documents/order", { ids });
  } catch (e) {
    toast(e.message, "err");
    await loadDocs();
  }
}

async function deleteDoc(doc) {
  const idx = state.docs.indexOf(doc);
  try {
    await api("DELETE", `/api/documents/${doc.id}`);
  } catch (e) {
    return toast(e.message, "err");
  }
  state.docs = state.docs.filter((d) => d.id !== doc.id);
  state.selectedId = (state.docs[idx] || state.docs[idx - 1])?.id ?? null;
  render();
  toast(`Deleted "${doc.name}"`);
}

// ---------------------------------------------------------------- small UI helpers

/** Two-step delete: first click arms the button, second click (within 3 s) confirms. */
function confirmClick(btn, armedLabel, action) {
  const label = btn.textContent;
  let timer = null;
  const reset = () => {
    clearTimeout(timer);
    btn.classList.remove("armed");
    btn.textContent = label;
  };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (btn.classList.contains("armed")) {
      reset();
      action();
      return;
    }
    btn.classList.add("armed");
    btn.textContent = armedLabel;
    timer = setTimeout(reset, 3000);
  });
}

/** Drag-and-drop reordering for a list whose children carry data-id. */
function sortable(list, onReorder) {
  let dragged = null;
  let before = "";
  list.addEventListener("dragstart", (e) => {
    const item = e.target.closest?.("[data-id]");
    if (!item || item.parentNode !== list) return;
    dragged = item;
    before = [...list.children].map((c) => c.dataset.id).join();
    item.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", item.dataset.id);
  });
  list.addEventListener("dragover", (e) => {
    if (!dragged) return;
    e.preventDefault();
    const over = e.target.closest?.("[data-id]");
    if (!over || over === dragged || over.parentNode !== list) return;
    const items = [...list.children];
    if (items.indexOf(dragged) < items.indexOf(over)) over.after(dragged);
    else over.before(dragged);
  });
  list.addEventListener("drop", (e) => e.preventDefault());
  list.addEventListener("dragend", () => {
    if (!dragged) return;
    dragged.classList.remove("dragging");
    dragged = null;
    const ids = [...list.children].map((c) => c.dataset.id);
    if (ids.join() !== before) onReorder(ids);
  });
}

function thumbImg(page, alt) {
  const img = el("img", { src: page.url, alt, loading: "lazy", draggable: false });
  img.style.setProperty("--rot", `${page.rotation}deg`);
  return el("div", { className: "thumb" }, img);
}

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const fmtDate = (iso) => new Date(iso).toLocaleString();

// ---------------------------------------------------------------- rendering

function render() {
  renderList();
  renderViewer();
  if (state.lightbox) renderLightbox();
}

function renderList() {
  const list = $("docs");
  $("docCount").textContent = state.docs.length ? `(${state.docs.length})` : "";
  $("docsEmpty").hidden = state.docs.length > 0;
  list.replaceChildren(
    ...state.docs.map((doc, i) => {
      const up = el("button", { className: "btn icon", textContent: "▲", title: "Move up", disabled: i === 0 });
      const down = el("button", { className: "btn icon", textContent: "▼", title: "Move down", disabled: i === state.docs.length - 1 });
      const move = (delta) => (e) => {
        e.stopPropagation();
        const ids = state.docs.map((d) => d.id);
        [ids[i], ids[i + delta]] = [ids[i + delta], ids[i]];
        reorderDocs(ids);
      };
      up.onclick = move(-1);
      down.onclick = move(1);

      const li = el(
        "li",
        {
          className: `doc${doc.id === state.selectedId ? " selected" : ""}${doc.id === state.fresh ? " fresh" : ""}`,
          draggable: true,
          tabIndex: 0,
          title: "Drag to reorder",
        },
        thumbImg(doc.pages[0], ""),
        el(
          "div",
          { className: "doc-info" },
          el("div", { className: "name", textContent: doc.name }),
          el("div", {
            className: "meta",
            textContent: `${plural(doc.pages.length, "page")} · ${fmtDate(doc.createdAt)}${doc.source === "auto" ? " · auto" : ""}`,
          }),
        ),
        el("div", { className: "moves" }, up, down),
      );
      li.dataset.id = doc.id;
      const select = () => {
        state.selectedId = doc.id;
        render();
      };
      li.addEventListener("click", select);
      li.addEventListener("keydown", (e) => e.key === "Enter" && select());
      return li;
    }),
  );
  state.fresh = null;
}

function renderViewer() {
  const doc = selectedDoc();
  $("viewerEmpty").hidden = !!doc;
  $("viewerDoc").hidden = !doc;
  $("viewerEmpty").textContent = state.docs.length ? "Select a document to preview it." : "Scanned documents will appear here.";
  if (!doc) return;

  if (document.activeElement !== $("docName")) $("docName").value = doc.name;
  $("docName").dataset.id = doc.id;
  $("docMeta").textContent =
    `${plural(doc.pages.length, "page")} · ${doc.dpi} dpi · scanned ${fmtDate(doc.createdAt)}` +
    (doc.source === "auto" ? " (auto-scan)" : "");
  $("exportPdf").href = `/api/documents/${doc.id}/export.pdf`;
  $("exportZip").href = `/api/documents/${doc.id}/export.zip`;

  const only = doc.pages.length === 1;
  $("pages").replaceChildren(
    ...doc.pages.map((page, i) => {
      const tool = (text, title, fn, disabled = false) => {
        const b = el("button", { className: "btn icon", textContent: text, title, disabled });
        b.setAttribute("aria-label", title);
        if (fn) b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
        return b;
      };
      const rotate = (delta) => () => updatePages(doc, (ps) => { ps[i].rotation = (ps[i].rotation + delta + 360) % 360; });
      const move = (delta) => () => updatePages(doc, (ps) => { [ps[i], ps[i + delta]] = [ps[i + delta], ps[i]]; });
      const download = el("a", {
        className: "btn icon", textContent: "⤓", title: "Download page",
        href: `/api/documents/${doc.id}/pages/${page.id}/download`,
      });
      download.setAttribute("aria-label", "Download page");
      const del = tool("✕", only ? "Only page - delete the document instead" : "Delete page", null, only);
      if (!only) confirmClick(del, "Delete?", () => updatePages(doc, (ps) => ps.splice(i, 1)));

      const thumb = thumbImg(page, `Page ${i + 1}`);
      thumb.append(el("span", { className: "page-no", textContent: `${i + 1}` }));
      thumb.addEventListener("click", () => openLightbox(doc.id, i));

      const li = el(
        "li",
        { className: "page", draggable: true },
        thumb,
        el(
          "div",
          { className: "page-tools" },
          tool("◀", "Move earlier", move(-1), i === 0),
          tool("▶", "Move later", move(1), i === doc.pages.length - 1),
          tool("⟲", "Rotate left", rotate(-90)),
          tool("⟳", "Rotate right", rotate(90)),
          download,
          del,
        ),
      );
      li.dataset.id = page.id;
      return li;
    }),
  );
}

// ---------------------------------------------------------------- lightbox

function openLightbox(docId, index) {
  state.lightbox = { docId, index };
  $("lightbox").hidden = false;
  renderLightbox();
}

function closeLightbox() {
  state.lightbox = null;
  $("lightbox").hidden = true;
}

function renderLightbox() {
  const doc = state.docs.find((d) => d.id === state.lightbox.docId);
  if (!doc) return closeLightbox();
  const i = Math.min(state.lightbox.index, doc.pages.length - 1);
  state.lightbox.index = i;
  const page = doc.pages[i];
  const img = $("lbImg");
  if (img.getAttribute("src") !== page.url) img.src = page.url;
  img.alt = `${doc.name}, page ${i + 1}`;
  img.style.setProperty("--rot", `${page.rotation}deg`);
  $("lbTitle").textContent = `${doc.name} — page ${i + 1} of ${doc.pages.length}`;
  $("lbDownload").href = `/api/documents/${doc.id}/pages/${page.id}/download`;
  $("lightbox").querySelector(".prev").disabled = i === 0;
  $("lightbox").querySelector(".next").disabled = i === doc.pages.length - 1;
}

function lightboxAction(action) {
  const lb = state.lightbox;
  if (!lb) return;
  const doc = state.docs.find((d) => d.id === lb.docId);
  if (action === "close") return closeLightbox();
  if (action === "prev" && lb.index > 0) lb.index--;
  if (action === "next" && lb.index < doc.pages.length - 1) lb.index++;
  if (action === "rotl" || action === "rotr") {
    const delta = action === "rotl" ? -90 : 90;
    return updatePages(doc, (ps) => { ps[lb.index].rotation = (ps[lb.index].rotation + delta + 360) % 360; });
  }
  renderLightbox();
}

$("lightbox").addEventListener("click", (e) => {
  const action = e.target.closest("[data-lb]")?.dataset.lb;
  if (action) lightboxAction(action);
  else if (e.target === $("lightbox") || e.target.classList.contains("lb-stage")) closeLightbox();
});
document.addEventListener("keydown", (e) => {
  if (!state.lightbox) return;
  const map = { Escape: "close", ArrowLeft: "prev", ArrowRight: "next" };
  if (map[e.key]) {
    e.preventDefault();
    lightboxAction(map[e.key]);
  }
});

// ---------------------------------------------------------------- scanning

async function scanNow() {
  if (!token()) return bridgeError({ code: "unauthorized" });
  const btn = $("scanBtn");
  btn.disabled = true;
  btn.textContent = "Scanning…";
  try {
    await saveScan(await bridge.scan(settings()));
  } catch (e) {
    bridgeError(e);
  } finally {
    btn.disabled = false;
    btn.textContent = "Scan now";
  }
}

function showAutoStatus(text, kind = "") {
  $("autoStatus").textContent = text;
  $("autoStatus").className = `muted ${kind}`;
}

const AUTO_LABELS = {
  off: "",
  "waiting for paper": "Waiting for paper… load the feeder to scan",
  scanning: "Scanning…",
};

/** Auto-scan: the bridge scans whenever paper is loaded; bridge.watch() hands us each scan. */
async function setAutoUi(on) {
  $("autoToggle").checked = on;
  store.set("autoScan", on ? "1" : "0");
  const old = state.watcher;
  state.watcher = null;
  if (old) await old.stop();
  if (!on) return showAutoStatus("");
  if (!token()) {
    bridgeError({ code: "unauthorized" });
    return setAutoUi(false);
  }
  showAutoStatus(AUTO_LABELS["waiting for paper"]);
  state.watcher = bridge.watch({
    settings: settings(),
    onScan: (scan) => saveScan(scan), // throwing here makes the bridge re-deliver the scan
    onStatus: (s) => {
      const kind = s.status === "scanning" ? "scanning" : /^(error|unsupported)/.test(s.status) ? "err" : "";
      showAutoStatus(AUTO_LABELS[s.status] ?? s.status, kind);
    },
    onError: (e) => {
      bridgeError(e);
      if (e.code === "unauthorized") setAutoUi(false);
    },
  });
}

// ---------------------------------------------------------------- bridge status

async function checkBridge() {
  const s = await bridge.status();
  const pill = $("bridge");
  state.backend = s.running ? s.backend : null;
  if (!s.running) {
    pill.textContent = "Scanner bridge not running";
    pill.className = "pill err";
  } else if (!s.originAllowed) {
    pill.textContent = `Bridge running, but it doesn't allow ${location.origin}`;
    pill.className = "pill warn";
  } else {
    pill.textContent = s.backend === "mock" ? "Scanner bridge connected (mock scanner)" : "Scanner bridge connected";
    pill.className = "pill ok";
  }
  $("mockFeedBtn").hidden = s.backend !== "mock";
  $("scanBtn").disabled = !s.running || !s.originAllowed || $("scanBtn").textContent !== "Scan now";
}

// ---------------------------------------------------------------- wiring

$("token").value = store.get("scanToken");
bridge.setToken(token());
$("token").addEventListener("input", () => {
  store.set("scanToken", token());
  bridge.setToken(token());
});
if (!token()) $("conn").open = true;

for (const id of ["dpi", "color", "duplex"]) {
  const saved = store.get(`opt-${id}`, null);
  if (saved !== null) id === "duplex" ? ($(id).checked = saved === "1") : ($(id).value = saved);
  $(id).addEventListener("change", () => {
    store.set(`opt-${id}`, id === "duplex" ? ($(id).checked ? "1" : "0") : $(id).value);
    state.watcher?.updateSettings(settings()).catch(bridgeError);
  });
}

$("scanBtn").addEventListener("click", scanNow);
$("autoToggle").addEventListener("change", (e) => setAutoUi(e.target.checked));
$("mockFeedBtn").addEventListener("click", async () => {
  try {
    await bridge.simulatePaperLoad();
    toast(state.watcher ? "Paper loaded (simulated) - auto-scan will start" : "Paper loaded (simulated). Turn on Auto-scan or press Scan now.");
  } catch (e) {
    bridgeError(e);
  }
});

$("docName").addEventListener("change", () => {
  const doc = state.docs.find((d) => d.id === $("docName").dataset.id);
  const name = $("docName").value.trim();
  if (doc && name && name !== doc.name) patchDoc(doc, { name });
  else if (doc) $("docName").value = doc.name;
});
$("docName").addEventListener("keydown", (e) => e.key === "Enter" && e.target.blur());

confirmClick($("deleteDoc"), "Click again to delete", () => {
  const doc = selectedDoc();
  if (doc) deleteDoc(doc);
});

sortable($("docs"), reorderDocs);
sortable($("pages"), (ids) => {
  const doc = selectedDoc();
  if (!doc) return;
  const byId = new Map(doc.pages.map((p) => [p.id, p]));
  updatePages(doc, (ps) => ps.splice(0, ps.length, ...ids.map((id) => ({ ...byId.get(id) }))));
});

checkBridge();
setInterval(checkBridge, 5000);
loadDocs().catch((e) => toast(e.message, "err"));
if (store.get("autoScan") === "1" && token()) setAutoUi(true);
