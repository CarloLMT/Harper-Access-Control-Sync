# ResiSync Local UniFi Proxy

Run this on any Windows PC that is on the **same local network** as your UniFi controller. It bridges Replit (cloud) to your local UniFi Access API.

## One-time setup (10 minutes)

### 1. Install Node.js
Download from https://nodejs.org → choose **LTS** → run installer, accept all defaults.

### 2. Install ngrok
Download from https://ngrok.com/download → Windows → unzip `ngrok.exe` to your Desktop or `C:\ngrok\`.

Sign up for a free ngrok account at https://ngrok.com, then run this once to link your account:
```
ngrok config add-authtoken YOUR_NGROK_TOKEN
```

### 3. Set your environment variables
Open **Command Prompt** (`Win + R` → type `cmd` → Enter) and run:

```cmd
set UNIFI_CONTROLLER=https://192.168.1.1
set UNIFI_API_TOKEN=3v6T9tnBG92xg1R_hzXzvBuIeVl7JpFO
```

> Replace `192.168.1.1` with your actual UniFi controller's local IP if different.

### 4. Start the proxy
In the same Command Prompt window, navigate to this folder and run:

```cmd
node proxy.js
```

You should see:
```
║  Listening on  : http://localhost:8099
║  Forwarding to : https://192.168.1.1
```

### 5. Start ngrok tunnel (in a NEW Command Prompt window)
```cmd
ngrok http 8099
```

ngrok will show a public URL like:
```
Forwarding  https://abc123.ngrok-free.app -> http://localhost:8099
```

### 6. Update Replit secrets
Copy the ngrok URL (e.g. `abc123.ngrok-free.app`) and update the `UNIFI_HOST` secret in Replit to that value.

## Keep it running
Leave both Command Prompt windows open while using the app. The ngrok URL changes each time you restart (free plan), so you'll need to update `UNIFI_HOST` again if you restart ngrok.

To avoid this, pin a static domain in ngrok (free accounts get one static domain).
