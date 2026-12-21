# Changelog

## 1.0.0

### Added

- Local loopback TCP-to-WebSocket (`wss://`) bridge manager for Cloudflare Tunnel SSH/TCP hostnames
- Support for optional Cloudflare Access Service Token headers (`CF-Access-Client-Id` / `CF-Access-Client-Secret`), encrypted at rest with `ctx.secrets.seal`
- 30-second WebSocket ping keepalive and early TCP byte buffering during WebSocket handshake
- Admin REST API for creating, updating, starting, stopping, and deleting tunnel bridges
- Sidebar tab UI with live status badges, copyable `127.0.0.1:<port>` addresses, active connection counters, and error details
- Database migrations for SQLite, PostgreSQL, and MySQL
