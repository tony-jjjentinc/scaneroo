"""Local scan bridge for the Epson DS-410 (Windows).

Backends (choose with --backend, default "auto"):
  wia    Windows Image Acquisition (built into Windows; needs the Epson driver)
  naps2  NAPS2 console app driving the Epson TWAIN driver (Epson Scan 2)
  mock   Generates fake pages - for testing the web app without a scanner
  auto   WIA first; if WIA fails and NAPS2 is installed, falls back to NAPS2/TWAIN

Endpoints (127.0.0.1 only). All except /health and OPTIONS need header X-Scan-Token:
  GET  /health            -> {"ok", "backend", "originAllowed"}
  GET  /devices           -> WIA scanners and NAPS2 path
  POST /scan              {"format": "pages"|"pdf"|"jpeg"|"png", "dpi", "color": "color"|"gray"|"bw", "duplex"}
                          pages -> JSON {"mime", "dpi", "pages": [base64...]}  (one image per page)
                          pdf   -> application/pdf; jpeg/png -> image, or JSON when several pages
  GET  /auto              -> auto-scan state {"enabled", "status", "queued", "settings"}
  POST /auto              {"enabled": bool, "settings": {"dpi", "color", "duplex"}}
  GET  /auto/next?wait=25 -> oldest finished auto-scan as {"id", "mime", "dpi", "pages", "createdAt"} or 204
  DELETE /auto/results/<id>  acknowledge (remove) a delivered auto-scan
  POST /mock/feed         mock backend only: pretend paper was loaded into the feeder

Auto-scan: the bridge polls the feeder's paper sensor and scans as soon as paper is loaded.
Results are queued until the web page collects them.
"""
import argparse
import base64
import io
import json
import os
import random
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from PIL import Image, ImageDraw, ImageFont

try:  # pywin32 is only needed for the WIA backend
    import pythoncom
    import win32com.client
except ImportError:
    pythoncom = None

HOST = "127.0.0.1"
HERE = os.path.dirname(os.path.abspath(__file__))
TOKEN_FILE = os.path.join(HERE, "token.txt")
# Web apps allowed to use the bridge: the two demo apps. Add your deployed app with --origins.
DEFAULT_ORIGINS = "http://localhost:3000,http://127.0.0.1:3000,http://localhost:4000,http://127.0.0.1:4000"

FORMAT_BMP = "{B96B3CAB-0728-11D3-9D7B-0000F81EF32E}"
FORMAT_PNG = "{B96B3CAF-0728-11D3-9D7B-0000F81EF32E}"
FORMAT_JPEG = "{B96B3CAE-0728-11D3-9D7B-0000F81EF32E}"
COLOR_INTENT = {"color": 1, "gray": 2, "bw": 4}
WIA_ERROR_PAPER_EMPTY = -2145320957  # 0x80210003
MAX_PAGES = 500  # safety stop if a driver never reports an empty feeder

# WIA property IDs
DOC_HANDLING_STATUS = 3087
DOC_HANDLING_SELECT = 3088
PAGES = 3096
FEED_READY = 0x01
FEEDER, DUPLEX = 0x01, 0x04


def log(msg):
    sys.stderr.write(f"[bridge] {msg}\n")
    sys.stderr.flush()


def load_token():
    if os.path.exists(TOKEN_FILE):
        return open(TOKEN_FILE).read().strip()
    t = secrets.token_urlsafe(24)
    with open(TOKEN_FILE, "w") as f:
        f.write(t)
    return t


# ---------------------------------------------------------------- WIA backend

def _hresult(e):
    """WIA errors come wrapped in DISP_E_EXCEPTION; the real code is excepinfo[5]."""
    info = getattr(e, "excepinfo", None)
    if info and len(info) > 5 and info[5]:
        return info[5]
    return e.hresult


def _com_msg(e):
    info = getattr(e, "excepinfo", None)
    if info and len(info) > 2 and info[2]:
        return f"{info[2].strip()} (0x{_hresult(e) & 0xFFFFFFFF:08X})"
    return str(e)


def _find_prop(objs, prop_id):
    for obj in objs:
        for p in obj.Properties:
            if p.PropertyID == prop_id:
                return p
    return None


def _set_prop(objs, prop_id, value, label):
    """Set a property on the first object (item, then device) that has it."""
    p = _find_prop(objs, prop_id)
    if p is None:
        log(f"  {label} ({prop_id}) not exposed by driver - skipped")
        return
    try:
        p.Value = value
    except Exception as e:
        log(f"  could not set {label} ({prop_id}) = {value}: {e}")


def _wia_devices():
    dm = win32com.client.Dispatch("WIA.DeviceManager")
    return [i for i in dm.DeviceInfos if i.Type == 1]  # 1 = scanner


def _feeder_item(dev):
    """WIA 2.0 drivers expose child items like 'Feeder'/'Flatbed'; prefer the feeder."""
    items = [dev.Items[i] for i in range(1, dev.Items.Count + 1)]
    if not items:
        raise RuntimeError("Scanner exposes no scan items")
    for it in items:
        try:
            if "feed" in str(it.Properties("Item Name").Value).lower():
                return it
        except Exception:
            pass
    return items[0]


# Drivers differ in what they accept, so try progressively simpler setups.
# fmt None = let the driver pick its default format.
WIA_ATTEMPTS = [
    dict(name="feeder+all-pages+dpi+bmp", feeder=True, pages=0, dpi=True, fmt=FORMAT_BMP),
    dict(name="feeder+1-page+dpi+bmp", feeder=True, pages=1, dpi=True, fmt=FORMAT_BMP),
    dict(name="feeder+1-page+bmp", feeder=True, pages=1, dpi=False, fmt=FORMAT_BMP),
    dict(name="feeder+1-page+png", feeder=True, pages=1, dpi=False, fmt=FORMAT_PNG),
    dict(name="feeder+1-page+jpeg", feeder=True, pages=1, dpi=False, fmt=FORMAT_JPEG),
    dict(name="feeder+1-page+default-format", feeder=True, pages=1, dpi=False, fmt=None),
    dict(name="driver-defaults", feeder=False, pages=None, dpi=False, fmt=None),
]
_wia_good_attempt = None  # remembered after the first successful scan


def _wia_transfer(item, fmt):
    img = item.Transfer(fmt) if fmt else item.Transfer()
    fd, path = tempfile.mkstemp(suffix=".img")
    os.close(fd)
    os.remove(path)  # WIA SaveFile fails if the file exists
    img.SaveFile(path)
    try:
        with Image.open(path) as im:
            return im.convert("RGB")
    finally:
        os.remove(path)


def _wia_feeder_has_paper(objs):
    p = _find_prop(objs, DOC_HANDLING_STATUS)
    if p is None:
        return None  # unknown - keep going until the driver says the feeder is empty
    try:
        return bool(p.Value & FEED_READY)
    except Exception:
        return None


def _wia_try(att, dpi, color, duplex):
    info = _wia_devices()[0]
    dev = info.Connect()  # fresh connection = clean properties for each attempt
    item = _feeder_item(dev)
    objs = (item, dev)
    if att["feeder"]:
        _set_prop(objs, DOC_HANDLING_SELECT, FEEDER | (DUPLEX if duplex else 0), "Document Handling Select")
    if att["pages"] is not None:
        _set_prop(objs, PAGES, att["pages"], "Pages")
    _set_prop((item,), 6146, COLOR_INTENT.get(color, 1), "Current Intent")
    if att["dpi"]:
        _set_prop((item,), 6147, dpi, "Horizontal Resolution")
        _set_prop((item,), 6148, dpi, "Vertical Resolution")

    pages = []
    while len(pages) < MAX_PAGES:
        try:
            pages.append(_wia_transfer(item, att["fmt"]))
        except pythoncom.com_error as e:
            if _hresult(e) == WIA_ERROR_PAPER_EMPTY:
                if not pages:
                    raise RuntimeError("Feeder is empty. Load paper and try again.")
                break
            if pages:  # error after some pages: keep what we have
                log(f"  stopped after {len(pages)} page(s): {_com_msg(e)}")
                break
            raise
        if _wia_feeder_has_paper(objs) is False:
            break
    return pages


def scan_wia(dpi, color, duplex):
    global _wia_good_attempt
    if pythoncom is None:
        raise RuntimeError("pywin32 is not installed (pip install -r requirements.txt)")
    devices = _wia_devices()
    if not devices:
        raise RuntimeError("WIA sees no scanner. Is the DS-410 connected, powered on, and its driver installed?")
    log(f"WIA device: {devices[0].Properties('Name').Value}")

    order = list(WIA_ATTEMPTS)
    if _wia_good_attempt in order:
        order.remove(_wia_good_attempt)
        order.insert(0, _wia_good_attempt)

    errors = []
    for att in order:
        log(f"WIA attempt: {att['name']}")
        try:
            pages = _wia_try(att, dpi, color, duplex)
        except pythoncom.com_error as e:
            errors.append(f"{att['name']}: {_com_msg(e)}")
            log(f"  failed: {_com_msg(e)}")
            continue
        log(f"WIA scan OK using {att['name']} ({len(pages)} page(s))")
        _wia_good_attempt = att
        return pages
    raise RuntimeError("All WIA attempts failed: " + " | ".join(errors))


def wia_paper_present():
    """True/False from the feeder sensor, or None if the driver doesn't report it."""
    devices = _wia_devices()
    if not devices:
        raise RuntimeError("WIA sees no scanner")
    dev = devices[0].Connect()
    return _wia_feeder_has_paper((_feeder_item(dev), dev))


# -------------------------------------------------------------- NAPS2 backend

def find_naps2(explicit=None):
    candidates = [
        explicit,
        os.environ.get("NAPS2_CONSOLE"),
        r"C:\Program Files\NAPS2\NAPS2.Console.exe",
        r"C:\Program Files (x86)\NAPS2\NAPS2.Console.exe",
        shutil.which("NAPS2.Console") or shutil.which("naps2.console"),
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            return c
    return None


def scan_naps2(dpi, color, duplex):
    exe = CONFIG.naps2_path
    if not exe:
        raise RuntimeError("NAPS2 is not installed (https://www.naps2.com/download)")
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "scan.tif")  # multi-page TIFF; split into pages below
        cmd = [
            exe, "-o", out, "-f", "--noprofile",
            "--driver", CONFIG.naps2_driver,
            "--source", "duplex" if duplex else "feeder",
            "--dpi", str(dpi),
            "--bitdepth", color if color in COLOR_INTENT else "color",
        ]
        if CONFIG.naps2_device:
            cmd += ["--device", CONFIG.naps2_device]
        log("NAPS2: " + " ".join(f'"{c}"' if " " in c else c for c in cmd))
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
        if not os.path.exists(out):
            detail = (r.stdout + r.stderr).strip() or f"exit code {r.returncode}"
            raise RuntimeError(f"NAPS2 produced no output: {detail}")
        pages = []
        with Image.open(out) as im:
            for i in range(getattr(im, "n_frames", 1)):
                im.seek(i)
                pages.append(im.convert("RGB"))
        log(f"NAPS2 scan OK ({len(pages)} page(s))")
        return pages


# --------------------------------------------------------------- mock backend

MOCK_FEEDER = {"loaded": False}
_mock_doc_counter = 0


def _font(size):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # Pillow < 10.1
        return ImageFont.load_default()


def scan_mock(dpi, color, duplex):
    global _mock_doc_counter
    time.sleep(1.5)  # feel like a real scan
    MOCK_FEEDER["loaded"] = False
    _mock_doc_counter += 1
    sheets = random.randint(1, 3)
    hue = random.choice([(37, 99, 235), (22, 163, 74), (217, 119, 6), (190, 24, 93), (124, 58, 237)])
    w, h = 850, 1100  # US Letter at 100 dpi, keeps output small
    pages = []
    for n in range(1, sheets * (2 if duplex else 1) + 1):
        im = Image.new("RGB", (w, h), "white")
        d = ImageDraw.Draw(im)
        d.rectangle([0, 0, w, 140], fill=hue)
        d.text((40, 35), f"MOCK DOCUMENT #{_mock_doc_counter}", fill="white", font=_font(48))
        cx = w // 2  # "TOP" marker with a drawn arrow, so rotation is easy to see
        d.polygon([(cx, 180), (cx - 22, 214), (cx + 22, 214)], fill="black")
        d.text((cx, 240), "TOP", fill="black", font=_font(30), anchor="mm")
        d.text((w // 2, h // 2), f"Page {n}", fill="black", font=_font(160), anchor="mm")
        d.text((60, h - 90), time.strftime("%Y-%m-%d %H:%M:%S") + f"   {dpi} dpi · {color}"
               + (" · duplex" if duplex else ""), fill=(90, 90, 90), font=_font(26))
        for y in range(h // 2 + 140, h - 160, 36):
            d.line([60, y, w - 60 - (y * 7) % 260, y], fill=(170, 170, 170), width=4)
        if color == "gray":
            im = im.convert("L").convert("RGB")
        elif color == "bw":
            im = im.convert("1").convert("RGB")
        pages.append(im)
    log(f"mock scan: {len(pages)} page(s)")
    return pages


# ------------------------------------------------------------------- dispatch

def scan(dpi, color, duplex):
    b = CONFIG.backend
    if b == "mock":
        return scan_mock(dpi, color, duplex)
    if b == "naps2":
        return scan_naps2(dpi, color, duplex)
    if b == "wia":
        return scan_wia(dpi, color, duplex)
    # auto
    try:
        return scan_wia(dpi, color, duplex)
    except Exception as e:
        if "Feeder is empty" in str(e) or not CONFIG.naps2_path:
            raise
        log(f"WIA failed ({e}); falling back to NAPS2/TWAIN")
        return scan_naps2(dpi, color, duplex)


def paper_present():
    """Feeder sensor for auto-scan: True/False, or None if it can't be read."""
    if CONFIG.backend == "mock":
        return MOCK_FEEDER["loaded"]
    if CONFIG.backend == "naps2" or pythoncom is None:
        return None  # NAPS2 has no way to read the paper sensor
    return wia_paper_present()


def pages_payload(pages, color, dpi):
    """One image per page: JPEG for color/gray (small), PNG for black & white (sharp)."""
    fmt, mime = ("PNG", "image/png") if color == "bw" else ("JPEG", "image/jpeg")
    out = []
    for pg in pages:
        b = io.BytesIO()
        if fmt == "JPEG":
            pg.save(b, fmt, quality=85, dpi=(dpi, dpi))
        else:
            pg.convert("1").save(b, fmt, dpi=(dpi, dpi))
        out.append(base64.b64encode(b.getvalue()).decode())
    return {"mime": mime, "dpi": dpi, "pages": out}


def encode(pages, fmt, dpi, color):
    if fmt == "pages":
        return "application/json", json.dumps(pages_payload(pages, color, dpi)).encode()
    if fmt == "pdf":
        buf = io.BytesIO()
        pages[0].save(buf, "PDF", save_all=True, append_images=pages[1:], resolution=float(dpi))
        return "application/pdf", buf.getvalue()
    mime = "image/jpeg" if fmt == "jpeg" else "image/png"
    blobs = []
    for pg in pages:
        b = io.BytesIO()
        if fmt == "jpeg":
            pg.save(b, "JPEG", quality=90, dpi=(dpi, dpi))
        else:
            pg.save(b, "PNG", dpi=(dpi, dpi))
        blobs.append(b.getvalue())
    if len(blobs) == 1:
        return mime, blobs[0]
    return "application/json", json.dumps(
        {"mime": mime, "pages": [base64.b64encode(b).decode() for b in blobs]}
    ).encode()


# ------------------------------------------------------------------ auto-scan

SCAN_LOCK = threading.Lock()
AUTO_COND = threading.Condition()
AUTO = {
    "enabled": False,
    "status": "off",
    "settings": {"dpi": 200, "color": "color", "duplex": False},
    "queue": [],  # finished scans waiting for the web page
}


def _set_status(s):
    if AUTO["status"] != s:
        AUTO["status"] = s
        log(f"auto-scan: {s}")


def auto_loop():
    """Background thread: watch the feeder sensor; scan whenever paper is loaded."""
    if pythoncom is not None:
        pythoncom.CoInitialize()
    wait_for_clear = False  # after a failed scan, wait until paper is removed before retrying
    while True:
        time.sleep(1.0)
        if not AUTO["enabled"]:
            _set_status("off")
            wait_for_clear = False
            continue
        if SCAN_LOCK.locked():
            continue  # a manual scan is running
        try:
            present = paper_present()
        except Exception as e:
            _set_status(f"error: cannot read feeder sensor ({e})")
            time.sleep(3)
            continue
        if present is None:
            _set_status("unsupported: the scanner driver does not report whether paper is loaded - use the Scan button")
            time.sleep(3)
            continue
        if not present:
            wait_for_clear = False
            _set_status("waiting for paper")
            continue
        if wait_for_clear:
            continue
        if not SCAN_LOCK.acquire(blocking=False):
            continue
        try:
            _set_status("scanning")
            time.sleep(1.0)  # give the user a moment to finish loading the stack
            s = dict(AUTO["settings"])
            pages = scan(s["dpi"], s["color"], s["duplex"])
            if not pages:
                raise RuntimeError("no pages scanned")
            result = pages_payload(pages, s["color"], s["dpi"])
            result.update(id=uuid.uuid4().hex, createdAt=time.strftime("%Y-%m-%dT%H:%M:%S%z"))
            with AUTO_COND:
                AUTO["queue"].append(result)
                AUTO_COND.notify_all()
            log(f"auto-scan: queued {len(pages)} page(s)")
            _set_status("waiting for paper")
        except Exception as e:
            _set_status(f"error: {e} - remove and reload the paper to retry")
            wait_for_clear = True
        finally:
            SCAN_LOCK.release()


# ----------------------------------------------------------------- HTTP layer


class Handler(BaseHTTPRequestHandler):
    # HTTP/1.1 keep-alive: the client closes the connection after reading the response.
    # With HTTP/1.0 the server closes right after writing, and on Windows that can reset
    # the connection before a slower client has read a large scan (seen with 150 KB+ bodies).
    # Every response must therefore carry Content-Length, and every request body must be read.
    protocol_version = "HTTP/1.1"

    def _origin_allowed(self):
        return self.headers.get("Origin", "") in CONFIG.origins

    def _cors(self):
        if self._origin_allowed():
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Scan-Token")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send(self, code, ctype, body):
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code, obj):
        self._send(code, "application/json", json.dumps(obj).encode())

    def _empty(self, code=204):
        self.send_response(code)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _authed(self):
        return secrets.compare_digest(self.headers.get("X-Scan-Token", ""), TOKEN)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n > 0 else b""
        return json.loads(raw or b"{}")

    def _auto_state(self):
        return {"enabled": AUTO["enabled"], "status": AUTO["status"],
                "queued": len(AUTO["queue"]), "settings": AUTO["settings"]}

    def do_OPTIONS(self):
        self._empty(204)

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/health":
            # Readable from any origin so the web app can tell "not running" apart
            # from "running but this origin is not allowed". Contains no secrets.
            body = json.dumps({
                "ok": True,
                "backend": CONFIG.backend,
                "originAllowed": self._origin_allowed(),
            }).encode()
            self.send_response(200)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if not self._authed():
            return self._json(401, {"error": "Invalid or missing scanner token"})
        if url.path == "/devices":
            wia = []
            if pythoncom is not None:
                pythoncom.CoInitialize()
                try:
                    wia = [{"id": i.DeviceID, "name": i.Properties("Name").Value} for i in _wia_devices()]
                except Exception as e:
                    wia = [{"error": str(e)}]
                finally:
                    pythoncom.CoUninitialize()
            return self._json(200, {"backend": CONFIG.backend, "wia": wia, "naps2": CONFIG.naps2_path})
        if url.path == "/auto":
            return self._json(200, self._auto_state())
        if url.path == "/auto/next":
            try:
                wait = min(max(float(parse_qs(url.query).get("wait", ["25"])[0]), 0), 60)
            except ValueError:
                wait = 25
            with AUTO_COND:
                AUTO_COND.wait_for(lambda: AUTO["queue"], timeout=wait)
                item = AUTO["queue"][0] if AUTO["queue"] else None
            return self._json(200, item) if item else self._empty(204)
        self._json(404, {"error": "not found"})

    def do_DELETE(self):
        if not self._authed():
            return self._json(401, {"error": "Invalid or missing scanner token"})
        path = urlparse(self.path).path
        if path.startswith("/auto/results/"):
            rid = path.rsplit("/", 1)[-1]
            with AUTO_COND:
                AUTO["queue"] = [r for r in AUTO["queue"] if r["id"] != rid]
            return self._empty(204)
        self._json(404, {"error": "not found"})

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            req = self._body()  # always consume the body (keep-alive), even if we reject the request
        except (ValueError, TypeError) as e:
            return self._json(400, {"error": f"bad JSON: {e}"})
        if not self._authed():
            return self._json(401, {"error": "Invalid or missing scanner token"})

        if path == "/auto":
            if "settings" in req:
                try:
                    AUTO["settings"] = self._settings(req["settings"])
                except ValueError as e:
                    return self._json(400, {"error": str(e)})
            AUTO["enabled"] = bool(req.get("enabled", AUTO["enabled"]))
            log(f"auto-scan {'enabled' if AUTO['enabled'] else 'disabled'} {AUTO['settings']}")
            return self._json(200, self._auto_state())

        if path == "/mock/feed":
            if CONFIG.backend != "mock":
                return self._json(400, {"error": "only available with --backend mock"})
            MOCK_FEEDER["loaded"] = True
            return self._json(200, {"loaded": True})

        if path != "/scan":
            return self._json(404, {"error": "not found"})
        fmt = req.get("format", "pdf")
        if fmt not in ("pages", "pdf", "jpeg", "png"):
            return self._json(400, {"error": "format must be pages, pdf, jpeg or png"})
        try:
            s = self._settings(req)
        except ValueError as e:
            return self._json(400, {"error": str(e)})

        if not SCAN_LOCK.acquire(blocking=False):
            return self._json(409, {"error": "Scanner is busy with another scan"})
        try:
            log(f"scan requested: {fmt}, {s}, backend={CONFIG.backend}")
            if pythoncom is not None:
                pythoncom.CoInitialize()
            try:
                pages = scan(s["dpi"], s["color"], s["duplex"])
            finally:
                if pythoncom is not None:
                    pythoncom.CoUninitialize()
            if not pages:
                raise RuntimeError("No pages were scanned")
            mime, body = encode(pages, fmt, s["dpi"], s["color"])
            log(f"returning {len(pages)} page(s) as {mime}, {len(body)} bytes")
            self._send(200, mime, body)
        except Exception as e:
            log(f"scan error: {e}")
            self._json(500, {"error": str(e)})
        finally:
            SCAN_LOCK.release()

    @staticmethod
    def _settings(req):
        try:
            dpi = int(req.get("dpi", 200))
        except (TypeError, ValueError):
            raise ValueError("dpi must be a number")
        color = req.get("color", "color")
        if color not in COLOR_INTENT:
            raise ValueError("color must be color, gray or bw")
        if not 50 <= dpi <= 1200:
            raise ValueError("dpi must be between 50 and 1200")
        return {"dpi": dpi, "color": color, "duplex": bool(req.get("duplex", False))}

    def log_message(self, fmt, *args):
        if "/auto" in self.path or "/health" in self.path:
            return  # polled constantly; keep the console readable
        log(fmt % args)


def parse_args():
    ap = argparse.ArgumentParser(description="Epson DS-410 local scan bridge")
    ap.add_argument("--backend", choices=["auto", "wia", "naps2", "mock"],
                    default=os.environ.get("SCAN_BACKEND", "auto"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("SCAN_PORT", 8765)))
    ap.add_argument("--origins", default=os.environ.get("SCAN_ALLOWED_ORIGINS", DEFAULT_ORIGINS),
                    help="comma-separated web app origins allowed to call the bridge")
    ap.add_argument("--naps2-path", default=None, help="path to NAPS2.Console.exe")
    ap.add_argument("--naps2-driver", default=os.environ.get("NAPS2_DRIVER", "twain"),
                    choices=["twain", "wia"])
    ap.add_argument("--naps2-device", default=os.environ.get("NAPS2_DEVICE", "DS-410"),
                    help="device name (partial match); empty string = NAPS2 default")
    a = ap.parse_args()
    a.origins = [o.strip().rstrip("/") for o in a.origins.split(",") if o.strip()]
    a.naps2_path = find_naps2(a.naps2_path)
    if a.backend == "naps2" and not a.naps2_path:
        ap.error("--backend naps2 but NAPS2.Console.exe was not found (use --naps2-path)")
    return a


CONFIG = None
TOKEN = load_token()

if __name__ == "__main__":
    CONFIG = parse_args()
    print(f"Scan bridge on http://{HOST}:{CONFIG.port}")
    print(f"Backend: {CONFIG.backend}")
    print(f"NAPS2:   {CONFIG.naps2_path or 'not found (TWAIN fallback unavailable)'}")
    print(f"Allowed origins: {', '.join(CONFIG.origins)}")
    print(f"Token (also in {TOKEN_FILE}): {TOKEN}")
    sys.stdout.flush()
    threading.Thread(target=auto_loop, daemon=True).start()
    ThreadingHTTPServer((HOST, CONFIG.port), Handler).serve_forever()
