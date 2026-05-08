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

  // Collect request body
  const reqChunks = [];
  req.on("data", (chunk) => reqChunks.push(chunk));
  req.on("end", () => {
    const reqBody = Buffer.concat(reqChunks);

    // Build forwarded headers — pass everything except host
    const fwd = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (k.toLowerCase() !== "host") fwd[k] = v;
    }
    fwd["content-type"] = "application/json";
    fwd["bypass-tunnel-reminder"] = "true";
    if (reqBody.length > 0) fwd["content-length"] = String(reqBody.length);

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
        // Buffer full response body before replying
        const chunks = [];
        proxyRes.on("data", (chunk) => chunks.push(chunk));
        proxyRes.on("end", () => {
          const body = Buffer.concat(chunks);

          process.stdout.write(
            `     ← ${proxyRes.statusCode} (${body.length} bytes) ${body.toString("utf8").slice(0, 200)}\n`
          );

          // Forward headers, strip encoding/length so we set them fresh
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
