/**
 * ResiSync Local UniFi Proxy
 * Run this on a Windows PC that is on the same network as your UniFi controller.
 * It bridges HTTP requests from Replit (via ngrok) to your local UniFi Access HTTPS API.
 *
 * Usage:
 *   node proxy.js
 *
 * Then in a second terminal:
 *   ngrok http 8099
 *
 * Set UNIFI_HOST in Replit to the ngrok URL (e.g. abc123.ngrok-free.app)
 */

const http = require("http");
const https = require("https");
const { URL } = require("url");

const CONTROLLER = (process.env.UNIFI_CONTROLLER || "https://192.168.1.1:12445").replace(/\/$/, "");
const PORT       = parseInt(process.env.PORT || "8099", 10);

// Ignore self-signed TLS cert on the local controller
const agent = new https.Agent({ rejectUnauthorized: false });

const server = http.createServer((req, res) => {
  const targetUrl = new URL(CONTROLLER + req.url);
  console.log(`→ ${req.method} ${req.url}`);

  // Forward all incoming headers (including Authorization: Bearer from Replit)
  const forwardHeaders = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (key.toLowerCase() !== "host") {
      forwardHeaders[key] = value;
    }
  }
  forwardHeaders["content-type"] = "application/json";

  const options = {
    hostname: targetUrl.hostname,
    port: targetUrl.port || 443,
    path: targetUrl.pathname + targetUrl.search,
    method: req.method,
    headers: forwardHeaders,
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
  console.log("╔══════════════════════════════════════════════════╗");
  console.log("║      ResiSync UniFi Proxy — Running              ║");
  console.log("╠══════════════════════════════════════════════════╣");
  console.log(`║  Listening on  : http://localhost:${PORT}           ║`);
  console.log(`║  Forwarding to : ${CONTROLLER.padEnd(28)} ║`);
  console.log("╚══════════════════════════════════════════════════╝");
  console.log("\nWaiting for requests from Replit via ngrok...\n");
});
