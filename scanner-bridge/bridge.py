"""Local scan bridge for the Epson DS-410 (WIA, Windows).

Endpoints (127.0.0.1 only):
  GET  /health                      -> {"ok": true}
  GET  /devices                     -> [{"id": ..., "name": ...}]
  POST /scan  JSON body:
       {"format": "pdf"|"jpeg"|"png", "dpi": 300, "color": "color"|"gray"|"bw",
        "duplex": false, "device_id": null}
     -> pdf: application/pdf (all pages from the feeder, one file)
        jpeg/png: one page -> image bytes; multiple pages -> JSON list of base64 images

Every request except /health needs header:  X-Scan-Token: <token>
"""
import base64
import io
import json
import os
import secrets
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pythoncom
import win32com.client
from PIL import Image

HOST, PORT = "127.0.0.1", 8765
ALLOWED_ORIGINS = [o for o in os.environ.get("SCAN_ALLOWED_ORIGINS", "http://localhost:3000").split(",") if o]
TOKEN_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "token.txt")

FORMAT_BMP = "{B96B3CAB-0728-11D3-9D7B-0000F81EF32E}"
FORMAT_PNG = "{B96B3CAF-0728-11D3-9D7B-0000F81EF32E}"
FORMAT_JPEG = "{B96B3CAE-0728-11D3-9D7B-0000F81EF32E}"
COLOR_INTENT = {"color": 1, "gray": 2, "bw": 4}
WIA_ERROR_PAPER_EMPTY = -2145320957  # 0x80210003


def load_token():
    if os.path.exists(TOKEN_FILE):
        return open(TOKEN_FILE).read().strip()
    t = secrets.token_urlsafe(24)
    open(TOKEN_FILE, "w").write(t)
    return t


TOKEN = load_token()


def set_prop(obj, prop_id, value):
    for p in obj.Properties:
        if p.PropertyID == prop_id:
            try:
                p.Value = value
            except Exception as e:
                # Not fatal, but log it so driver quirks are visible.
                sys.stderr.write(f"[bridge] could not set {p.Name} ({prop_id}) = {value}: {e}\n")
            return
    sys.stderr.write(f"[bridge] property {prop_id} not present on this device\n")


def list_devices():
    dm = win32com.client.Dispatch("WIA.DeviceManager")
    out = []
    for info in dm.DeviceInfos:
        if info.Type == 1:  # scanner
            out.append({"id": info.DeviceID, "name": info.Properties("Name").Value})
    return out


# Drivers differ in what they accept, so try progressively simpler setups.
# fmt None = let the driver pick its default format.
ATTEMPTS = [
    dict(name="feeder+pages0+dpi+bmp", feeder=True, pages=0, dpi=True, fmt=FORMAT_BMP),
    dict(name="feeder+pages1+dpi+bmp", feeder=True, pages=1, dpi=True, fmt=FORMAT_BMP),
    dict(name="feeder+pages1+bmp", feeder=True, pages=1, dpi=False, fmt=FORMAT_BMP),
    dict(name="feeder+pages1+png", feeder=True, pages=1, dpi=False, fmt=FORMAT_PNG),
    dict(name="feeder+pages1+jpeg", feeder=True, pages=1, dpi=False, fmt=FORMAT_JPEG),
    dict(name="feeder+pages1+default-format", feeder=True, pages=1, dpi=False, fmt=None),
    dict(name="no-feeder-settings+default-format", feeder=False, pages=None, dpi=False, fmt=None),
]


def _connect(device_id):
    dm = win32com.client.Dispatch("WIA.DeviceManager")
    for i in dm.DeviceInfos:
        if i.Type == 1 and (device_id is None or i.DeviceID == device_id):
            return i.Connect()
    raise RuntimeError("No scanner found. Is the DS-410 connected and the driver installed?")


def _transfer(item, fmt):
    img = item.Transfer(fmt) if fmt else item.Transfer()
    fd, path = tempfile.mkstemp(suffix=".img")
    os.close(fd)
    os.remove(path)  # SaveFile fails if file exists
    img.SaveFile(path)
    try:
        with Image.open(path) as im:
            return im.convert("RGB").copy()
    finally:
        os.remove(path)


def scan_pages(device_id=None, dpi=300, color="color", duplex=False):
    errors = []
    for att in ATTEMPTS:
        dev = _connect(device_id)  # fresh connection resets properties between attempts
        # DS-410 is a sheet-fed scanner: use the feeder (1). Duplex adds 4.
        if att["feeder"]:
            set_prop(dev, 3088, 1 | (4 if duplex else 0))  # Document Handling Select
        if att["pages"] is not None:
            set_prop(dev, 3096, att["pages"])  # Pages
        item = dev.Items[1]
        set_prop(item, 6146, COLOR_INTENT.get(color, 1))
        if att["dpi"]:
            set_prop(item, 6147, dpi)
            set_prop(item, 6148, dpi)

        pages = []
        try:
            while True:
                try:
                    pages.append(_transfer(item, att["fmt"]))
                except pythoncom.com_error as e:
                    if e.hresult == WIA_ERROR_PAPER_EMPTY:
                        if not pages:
                            raise RuntimeError("Feeder is empty. Load paper and try again.")
                        break
                    raise
                if not _feeder_has_paper(dev):
                    break
        except pythoncom.com_error as e:
            errors.append(f"{att['name']}: {e.excepinfo[2].strip() if e.excepinfo else e}")
            sys.stderr.write(f"[bridge] attempt failed ({errors[-1]})\n")
            if pages:  # failed mid-stack: keep what we have rather than rescanning
                return pages
            continue
        sys.stderr.write(f"[bridge] scan OK using {att['name']} ({len(pages)} page(s))\n")
        return pages
    raise RuntimeError("All scan attempts failed: " + " | ".join(errors))


def _feeder_has_paper(dev):
    for p in dev.Properties:
        if p.PropertyID == 3087:  # Document Handling Status
            return bool(p.Value & 1)  # FEED_READY
    return False


def encode(pages, fmt):
    if fmt == "pdf":
        buf = io.BytesIO()
        pages[0].save(buf, "PDF", save_all=True, append_images=pages[1:], resolution=300)
        return "application/pdf", buf.getvalue()
    pil_fmt = "JPEG" if fmt == "jpeg" else "PNG"
    mime = "image/jpeg" if fmt == "jpeg" else "image/png"
    blobs = []
    for pg in pages:
        b = io.BytesIO()
        pg.save(b, pil_fmt, quality=90) if pil_fmt == "JPEG" else pg.save(b, pil_fmt)
        blobs.append(b.getvalue())
    if len(blobs) == 1:
        return mime, blobs[0]
    return "application/json", json.dumps(
        {"mime": mime, "pages": [base64.b64encode(b).decode() for b in blobs]}
    ).encode()


class Handler(BaseHTTPRequestHandler):
    def _cors(self):
        origin = self.headers.get("Origin", "")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Scan-Token")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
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

    def _authed(self):
        return secrets.compare_digest(self.headers.get("X-Scan-Token", ""), TOKEN)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        if self.path == "/health":
            return self._json(200, {"ok": True})
        if not self._authed():
            return self._json(401, {"error": "bad token"})
        if self.path == "/devices":
            pythoncom.CoInitialize()
            try:
                return self._json(200, list_devices())
            finally:
                pythoncom.CoUninitialize()
        self._json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/scan":
            return self._json(404, {"error": "not found"})
        if not self._authed():
            return self._json(401, {"error": "bad token"})
        try:
            n = int(self.headers.get("Content-Length", 0))
            req = json.loads(self.rfile.read(n) or b"{}")
            fmt = req.get("format", "pdf")
            if fmt not in ("pdf", "jpeg", "png"):
                return self._json(400, {"error": "format must be pdf, jpeg or png"})
            pythoncom.CoInitialize()
            try:
                pages = scan_pages(
                    req.get("device_id"),
                    int(req.get("dpi", 300)),
                    req.get("color", "color"),
                    bool(req.get("duplex", False)),
                )
            finally:
                pythoncom.CoUninitialize()
            mime, body = encode(pages, fmt)
            self._send(200, mime, body)
        except Exception as e:
            self._json(500, {"error": str(e)})

    def log_message(self, fmt, *args):
        sys.stderr.write("[bridge] " + fmt % args + "\n")


if __name__ == "__main__":
    print(f"Scan bridge on http://{HOST}:{PORT}")
    print(f"Allowed origins: {ALLOWED_ORIGINS}  (set SCAN_ALLOWED_ORIGINS to change)")
    print(f"Token (also in {TOKEN_FILE}): {TOKEN}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
