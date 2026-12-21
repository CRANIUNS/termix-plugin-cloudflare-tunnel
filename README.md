# Termix Plugin: Cloudflare Tunnels

Bridge Cloudflare Tunnel SSH/TCP hostnames (`wss://<hostname>`) to local loopback TCP ports (`127.0.0.1:<port>`) inside Termix without installing `cloudflared`.

## Features

- Opens local loopback-only (`127.0.0.1`) TCP listeners inside Termix's sandboxed plugin process (`network:sockets`).
- Pipes raw binary frames bidirectionally over `wss://<hostname>` using Termix's shared `ws` package and `pinnedLookup()` SSRF guard from `@termix-ssh/plugin-sdk/net-guard`.
- Buffers early TCP bytes (e.g. `SSH-2.0-...`) until the WebSocket handshake completes.
- Sends WebSocket `ping()` keepalives every 30 seconds to avoid Cloudflare's ~100s idle timeout.
- Encrypts optional Cloudflare Access Service Token secrets (`CF-Access-Client-Secret`) at rest via `ctx.secrets.seal` / `unseal` and never returns plaintext secrets from API routes.

## Development

```bash
npm install
npm run migrations
npm test
npm run typecheck
npm run validate
npm run build
npm run pack
```

## Install on Termix

1. Enable **Settings → General → Plugin developer mode** in Termix.
2. Create an API key in **Settings → API keys**.
3. Run:

```bash
npx termix-plugin dev --server <TERMIX_URL> --key <API_KEY>
```

Or upload the generated `cloudflare-tunnel-1.0.0.tmxplug` file from **Plugins → Install from file**.

## Connecting a Host

After adding a tunnel (e.g. `ssh.example.com` → `127.0.0.1:2222`), create an SSH host in Termix with:

- **Host / IP**: `127.0.0.1`
- **Port**: `2222` (the local port you configured)
- **Username & SSH Key**: your remote server's credentials
