/**
 * ResiSync — UniFi Bridge
 *
 * Run on any PC that can reach your UDM Pro (local network OR via public IP).
 *
 *   node start.js                                             ← quick test (localtunnel)
 *   node start.js --ngrok MY-DOMAIN.ngrok-free.app           ← permanent (ngrok static domain)
 *   node start.js --controller https://1.2.3.4:12445         ← override controller address
 *
 * Requirements: Node.js installed (nothing else for localtunnel mode)
 *               ngrok CLI installed and authenticated for --ngrok mode
 */

const http  = require("http");
const https = require("https");
const { URL } = require("url");
const { spawn } = require("child_process");

// Parse --controller flag (overrides default)
const controllerIndex = process.argv.indexOf("--controller");
const CONTROLLER = controllerIndex !== -1
  ? process.argv[controllerIndex + 1]
  : (process.env.UNIFI_CONTROLLER || "https://192.168.1.1:12445");

const PORT = 8099;
const agent = new https.Agent({ rejectUnauthorized: false });

// Parse args: node start.js --ngrok MY-DOMAIN.ngrok-free.app
const ngrokIndex = process.argv.indexOf("--ngrok");
const NGROK_DOMAIN = ngrokIndex !== -1 ? process.argv[ngrokIndex + 1] : (process.env.NGROK_DOMAIN || null);
const USE_NGROK = !!NGROK_DOMAIN;

// ─── Proxy server ────────────────────────────────────────────────────────────

const server = http.createServer((req, res) => {
  // Health check — bypasses controller, lets us test ngrok→proxy path
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({ status: "ok", controller: CONTROLLER, ts: Date.now() }));
    return;
  }

  const targetUrl = new URL(CONTROLLER + req.url);
  process.stdout.write(`  → ${req.method} ${req.url}\n`);

  // Collect request body
  const reqChunks = [];
  req.on("data", (chunk) => reqChunks.push(chunk));
  req.on("end", () => {
    const reqBody = Buffer.concat(reqChunks);

    // Strip headers that could reveal the external origin to the controller
    const STRIP_HEADERS = new Set([
      "host", "x-forwarded-for", "x-forwarded-proto", "x-forwarded-host",
      "x-forwarded-port", "x-real-ip", "forwarded", "via",
      "ngrok-agent-ips", "ngrok-skip-browser-warning", "bypass-tunnel-reminder",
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
        timeout: 10000,
      },
      (proxyRes) => {
        const chunks = [];
        proxyRes.on("data", (chunk) => chunks.push(chunk));
        proxyRes.on("end", () => {
          const body = Buffer.concat(chunks);

          process.stdout.write(
            `     ← ${proxyRes.statusCode} (${body.length}b) ${body.toString("utf8").slice(0, 200)}\n`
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
      process.stderr.write(`  ✗ Controller timeout after 10s\n`);
      proxyReq.destroy();
      if (!res.headersSent) {
        res.writeHead(504);
        res.end(JSON.stringify({ error: "Controller timed out" }));
      }
    });

    proxyReq.on("error", (err) => {
      process.stderr.write(`  ✗ Proxy error: ${err.message}\n`);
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
  console.log("║        ResiSync — UniFi Bridge                       ║");
  console.log("╠══════════════════════════════════════════════════════╣");
  console.log(`║  Proxy → ${CONTROLLER.padEnd(43)} ║`);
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

  // Spawn ngrok with log=false to suppress the terminal UI; we detect status via its local API
  const ng = spawn(
    "ngrok",
    ["http", `--url=${NGROK_DOMAIN}`, String(PORT), "--log=false"],
    { shell: true, stdio: "ignore" }
  );

  ng.on("close", (code) => {
    console.error("\nngrok stopped" + (code !== 0 ? " with error" : "") + ". Re-run: node start.js --ngrok " + NGROK_DOMAIN);
  });

  // Poll ngrok's local web API until the tunnel is live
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
            console.log("║  Set UNIFI_HOST to this URL once — it never changes. ║");
            console.log("╚══════════════════════════════════════════════════════╝\n");
            console.log("Waiting for requests (leave this window open)...\n");
          }
        } catch (_) {}
      });
    }).on("error", () => {}); // ngrok API not ready yet — keep polling
  }, 1000);
}

function startLocaltunnel() {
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
      console.log("║  ⚠  This URL changes every restart. For a permanent  ║");
      console.log("║     URL see the Bridge Setup page in the app.        ║");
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
