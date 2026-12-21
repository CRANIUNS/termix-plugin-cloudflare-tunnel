Cloudflare Tunnels bridges Cloudflare Tunnel SSH/TCP hostnames (`wss://`) to local loopback TCP ports (`127.0.0.1:<port>`) inside Termix without installing `cloudflared`.

## Turn it on

1. Install **Cloudflare Tunnels** in Termix.
2. Open the **Cloudflare Tunnels** tab from the sidebar.

## Use it

1. Click **New Tunnel**.
2. Enter a **Name**, your **Cloudflare Hostname** (for example `ssh.example.com`), and a **Local Port** (default `2222`).
3. If the hostname is protected by Cloudflare Access, optionally fill in **CF-Access-Client-Id** and **CF-Access-Client-Secret**.
4. Save the tunnel. It starts listening on `127.0.0.1:<port>` automatically when **Auto-start bridge** is enabled.
5. Create an SSH host in Termix pointing to `127.0.0.1` and the configured **Local Port**, using your remote SSH username and key.

Managing tunnels requires the **Manage Cloudflare Tunnels** permission, which is granted to admins by default.
