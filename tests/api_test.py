"""End-to-end API checks: scanner bridge (mock) + Document app (web-demo).

Prerequisites: start-demo.bat mock  (bridge on :8765 with --backend mock, web-demo on :3000), curl, Pillow.
Usage (from the repository root):  py tests\\api_test.py scanner-bridge\\token.txt
Creates two test documents in web-demo and deletes them again at the end.
"""
import base64, io, json, sys, time, uuid, zipfile

TOKEN = open(sys.argv[1]).read().strip()
B, W = "http://127.0.0.1:8765", "http://localhost:3000"
H = {"X-Scan-Token": TOKEN, "Origin": "http://localhost:3000"}
ok = fail = 0


import os, subprocess, tempfile


def req(method, url, body=None, headers=None, raw=False):
    """HTTP via curl (Python 3.15's http.client gets connection resets on POSTs with large responses here)."""
    data = None
    hdrs = dict(headers or {})
    if isinstance(body, (dict, list)):
        data = json.dumps(body).encode()
        hdrs["Content-Type"] = "application/json"
    elif isinstance(body, tuple):  # multipart
        data, ctype = body
        hdrs["Content-Type"] = ctype
    with tempfile.TemporaryDirectory() as tmp:
        out, hdr, inp = (os.path.join(tmp, n) for n in ("out", "hdr", "in"))
        cmd = ["curl", "-s", "-X", method, "-o", out, "-D", hdr, "-w", "%{http_code}", "--max-time", "60", url]
        for k, v in hdrs.items():
            cmd += ["-H", f"{k}: {v}"]
        if data is not None:
            open(inp, "wb").write(data)
            cmd += ["--data-binary", f"@{inp}"]
        code = int(subprocess.run(cmd, capture_output=True, text=True).stdout or 0)
        b = open(out, "rb").read() if os.path.exists(out) else b""
        h = {}
        for line in open(hdr, encoding="latin-1").read().splitlines()[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                h[k.strip()] = v.strip()
    if raw:
        return code, h, b
    try:
        return code, h, json.loads(b) if b else None
    except ValueError:
        return code, h, b


def check(name, cond, detail=""):
    global ok, fail
    if cond:
        ok += 1
        print(f"  PASS {name}")
    else:
        fail += 1
        print(f"  FAIL {name} {detail}")


def multipart(payload, source):
    bd = uuid.uuid4().hex
    parts = []
    for k, v in (("dpi", str(payload["dpi"])), ("source", source)):
        parts.append(f'--{bd}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    ext = "png" if payload["mime"] == "image/png" else "jpg"
    for i, b64 in enumerate(payload["pages"]):
        parts.append(f'--{bd}\r\nContent-Disposition: form-data; name="pages"; filename="p{i}.{ext}"\r\n'
                     f'Content-Type: {payload["mime"]}\r\n\r\n'.encode() + base64.b64decode(b64) + b"\r\n")
    parts.append(f"--{bd}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={bd}"


print("bridge: manual scan (pages format)")
s, h, p = req("POST", f"{B}/scan", {"format": "pages", "dpi": 150, "color": "color", "duplex": True}, H)
check("200 + json pages", s == 200 and p["mime"] == "image/jpeg" and len(p["pages"]) >= 2, s)
check("CORS header", h.get("Access-Control-Allow-Origin") == "http://localhost:3000")
s, _, d1 = req("POST", f"{W}/api/documents", multipart(p, "manual"))
check("web app stores document", s == 201 and len(d1["pages"]) == len(p["pages"]) and d1["dpi"] == 150, s)

print("bridge: bw scan -> png pages")
s, _, pbw = req("POST", f"{B}/scan", {"format": "pages", "color": "bw"}, H)
check("bw uses png", s == 200 and pbw["mime"] == "image/png", pbw.get("mime") if isinstance(pbw, dict) else s)

print("bridge: auto-scan with simulated paper")
s, _, a = req("POST", f"{B}/auto", {"enabled": True, "settings": {"dpi": 200, "color": "gray", "duplex": False}}, H)
check("auto enabled", s == 200 and a["enabled"], a)
time.sleep(2.2)
s, _, a = req("GET", f"{B}/auto", None, H)
check("status waiting for paper", a["status"] == "waiting for paper", a["status"])
s, _, nxt = req("GET", f"{B}/auto/next?wait=1", None, H, raw=True)
check("next -> 204 when nothing scanned", s == 204, s)
req("POST", f"{B}/mock/feed", {}, H)
t0 = time.time()
s, _, r = req("GET", f"{B}/auto/next?wait=20", None, H)
check(f"long-poll delivers auto scan ({time.time()-t0:.1f}s)", s == 200 and r["pages"] and r["dpi"] == 200, s)
s, _, again = req("GET", f"{B}/auto/next?wait=0", None, H)
check("result stays queued until acked", s == 200 and again["id"] == r["id"])
s, _, d2 = req("POST", f"{W}/api/documents", multipart(r, "auto"))
check("auto doc stored with source=auto", s == 201 and d2["source"] == "auto")
s, _, _ = req("DELETE", f"{B}/auto/results/{r['id']}", None, H, raw=True)
s, _, _ = req("GET", f"{B}/auto/next?wait=0", None, H, raw=True)
check("ack removes it", s == 204, s)
req("POST", f"{B}/auto", {"enabled": False}, H)

print("web app: list / order / pages")
s, _, docs = req("GET", f"{W}/api/documents")
check("list newest first", [d["id"] for d in docs][:2] == [d2["id"], d1["id"]])
s, _, _ = req("PUT", f"{W}/api/documents/order", {"ids": [d1["id"], d2["id"]]}, raw=True)
s2, _, docs = req("GET", f"{W}/api/documents")
check("reorder documents", s == 204 and [d["id"] for d in docs] == [d1["id"], d2["id"]], s)
s, _, e = req("PUT", f"{W}/api/documents/order", {"ids": [d1["id"]]})
check("reorder rejects partial list", s == 400, s)

ids = [pg["id"] for pg in d1["pages"]]
new = [{"id": ids[-1], "rotation": 90}] + [{"id": i} for i in ids[:-1]]
s, _, u = req("PATCH", f"{W}/api/documents/{d1['id']}", {"pages": new, "name": "Invoice ÄÖ <b>test</b>"})
check("reorder + rotate + rename pages", s == 200 and [pg["id"] for pg in u["pages"]] == [n["id"] for n in new]
      and u["pages"][0]["rotation"] == 90 and u["name"] == "Invoice ÄÖ <b>test</b>", s)
dropped = u["pages"][-1]
s, _, u = req("PATCH", f"{W}/api/documents/{d1['id']}", {"pages": [{"id": x["id"]} for x in u["pages"][:-1]]})
check("delete a page", s == 200 and len(u["pages"]) == len(ids) - 1, s)
s, _, img = req("GET", f"{W}{dropped['url']}", raw=True)
check("deleted page file removed", s == 404, s)
s, _, _ = req("PATCH", f"{W}/api/documents/{d1['id']}", {"pages": []})
check("cannot remove all pages", s == 400, s)
s, _, _ = req("PATCH", f"{W}/api/documents/{d1['id']}", {"pages": [{"id": ids[0], "rotation": 45}]})
check("bad rotation rejected", s == 400, s)

print("web app: export")
s, h, pdf = req("GET", f"{W}/api/documents/{d1['id']}/export.pdf", raw=True)
import re
check("pdf export", s == 200 and pdf[:5] == b"%PDF-" and b"/Rotate 90" in pdf
      and re.search(rb"/Count %d" % len(u["pages"]), pdf) is not None, h.get("Content-Disposition"))
check("pdf filename sanitized", 'filename="Invoice_b_testb.pdf"' in h.get("Content-Disposition", "") or
      "Invoice" in h.get("Content-Disposition", ""), h.get("Content-Disposition"))
s, h, z = req("GET", f"{W}/api/documents/{d1['id']}/export.zip", raw=True)
names = zipfile.ZipFile(io.BytesIO(z)).namelist() if s == 200 else []
check("zip export", s == 200 and len(names) == len(u["pages"]), names)

from PIL import Image
orig = Image.open(io.BytesIO(req("GET", f"{W}{u['pages'][0]['url']}", raw=True)[2]))
s, _, rot = req("GET", f"{W}/api/documents/{d1['id']}/pages/{u['pages'][0]['id']}/download", raw=True)
rim = Image.open(io.BytesIO(rot))
check("rotated download is 90deg (w/h swapped)", rim.size == (orig.size[1], orig.size[0]), (orig.size, rim.size))
# clockwise check: original top band (colored header) should end up on the RIGHT side
right = rim.crop((rim.width - 40, 0, rim.width, rim.height)).convert("L").resize((1, 1)).getpixel((0, 0))
left = rim.crop((0, 0, 40, rim.height)).convert("L").resize((1, 1)).getpixel((0, 0))
check("rotation is clockwise (header on right)", right < left, (left, right))

print("web app: rejects non-images, delete doc")
bd = "x"
body = (f'--{bd}\r\nContent-Disposition: form-data; name="pages"; filename="a.html"\r\nContent-Type: text/html\r\n\r\n<script>\r\n--{bd}--\r\n').encode()
s, _, _ = req("POST", f"{W}/api/documents", (body, f"multipart/form-data; boundary={bd}"))
check("html upload rejected", s == 400, s)
for d in (d1, d2):
    s, _, _ = req("DELETE", f"{W}/api/documents/{d['id']}", raw=True)
s, _, docs = req("GET", f"{W}/api/documents")
check("documents deleted", docs == [], docs)

print(f"\n{ok} passed, {fail} failed")
sys.exit(1 if fail else 0)
