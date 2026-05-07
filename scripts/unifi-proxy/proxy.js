/**
 * ResiSync Local UniFi Proxy
 * Run this on a Windows PC that is on the same network as your UniFi controller.
 * It forwards requests from Replit to your local UniFi Access API.
 *
 * Usage:
 *   node proxy.js
 *
 * Requirements:
 *   UNIFI_CONTROLLER  — local IP of your controller, e.g. https://192.168.1.1
 *   UNIFI_API_TOKEN   — your API key
 *   PORT              — port this proxy listens on (default 8099)
 */

const http = require("http");
const https = require("https");
const { URL } = require("url");

const CONTROLLER = (process.env.UNIFI_CONTROLLER || "https://192.168.1.1").replace(/\/$/, "");
const API_TOKEN  = process.env.UNIFI_API_TOKEN  || "";
const PORT       = parseInt(process.env.PORT || "8099", 10);

if (!API_TOKEN) {
  console.error("ERROR: UNIFI_API_TOKEN environment variable is not set.");
  process.exit(1);
}

// Ignore self-signed TLS certs on the local controller
const agent = new https.Agent({ rejectUnauthorized: false });

const server = http.createServer((req, res) => {
  const targetUrl = new URL(CONTROLLER + req.url);
  console.log(`→ ${req.method} ${req.url}`);

  const options = {
    hostname: targetUrl.hostname,
    port: targetUrl.port || 443,
    path: targetUrl.pathname + targetUrl.search,
    method: req.method,
    headers: {
      "Content-Type": "application/json",
      "X-API-KEY": API_TOKEN,
    },
    agent,
  };

  const proxyReq = https.request(options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode, {
      "Content-Type": proxyRes.headers["content-type"] || "application/json",
      "Access-Control-Allow-Origin": "*",
    });
    proxyRes.pipe(res);
  });

  proxyReq.on("error", (err) => {
    console.error("Proxy error:", err.message);
    res.writeHead(502);
    res.end(JSON.stringify({ error: err.message }));
  });

  req.pipe(proxyReq);
});

server.listen(PORT, () => {
  console.log("╔══════════════════════════════════════════════╗");
  console.log("║     ResiSync UniFi Proxy — Running           ║");
  console.log("╠══════════════════════════════════════════════╣");
  console.log(`║  Listening on  : http://localhost:${PORT}        ║`);
  console.log(`║  Forwarding to : ${CONTROLLER.padEnd(26)} ║`);
  console.log("╚══════════════════════════════════════════════╝");
  console.log("\nWaiting for requests from Replit...\n");
});
