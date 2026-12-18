/**
 * ResiSync — UniFi Bridge (multi-site)
 *
 * Single controller (legacy):
 *   node start.js --ngrok MY-DOMAIN.ngrok-free.app
 *   node start.js --ngrok MY-DOMAIN.ngrok-free.app --controller https://192.168.1.1:12445
 *
 * Multiple controllers:
 *   node start.js --ngrok MY-DOMAIN.ngrok-free.app \
 *     --site palmetto:192.168.1.1:12445 \
 *     --site west-gate:10.1.10.162:443
 *
 * Each request from ResiSync includes an X-Site-Id header.
 * The bridge routes it to the correct local controller.
 *
 * Requirements: Node.js (nothing else for the bridge itself)
 *               ngrok CLI installed and authenticated for --ngrok mode
 */

const http  = require("http");
const https = require("https");
const { URL } = require("url");
const { spawn } = require("child_process");

// ─── Parse --site flags ───────────────────────────────────────────────────────
// --site slug:host:port   (port optional, defaults to 12445)

const sites = {};
const argv = process.argv.slice(2);

for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--site" && argv[i + 1]) {
    const parts = argv[i + 1].split(":");
    const slug = parts[0];
    const host = parts[1];
    const port = parts[2] ? parseInt(parts[2], 10) : 12445;
    if (slug && host) {
      sites[slug] = { host, port };
    }
    i++;
  }
}

// Legacy: --controller flag or UNIFI_CONTROLLER env var → becomes "default" site
if (Object.keys(sites).length === 0) {
  const ci = argv.indexOf("--controller");
  const controllerStr = ci !== -1
    ? argv[ci + 1]
    : (process.env.UNIFI_CONTROLLER || "https://192.168.1.1:12445");
  try {
    const u = new URL(controllerStr);
    sites["default"] = { host: u.hostname, port: parseInt(u.port, 10) || 12445 };
  } catch {
    sites["default"] = { host: "192.168.1.1", port: 12445 };
  }
}

const defaultSiteId = Object.keys(sites)[0];

// ─── Parse --ngrok flag ───────────────────────────────────────────────────────

const ngrokIndex = argv.indexOf("--ngrok");
const NGROK_DOMAIN = ngrokIndex !== -1 ? argv[ngrokIndex + 1] : (process.env.NGROK_DOMAIN || null);
const USE_NGROK = !!NGROK_DOMAIN;
const PORT = 8099;
// keepAlive reuses the TLS session to the controller instead of a new
// handshake per request (expensive on a busy NVR that is also recording video).
// maxSockets 2 keeps the bridge from ever opening a burst of connections.
const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true, maxSockets: 2, maxFreeSockets: 2 });

// How long to wait for the controller before answering 504. Was a fixed 10s,
// which cut off slow-but-working requests on large NVRs (East Gate). Keep it
// below the portal's own 30s request limit. Override: --timeout 20000 or
// BRIDGE_TIMEOUT_MS=20000.
const CONTROLLER_TIMEOUT_MS = (() => {
  const i = process.argv.indexOf("--timeout");
  const raw = i !== -1 ? process.argv[i + 1] : process.env.BRIDGE_TIMEOUT_MS;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1000 && value <= 29000 ? value : 25000;
})();

// ─── Proxy server ─────────────────────────────────────────────────────────────

const server = http.createServer((req, res) => {
  // Health check
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({
      status: "ok",
      sites: Object.entries(sites).map(([id, s]) => ({ id, host: s.host, port: s.port })),
      ts: Date.now(),
    }));
    return;
  }

  // Determine target site from X-Site-Id header
  const siteId = (req.headers["x-site-id"] || defaultSiteId || "").toLowerCase();
  const site = sites[siteId];

  if (!site) {
    res.writeHead(400, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({
      error: `Unknown site: "${siteId}". Configured sites: ${Object.keys(sites).join(", ")}`,
    }));
    return;
  }

  const targetUrl = new URL(`https://${site.host}:${site.port}${req.url}`);
  process.stdout.write(`  [${siteId}] → ${req.method} ${req.url}\n`);

  // Collect request body
  const reqChunks = [];
  req.on("data", (chunk) => reqChunks.push(chunk));
  req.on("end", () => {
    const reqBody = Buffer.concat(reqChunks);

    // Strip headers that reveal external origin to the controller
    const STRIP_HEADERS = new Set([
      "host", "x-forwarded-for", "x-forwarded-proto", "x-forwarded-host",
      "x-forwarded-port", "x-real-ip", "forwarded", "via",
      "ngrok-agent-ips", "ngrok-skip-browser-warning", "bypass-tunnel-reminder",
      "x-site-id",
    ]);
    const fwd = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!STRIP_HEADERS.has(k.toLowerCase())) fwd[k.toLowerCase()] = v;
    }
    fwd["content-type"] = "application/json";
    if (reqBody.length > 0) fwd["content-length"] = String(reqBody.length);

    const proxyReq = https.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port ? parseInt(targetUrl.port, 10) : 443,
        path: targetUrl.pathname + targetUrl.search,
        method: req.method,
        headers: fwd,
        agent,
        timeout: CONTROLLER_TIMEOUT_MS,
      },
      (proxyRes) => {
        const chunks = [];
        proxyRes.on("data", (chunk) => chunks.push(chunk));
        proxyRes.on("end", () => {
          const body = Buffer.concat(chunks);

          process.stdout.write(
            `     [${siteId}] ← ${proxyRes.statusCode} (${body.length}b) ${body.toString("utf8").slice(0, 160)}\n`
          );

          const hdrs = {};
          for (const [k, v] of Object.entries(proxyRes.headers)) {
            const lk = k.toLowerCase();
            if (lk !== "transfer-encoding" && lk !== "content-encoding" && lk !== "content-length") {
              hdrs[k] = v;
            }
          }
          hdrs["Access-Control-Allow-Origin"] = "*";
          hdrs["Content-Length"] = String(body.length);

          res.writeHead(proxyRes.statusCode, hdrs);
          res.end(body);
        });
      }
    );

    proxyReq.on("timeout", () => {
      process.stderr.write(`  [${siteId}] ✗ Controller timeout after ${CONTROLLER_TIMEOUT_MS / 1000}s\n`);
      proxyReq.destroy();
      if (!res.headersSent) {
        res.writeHead(504);
        res.end(JSON.stringify({ error: "Controller timed out" }));
      }
    });

    proxyReq.on("error", (err) => {
      process.stderr.write(`  [${siteId}] ✗ Proxy error: ${err.message}\n`);
      if (!res.headersSent) {
        res.writeHead(502);
        res.end(JSON.stringify({ error: err.message }));
      }
    });

    if (reqBody.length > 0) proxyReq.write(reqBody);
    proxyReq.end();
  });
});

// ─── Start proxy, then tunnel ─────────────────────────────────────────────────

server.listen(PORT, () => {
  console.log("╔══════════════════════════════════════════════════════╗");
  console.log("║        ResiSync — UniFi Bridge (multi-site)          ║");
  console.log("╠══════════════════════════════════════════════════════╣");
  for (const [id, s] of Object.entries(sites)) {
    const label = `  ${id}: ${s.host}:${s.port}`;
    console.log(`║  Site ${label.padEnd(46)} ║`);
  }
  console.log(`║  Mode  → ${(USE_NGROK ? "ngrok (permanent)" : "localtunnel (quick test)").padEnd(43)} ║`);
  console.log("╚══════════════════════════════════════════════════════╝\n");

  if (USE_NGROK) {
    startNgrok();
  } else {
    startLocaltunnel();
  }
});

function startNgrok() {
  console.log(`Starting ngrok tunnel → https://${NGROK_DOMAIN} ...\n`);

  const ng = spawn(
    "ngrok",
    ["http", `--url=${NGROK_DOMAIN}`, String(PORT), "--log=false"],
    { shell: true, stdio: "ignore" }
  );

  ng.on("close", (code) => {
    console.error("\nngrok stopped" + (code !== 0 ? " with error" : "") + ". Re-run the command above.");
  });

  let tunnelUp = false;
  const poll = setInterval(() => {
    http.get("http://localhost:4040/api/tunnels", (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => {
        try {
          const data = JSON.parse(body);
          const tunnels = data.tunnels || [];
          const match = tunnels.find((t) => (t.public_url || "").includes(NGROK_DOMAIN));
          if (match && !tunnelUp) {
            tunnelUp = true;
            clearInterval(poll);
            console.log("╔══════════════════════════════════════════════════════╗");
            console.log("║  ✅  Permanent tunnel running!                        ║");
            console.log(`║                                                      ║`);
            console.log(`║  https://${NGROK_DOMAIN.padEnd(43)} ║`);
            console.log(`║                                                      ║`);
            console.log("║  UNIFI_HOST is set once — it never changes.          ║");
            console.log("╚══════════════════════════════════════════════════════╝\n");
            console.log("Waiting for requests (leave this window open)...\n");
          }
        } catch (_) {}
      });
    }).on("error", () => {});
  }, 1000);
}

function startLocaltunnel() {
  const lt = spawn("npx", ["localtunnel", "--port", String(PORT)], { shell: true });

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
      console.log("║  ⚠  This URL changes every restart.                  ║");
      console.log("╚══════════════════════════════════════════════════════╝\n");
      console.log("Waiting for requests (leave this window open)...\n");
    }
  });

  lt.stderr.on("data", (data) => {
    const text = data.toString().trim();
    if (text && !text.includes("npm warn")) console.error("Tunnel error:", text);
  });

  lt.on("close", (code) => {
    if (code !== 0) console.error("\nTunnel closed unexpectedly. Re-run: node start.js");
  });
}
