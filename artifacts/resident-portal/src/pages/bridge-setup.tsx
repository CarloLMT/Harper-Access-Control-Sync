import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Download, Monitor, Wifi, CheckCircle } from "lucide-react";

export default function BridgeSetup() {
  return (
    <Layout>
      <div className="max-w-2xl space-y-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">UniFi Bridge Setup</h1>
          <p className="text-muted-foreground mt-2">
            Connect this app to your Harpers Preserve UniFi controller to enable live gate data and resident sync.
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Monitor className="w-5 h-5 text-primary" />
              How it works
            </CardTitle>
            <CardDescription>
              Your UniFi controller is on your local network. This bridge runs on any PC at the property
              and securely connects it to this cloud app — no IT knowledge required.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-3 text-sm flex-wrap">
              <Badge variant="secondary">This App (Cloud)</Badge>
              <span className="text-muted-foreground">→ secure tunnel →</span>
              <Badge variant="secondary">Bridge PC (Property)</Badge>
              <span className="text-muted-foreground">→ local network →</span>
              <Badge variant="secondary">UDM Pro (Controller)</Badge>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Step 1 — Download the bridge files</CardTitle>
            <CardDescription>
              Save both files to the same folder on a Windows PC that stays on at the property (office PC, front desk, etc.)
            </CardDescription>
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
              <Button variant="outline" className="w-full justify-start gap-3">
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
            <CardTitle>Step 2 — Run the bridge</CardTitle>
            <CardDescription>
              On the Windows PC where you saved the files:
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex gap-3">
              <div className="w-7 h-7 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-sm font-bold shrink-0">1</div>
              <div>
                <p className="font-medium text-sm">Make sure Node.js is installed</p>
                <p className="text-sm text-muted-foreground">Download from <a href="https://nodejs.org" target="_blank" rel="noreferrer" className="underline">nodejs.org</a> if not already installed</p>
              </div>
            </div>
            <div className="flex gap-3">
              <div className="w-7 h-7 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-sm font-bold shrink-0">2</div>
              <div>
                <p className="font-medium text-sm">Double-click <code className="bg-muted px-1 rounded text-xs">START-BRIDGE.bat</code></p>
                <p className="text-sm text-muted-foreground">A window opens and starts automatically — wait about 10 seconds</p>
              </div>
            </div>
            <div className="flex gap-3">
              <div className="w-7 h-7 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-sm font-bold shrink-0">3</div>
              <div>
                <p className="font-medium text-sm">Copy the URL it prints</p>
                <p className="text-sm text-muted-foreground">It will look like <code className="bg-muted px-1 rounded text-xs">https://happy-lion-42.loca.lt</code></p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Step 3 — Connect to Replit</CardTitle>
            <CardDescription>
              In Replit, go to the Secrets tab and update <code className="bg-muted px-1 rounded text-xs">UNIFI_HOST</code> to the URL from Step 2.
              The app will immediately start pulling live gate data.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <CheckCircle className="w-4 h-4 text-green-500" />
              Keep the bridge window open while using the app
            </div>
            <div className="flex items-center gap-2 text-sm text-muted-foreground mt-1">
              <Wifi className="w-4 h-4 text-primary" />
              The bridge PC must be on the same network as the UDM Pro
            </div>
          </CardContent>
        </Card>
      </div>
    </Layout>
  );
}
