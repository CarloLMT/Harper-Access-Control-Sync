import { useState } from "react";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Download, Monitor, Wifi, CheckCircle, AlertTriangle, Zap, Printer, RefreshCw, XCircle, Loader2 } from "lucide-react";
import { useListSites, useTestSiteConnection } from "@workspace/api-client-react";
import type { SiteConnectionTest } from "@workspace/api-client-react";

function SiteTestRow({ site }: { site: { id: number; name: string; host: string; port: number; bridgeHost?: string | null; isActive: boolean } }) {
  const [result, setResult] = useState<SiteConnectionTest | null>(null);
  const { mutate: testSite, isPending } = useTestSiteConnection({
    mutation: {
      onSuccess: (data) => setResult(data),
      onError: () => setResult({ connected: false, message: "Request failed — is the API server running?", siteId: site.id, siteName: site.name }),
    },
  });

  return (
    <div className="flex items-center gap-3 py-3 border-b last:border-0">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-sm">{site.name}</span>
          {!site.isActive && <Badge variant="outline" className="text-xs">inactive</Badge>}
        </div>
        <p className="text-xs text-muted-foreground font-mono truncate">
          {site.bridgeHost ? `${site.bridgeHost} → ` : ""}{site.host}:{site.port}
        </p>
        {result && (
          <p className={`text-xs mt-1 ${result.connected ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
            {result.message}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {result && (
          result.connected
            ? <CheckCircle className="w-4 h-4 text-green-500" />
            : <XCircle className="w-4 h-4 text-red-500" />
        )}
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          disabled={isPending}
          onClick={() => testSite({ siteId: site.id })}
        >
          {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          {isPending ? "Testing…" : result ? "Re-test" : "Test"}
        </Button>
      </div>
    </div>
  );
}

export default function BridgeSetup() {
  const { data: sites, isLoading: sitesLoading } = useListSites();

  return (
    <Layout>
      <div className="max-w-2xl space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">UniFi Bridge Setup</h1>
            <p className="text-muted-foreground mt-2">
              Connect this app to your Harpers Preserve UniFi controller at 192.168.1.1:12445.
            </p>
          </div>
          <a href="/bridge/QUICK-START.html" target="_blank" rel="noreferrer">
            <Button variant="outline" className="gap-2 shrink-0 mt-1">
              <Printer className="w-4 h-4" />
              Print Quick-Start Card
            </Button>
          </a>
        </div>

        {/* ── Live connection status ── */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Wifi className="w-4 h-4 text-primary" />
              Connection Status
            </CardTitle>
            <CardDescription>Test each site to confirm the bridge is reachable</CardDescription>
          </CardHeader>
          <CardContent>
            {sitesLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
                <Loader2 className="w-4 h-4 animate-spin" />
                Loading sites…
              </div>
            ) : !sites || sites.length === 0 ? (
              <p className="text-sm text-muted-foreground py-2">No sites configured yet.</p>
            ) : (
              <div>
                {sites.map((site) => (
                  <SiteTestRow key={site.id} site={site} />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* ── Quick-start banners — one per bridge host ── */}
        {sites && (() => {
          // Group active sites by bridgeHost
          const groups = new Map<string, typeof sites>();
          for (const s of sites) {
            if (!s.isActive || !s.bridgeHost) continue;
            const arr = groups.get(s.bridgeHost) ?? [];
            arr.push(s);
            groups.set(s.bridgeHost, arr);
          }
          if (groups.size === 0) return null;
          return Array.from(groups.entries()).map(([bridgeHost, groupSites]) => {
            const siteArgs = groupSites.map((s) => `--site ${s.slug}:${s.host}:${s.port}`).join(" ");
            const cmd = `node start.js --ngrok ${bridgeHost} ${siteArgs}`;
            const label = groupSites.map((s) => s.name).join(", ");
            return (
              <Card key={bridgeHost} className="border-blue-200 bg-blue-50 dark:bg-blue-950/20 dark:border-blue-900">
                <CardContent className="pt-4 pb-4">
                  <div className="flex items-center justify-between gap-4 flex-wrap">
                    <div className="min-w-0">
                      <p className="font-semibold text-sm text-blue-900 dark:text-blue-200">
                        Bridge configured — {label}
                      </p>
                      <p className="text-xs text-blue-700 dark:text-blue-400 mt-0.5 font-mono break-all">
                        {cmd}
                      </p>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <a href="/bridge/START-BRIDGE.bat" download="START-BRIDGE.bat">
                        <Button size="sm" variant="outline" className="gap-2">
                          <Download className="w-3.5 h-3.5" />
                          START-BRIDGE.bat
                        </Button>
                      </a>
                      <a href="/bridge/start.js" download="start.js">
                        <Button size="sm" variant="outline" className="gap-2">
                          <Download className="w-3.5 h-3.5" />
                          start.js
                        </Button>
                      </a>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          });
        })()}

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Monitor className="w-5 h-5 text-primary" />
              How it works
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-3 text-sm flex-wrap">
              <Badge variant="secondary">This App (Cloud)</Badge>
              <span className="text-muted-foreground">→ secure tunnel →</span>
              <Badge variant="secondary">Bridge PC (Property LAN)</Badge>
              <span className="text-muted-foreground">→ local network →</span>
              <Badge variant="secondary">UDM SE :12445</Badge>
            </div>
            <p className="text-sm text-muted-foreground mt-3">
              A small script runs on any Windows PC on the HOA network. It creates a secure
              HTTP tunnel so this cloud app can reach the controller without opening firewall ports.
            </p>
          </CardContent>
        </Card>

        <Tabs defaultValue="permanent">
          <TabsList className="w-full">
            <TabsTrigger value="permanent" className="flex-1">
              <Zap className="w-4 h-4 mr-2" />
              Permanent Setup (Recommended)
            </TabsTrigger>
            <TabsTrigger value="quicktest" className="flex-1">
              Quick Test
            </TabsTrigger>
          </TabsList>

          {/* ── PERMANENT SETUP ── */}
          <TabsContent value="permanent" className="space-y-4 mt-4">
            <Card className="border-green-200 bg-green-50 dark:bg-green-950/20 dark:border-green-900">
              <CardContent className="pt-4 pb-3">
                <div className="flex items-start gap-2 text-sm text-green-800 dark:text-green-300">
                  <CheckCircle className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>
                    Uses <strong>ngrok</strong> with a free static domain — the URL never changes,
                    runs as a background Windows service, no CMD window needed.
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Step 1 — Get a free ngrok account + static domain</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p>
                  1. Create a free account at{" "}
                  <a href="https://dashboard.ngrok.com/signup" target="_blank" rel="noreferrer" className="underline text-primary">
                    dashboard.ngrok.com
                  </a>
                </p>
                <p>
                  2. Go to <strong>Cloud Edge → Domains</strong> and click <strong>New Domain</strong> — ngrok gives you one free static domain like{" "}
                  <code className="bg-muted px-1 rounded">fox-clear-jay.ngrok-free.app</code>
                </p>
                <p>
                  3. Copy your <strong>Authtoken</strong> from{" "}
                  <a href="https://dashboard.ngrok.com/authtokens" target="_blank" rel="noreferrer" className="underline text-primary">
                    dashboard.ngrok.com/authtokens
                  </a>
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Step 2 — Install ngrok on the bridge PC</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <p>On the Windows PC that will stay on at the property:</p>
                <p>
                  1. Download ngrok from{" "}
                  <a href="https://ngrok.com/download" target="_blank" rel="noreferrer" className="underline text-primary">
                    ngrok.com/download
                  </a>{" "}
                  and extract it somewhere permanent (e.g. <code className="bg-muted px-1 rounded">C:\ngrok\</code>)
                </p>
                <p>2. Open a Command Prompt and run:</p>
                <pre className="bg-muted rounded p-3 text-xs overflow-x-auto">
{`ngrok config add-authtoken YOUR_AUTHTOKEN_HERE`}
                </pre>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Step 3 — Download and run the bridge</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <a href="/bridge/start.js" download="start.js">
                  <Button variant="outline" className="w-full justify-start gap-3 mb-3">
                    <Download className="w-4 h-4" />
                    <div className="text-left">
                      <div className="font-medium">Download start.js</div>
                      <div className="text-xs text-muted-foreground">The bridge proxy script</div>
                    </div>
                  </Button>
                </a>
                <p>Place <code className="bg-muted px-1 rounded">start.js</code> in a permanent folder (e.g. <code className="bg-muted px-1 rounded">C:\resisync-bridge\</code>), then run:</p>
                <pre className="bg-muted rounded p-3 text-xs overflow-x-auto">
{`node start.js --ngrok YOUR-STATIC-DOMAIN.ngrok-free.app`}
                </pre>
                <p className="text-muted-foreground">Replace <code className="bg-muted px-1 rounded">YOUR-STATIC-DOMAIN</code> with the domain from Step 1.</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Step 4 — Set the URL in Replit (once, never again)</CardTitle>
              </CardHeader>
              <CardContent className="text-sm space-y-2">
                <p>
                  In Replit, open <strong>Secrets</strong> and set:
                </p>
                <pre className="bg-muted rounded p-3 text-xs">
{`UNIFI_HOST = YOUR-STATIC-DOMAIN.ngrok-free.app`}
                </pre>
                <p className="text-muted-foreground">
                  Because it's a static domain, this never needs to change — even after reboots.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Step 5 (Optional) — Run as a Windows service</CardTitle>
                <CardDescription>So it auto-starts with Windows and needs no CMD window</CardDescription>
              </CardHeader>
              <CardContent className="text-sm space-y-2">
                <p>Install <a href="https://nssm.cc" target="_blank" rel="noreferrer" className="underline text-primary">NSSM</a> (free Windows service manager), then:</p>
                <pre className="bg-muted rounded p-3 text-xs overflow-x-auto">
{`nssm install ResiSyncBridge "node" "C:\\resisync-bridge\\start.js --ngrok YOUR-DOMAIN.ngrok-free.app"
nssm set ResiSyncBridge AppDirectory "C:\\resisync-bridge"
nssm start ResiSyncBridge`}
                </pre>
                <div className="flex items-start gap-2 text-muted-foreground mt-2">
                  <CheckCircle className="w-4 h-4 mt-0.5 shrink-0 text-green-500" />
                  <span>Bridge now survives reboots automatically. No manual step needed.</span>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* ── QUICK TEST ── */}
          <TabsContent value="quicktest" className="space-y-4 mt-4">
            <Card className="border-yellow-200 bg-yellow-50 dark:bg-yellow-950/20 dark:border-yellow-900">
              <CardContent className="pt-4 pb-3">
                <div className="flex items-start gap-2 text-sm text-yellow-800 dark:text-yellow-300">
                  <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>
                    Uses <strong>localtunnel</strong> — URL changes every restart and the window must
                    stay open. For testing only.
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Step 1 — Download the bridge files</CardTitle>
                <CardDescription>Save both to the same folder on a Windows PC on the HOA network</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <a href="/bridge/start.js" download="start.js">
                  <Button variant="outline" className="w-full justify-start gap-3">
                    <Download className="w-4 h-4" />
                    <div className="text-left">
                      <div className="font-medium">start.js</div>
                      <div className="text-xs text-muted-foreground">The bridge script</div>
                    </div>
                  </Button>
                </a>
                <a href="/bridge/START-BRIDGE.bat" download="START-BRIDGE.bat">
                  <Button variant="outline" className="w-full justify-start gap-3 mt-2">
                    <Download className="w-4 h-4" />
                    <div className="text-left">
                      <div className="font-medium">START-BRIDGE.bat</div>
                      <div className="text-xs text-muted-foreground">Double-click launcher</div>
                    </div>
                  </Button>
                </a>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Step 2 — Run the bridge</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex gap-3">
                  <div className="w-7 h-7 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-sm font-bold shrink-0">1</div>
                  <div>
                    <p className="font-medium text-sm">Make sure Node.js is installed</p>
                    <p className="text-sm text-muted-foreground">Download from <a href="https://nodejs.org" target="_blank" rel="noreferrer" className="underline">nodejs.org</a> if not already</p>
                  </div>
                </div>
                <div className="flex gap-3">
                  <div className="w-7 h-7 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-sm font-bold shrink-0">2</div>
                  <div>
                    <p className="font-medium text-sm">Double-click <code className="bg-muted px-1 rounded text-xs">START-BRIDGE.bat</code></p>
                    <p className="text-sm text-muted-foreground">Wait ~10 seconds for the tunnel URL to appear</p>
                  </div>
                </div>
                <div className="flex gap-3">
                  <div className="w-7 h-7 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-sm font-bold shrink-0">3</div>
                  <div>
                    <p className="font-medium text-sm">Copy the URL it prints</p>
                    <p className="text-sm text-muted-foreground">Looks like <code className="bg-muted px-1 rounded text-xs">https://happy-lion-42.loca.lt</code></p>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Step 3 — Update UNIFI_HOST in Replit</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground mb-3">
                  Open Replit Secrets, set <code className="bg-muted px-1 rounded text-xs">UNIFI_HOST</code> to the localtunnel URL, then restart the API server.
                  You will need to repeat this every time the bridge restarts.
                </p>
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Wifi className="w-4 h-4 text-primary" />
                  Bridge PC must stay on the same network as the UDM SE
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </Layout>
  );
}
