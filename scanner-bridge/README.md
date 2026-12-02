# scanner-bridge

Local Windows service that exposes an Epson DS-410 (via WIA) to a browser app over `http://127.0.0.1:8765`.

## Setup
1. Install the Epson DS-410 driver and confirm a scan works in Epson ScanSmart.
2. `pip install -r requirements.txt`
3. Run (set the origin of your web app):
   ```powershell
   $env:SCAN_ALLOWED_ORIGINS = "http://localhost:3000"
   python bridge.py
   ```
4. Copy the token from `token.txt` into the web app.

## API
- `GET /health`
- `GET /devices` (token required)
- `POST /scan` (token required): `{format: pdf|jpeg|png, dpi, color: color|gray|bw, duplex, device_id}`

The DS-410 is sheet-fed, so scans always use the feeder and run until it is empty.
