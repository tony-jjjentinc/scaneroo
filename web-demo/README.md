# web-demo

Demo web app that triggers a scan through the local `scanner-bridge`, then uploads the result to its own server, which stores it in `uploads/`.

## Run
```
npm install
npm start
```
Open http://localhost:3000, paste the bridge token, and click Scan.

The browser talks to the bridge directly (`scan-client.js`); the Node server only receives and stores the finished documents (`POST /api/documents`).
