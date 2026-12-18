/**
 * ResiSync — UniFi Bridge (multi-site)
 *
 * ─── Quick test (localtunnel, no account needed) ───────────────────────────
 *   node start.js --site palmetto-fabric:192.168.1.1:443 \
 *                 --site palmetto-nvr:192.168.1.107:12445
 *
 * ─── Permanent — ngrok (free account, domain changes on restart) ───────────
 *   node start.js --ngrok MY-DOMAIN.ngrok-free.app \
 *                 --site palmetto-fabric:192.168.1.1:443 \
 *                 --site palmetto-nvr:192.168.1.107:12445
 *
 * ─── Permanent — Cloudflare Tunnel (recommended, stable hostname) ──────────
 *
 *   Setup (one time per PC):
 *     1. Install cloudflared:
 *          winget install --id Cloudflare.cloudflared        # Windows
 *          brew install cloudflare/cloudflare/cloudflared    # macOS
 *          sudo apt install cloudflared                      # Linux/Ubuntu
 *
 *     2. Authenticate (opens browser):
 *          cloudflared tunnel login
 *
 *     3. Create a named tunnel:
 *          cloudflared tunnel create harpers-palmetto        # Palmetto PC
 *          cloudflared tunnel create harpers-pool-barn       # Pool Barn PC
 *
 *     4. Route a hostname to the tunnel (requires a domain in your Cloudflare account):
 *          cloudflared tunnel route dns harpers-palmetto bridge.palmetto.yourdomain.com
 *
 *   Run the bridge with Cloudflare Tunnel:
 *     node start.js --cloudflare harpers-palmetto \
 *                   --site palmetto-fabric:192.168.1.1:443 \
 *                   --site palmetto-nvr:192.168.1.107:12445
 *
 *   Or on Pool Barn PC:
 *     node start.js --cloudflare harpers-pool-barn \
 *                   --site pool-barn-nvr:192.168.2.71:12445 \
 *                   --site pool-barn-fabric:192.168.2.1:443
 *
 *   After the tunnel is running, set the Bridge Host field in ResiSync →
 *   Settings → Sites to the Cloudflare hostname (e.g. bridge.palmetto.yourdomain.com).
 *   That hostname never changes — no more updating URLs after restarts.
 *
 *   Optional — install as a Windows service so it auto-starts on reboot:
 *     cloudflared service install
 *
 * ─── Legacy: single controller ─────────────────────────────────────────────
 *   node start.js --ngrok MY-DOMAIN.ngrok-free.app --controller https://192.168.1.1:12445
 *
 * Each request from ResiSync includes an X-Site-Id header.
 * The bridge routes it to the correct local controller.
 *
 * Requirements: Node.js (nothing else — cloudflared/ngrok are optional tunnels)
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

// ─── Parse --ngrok / --cloudflare flags ──────────────────────────────────────

const ngrokIndex = argv.indexOf("--ngrok");
const NGROK_DOMAIN = ngrokIndex !== -1 ? argv[ngrokIndex + 1] : (process.env.NGROK_DOMAIN || null);
const USE_NGROK = !!NGROK_DOMAIN;

const cfIndex = argv.indexOf("--cloudflare");
const CLOUDFLARE_TUNNEL = cfIndex !== -1 ? argv[cfIndex + 1] : (process.env.CLOUDFLARE_TUNNEL || null);
const USE_CLOUDFLARE = !!CLOUDFLARE_TUNNEL;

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
  // LDAP management proxy — forwards to local LDAP management server on port 8098
  // Routes: POST /ldap-refresh, GET /ldap-status, GET /ldap-logs
  const ldapRoute = req.url.match(/^\/ldap-(refresh|status|logs(\?.*)?)/);
  if (ldapRoute) {
    const action = ldapRoute[1].replace(/\?.*$/, "");
    const isRefresh = action === "refresh";
    const mgmtPath = isRefresh ? "/refresh" : (action === "status" ? "/status" : "/logs" + (req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : ""));
    const mgmtMethod = isRefresh ? "POST" : "GET";
    const ldapMgmt = http.request(
      { hostname: "127.0.0.1", port: 8098, path: mgmtPath, method: mgmtMethod,
        headers: { "Content-Type": "application/json", "Content-Length": "0" } },
      (mgmtRes) => {
        const chunks = [];
        mgmtRes.on("data", (c) => chunks.push(c));
        mgmtRes.on("end", () => {
          const body = Buffer.concat(chunks);
          res.writeHead(mgmtRes.statusCode, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
          res.end(body);
        });
      }
    );
    ldapMgmt.on("error", (e) => {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, message: `LDAP management server unreachable: ${e.message}` }));
    });
    ldapMgmt.end();
    return;
  }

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
  const modeName = USE_CLOUDFLARE
    ? `cloudflare: ${CLOUDFLARE_TUNNEL}`
    : USE_NGROK
      ? `ngrok: ${NGROK_DOMAIN}`
      : "localtunnel (quick test)";
  console.log(`║  Mode  → ${modeName.padEnd(43)} ║`);
  console.log("╚══════════════════════════════════════════════════════╝\n");

  if (USE_CLOUDFLARE) {
    startCloudflare();
  } else if (USE_NGROK) {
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

function startCloudflare() {
  console.log(`Starting Cloudflare Tunnel "${CLOUDFLARE_TUNNEL}" → port ${PORT} ...\n`);

  const cf = spawn(
    "cloudflared",
    ["tunnel", "--url", `http://localhost:${PORT}`, "run", CLOUDFLARE_TUNNEL],
    { shell: true, stdio: ["ignore", "pipe", "pipe"] },
  );

  let announced = false;
  const announce = () => {
    if (announced) return;
    announced = true;
    console.log("╔══════════════════════════════════════════════════════╗");
    console.log("║  ✅  Cloudflare Tunnel running!                       ║");
    console.log(`║                                                      ║`);
    console.log(`║  Tunnel: ${CLOUDFLARE_TUNNEL.padEnd(43)} ║`);
    console.log(`║                                                      ║`);
    console.log("║  Hostname never changes — set it once in ResiSync.   ║");
    console.log("╚══════════════════════════════════════════════════════╝\n");
    console.log("Waiting for requests (leave this window open)...\n");
  };

  cf.stdout.on("data", (data) => {
    const text = data.toString();
    if (text.includes("connection registered") || text.includes("Connection") || text.includes("INF")) {
      announce();
    }
    process.stdout.write(text);
  });

  cf.stderr.on("data", (data) => {
    const text = data.toString();
    if (text.includes("connection registered") || text.includes("Connection") || text.includes("INF")) {
      announce();
    }
    process.stderr.write(text);
  });

  cf.on("close", (code) => {
    console.error(`\ncloudflared stopped${code !== 0 ? " with error" : ""}. Re-run: node start.js --cloudflare ${CLOUDFLARE_TUNNEL}`);
  });

  // Announce after 5 s regardless (tunnel may already be registered)
  setTimeout(announce, 5000);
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
