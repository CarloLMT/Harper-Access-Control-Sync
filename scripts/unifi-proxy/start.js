/**
 * ResiSync — One-command UniFi bridge
 * Run this on any Windows PC that is on the same network as your UDM Pro.
 *
 *   node start.js
 *
 * It will:
 *  1. Start a local proxy that talks to the UniFi controller
 *  2. Open a public tunnel automatically
 *  3. Print the URL to paste into Replit
 *
 * Requirements: Node.js installed (nothing else)
 */

const http  = require("http");
const https = require("https");
const { URL } = require("url");
const { spawn } = require("child_process");

const CONTROLLER = "https://192.168.1.1:12445";
const PORT = 8099;
const agent = new https.Agent({ rejectUnauthorized: false });

// ─── Proxy server ────────────────────────────────────────────────────────────

const server = http.createServer((req, res) => {
  const targetUrl = new URL(CONTROLLER + req.url);
  process.stdout.write(`  → ${req.method} ${req.url}\n`);

  const fwd = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (k.toLowerCase() !== "host") fwd[k] = v;
  }
  fwd["content-type"] = "application/json";
  fwd["bypass-tunnel-reminder"] = "true";

  const proxyReq = https.request(
    {
      hostname: targetUrl.hostname,
      port: targetUrl.port ? parseInt(targetUrl.port, 10) : 443,
      path: targetUrl.pathname + targetUrl.search,
      method: req.method,
      headers: fwd,
      agent,
    },
    (proxyRes) => {
      const hdrs = { ...proxyRes.headers, "Access-Control-Allow-Origin": "*" };
      delete hdrs["transfer-encoding"];
      res.writeHead(proxyRes.statusCode, hdrs);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on("error", (err) => {
    res.writeHead(502);
    res.end(JSON.stringify({ error: err.message }));
  });

  req.pipe(proxyReq);
});

// ─── Start proxy, then tunnel ─────────────────────────────────────────────────

server.listen(PORT, () => {
  console.log("╔══════════════════════════════════════════════════════╗");
  console.log("║        ResiSync — UniFi Bridge                       ║");
  console.log("╠══════════════════════════════════════════════════════╣");
  console.log(`║  Proxy running → ${CONTROLLER.padEnd(34)} ║`);
  console.log("║  Starting public tunnel...                           ║");
  console.log("╚══════════════════════════════════════════════════════╝\n");

  const lt = spawn(
    "npx",
    ["localtunnel", "--port", String(PORT)],
    { shell: true }
  );

  lt.stdout.on("data", (data) => {
    const text = data.toString().trim();
    const urlMatch = text.match(/https:\/\/[^\s]+/);
    if (urlMatch) {
      const url = urlMatch[0];
      console.log("╔══════════════════════════════════════════════════════╗");
      console.log("║  ✅  Tunnel is live! Paste this URL into Replit:     ║");
      console.log(`║                                                      ║`);
      console.log(`║  ${url.padEnd(52)} ║`);
      console.log(`║                                                      ║`);
      console.log("║  Set it as your UNIFI_HOST secret in Replit.        ║");
      console.log("╚══════════════════════════════════════════════════════╝\n");
      console.log("Waiting for requests (leave this window open)...\n");
    }
  });

  lt.stderr.on("data", (data) => {
    const text = data.toString().trim();
    if (text && !text.includes("npm warn")) {
      console.error("Tunnel error:", text);
    }
  });

  lt.on("close", (code) => {
    if (code !== 0) {
      console.error("\nTunnel closed unexpectedly. Re-run: node start.js");
    }
  });
});
