# ResiSync LDAP Directory Server

Exposes Harpers Preserve residents as a live LDAP directory so UniFi **Consolidated People Management** can sync them automatically into Site Manager's People list.

## How it works

```
ResiSync DB → /api/residents → LDAP Server (PC) → ngrok TCP tunnel → UniFi Site Manager
```

UniFi polls the LDAP server on a schedule. Every resident in ResiSync appears in Site Manager within minutes of being added.

---

## One-time setup (~10 minutes)

### 1. Install Node.js (if not already done for the bridge)
Download from https://nodejs.org → choose **LTS** → install with all defaults.

### 2. Install dependencies
Open Command Prompt, navigate to this folder, and run:
```cmd
npm install
```

### 3. Edit `START-LDAP.bat`
Open `START-LDAP.bat` in Notepad and set two values:

```bat
set API_URL=https://YOUR-REPLIT-DOMAIN/api
set BIND_PASSWORD=change-me-to-something-secret
```

- **API_URL** — your ResiSync Replit URL + `/api`  
  (e.g. `https://abc123.replit.dev/api`)
- **BIND_PASSWORD** — make up any password; you'll enter it in UniFi too

### 4. Start the LDAP server
Double-click `START-LDAP.bat`. You should see:
```
║  Listening on   : ldap://0.0.0.0:1389
```

### 5. Start an ngrok TCP tunnel (new Command Prompt window)
```cmd
ngrok tcp 1389
```

ngrok will show something like:
```
Forwarding  tcp://0.tcp.ngrok.io:12345 -> localhost:1389
```

Note that address — you'll need it for UniFi.

### 6. Configure UniFi LDAP

1. Go to **harperspreserve.ui.com → Settings → People & Access**
2. Under **Consolidated People Management**, toggle it **ON**
3. Under **IdP Binding**, select **LDAP**
4. Fill in:

| Field | Value |
|---|---|
| Server URL | `ldap://0.tcp.ngrok.io:12345` *(your ngrok address)* |
| Base DN | `ou=residents,dc=resisync,dc=local` |
| Bind DN | `cn=admin,dc=resisync,dc=local` |
| Bind Password | *(whatever you set in START-LDAP.bat)* |
| User filter | `(objectClass=inetOrgPerson)` |
| Username attribute | `mail` |
| First name attribute | `givenName` |
| Last name attribute | `sn` |

5. Click **Test Connection** — it should say success
6. Click **Save**

UniFi will sync within a few minutes. Residents appear in **Site Manager → People**.

---

## Keeping it running

Leave both windows open (LDAP server + ngrok). If you restart the PC:
1. Double-click `START-LDAP.bat`
2. Run `ngrok tcp 1389` again
3. Update the Server URL in UniFi if the ngrok address changed

> **Tip:** Pin the ngrok TCP address to avoid updating UniFi every restart.  
> In ngrok dashboard → Endpoints → Reserve a TCP address.

---

## Running alongside the bridge

You can run both on the same PC. Use separate Command Prompt windows:

```
Window 1: node ..\unifi-proxy\start.js --ngrok gully-protrude-eliminate.ngrok-free.dev --site palmetto-nvr:192.168.1.107:12445
Window 2: START-LDAP.bat  (LDAP server on port 1389)
Window 3: ngrok tcp 1389  (TCP tunnel for LDAP)
```

---

## Troubleshooting

**"Connection refused" in UniFi test:**
- Check the LDAP server window is still running
- Check the ngrok TCP tunnel window is still running
- Confirm the host:port in UniFi matches what ngrok shows

**Residents not appearing after save:**
- UniFi may take 5–10 minutes for the first sync
- Check the LDAP server window for `SEARCH` log lines — they confirm UniFi is polling

**"Invalid credentials" in UniFi test:**
- Double-check the Bind Password matches exactly between START-LDAP.bat and UniFi
