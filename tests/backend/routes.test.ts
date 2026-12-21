import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import express, { type Router } from "express";
import {
  createMockCtx,
  createTestDb,
  type MockPluginContext,
  type TestDb,
} from "@termix-ssh/plugin-sdk/testing";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import manifestJson from "../../manifest.json";
import { activate, deactivate } from "../../src/backend/index.js";

const pluginDir = fileURLToPath(new URL("../..", import.meta.url));
const manifest = manifestJson as unknown as PluginManifest;

let db: TestDb;
let mock: MockPluginContext;
let server: http.Server;
let port: number;

async function findFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as AddressInfo;
      srv.close(() => resolve(addr.port));
    });
  });
}

async function setup(permissions: string[]) {
  db = await createTestDb(pluginDir);

  let router: Router | null = null;
  mock = createMockCtx({
    pluginId: manifest.id,
    manifest,
    sandbox: true,
    capabilities: manifest.capabilities,
    db: db.database,
    router: () => (router = express.Router()),
    permissions,
  });
  await activate(mock.ctx);

  const app = express();
  app.use(express.json());
  app.use((_req, _res, next) => {
    mock.setActor("admin-1");
    next();
  });
  app.use((req, res, next) => router!(req, res, next));
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  port = (server.address() as AddressInfo).port;
}

afterEach(async () => {
  await deactivate();
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (db) {
    db.close();
  }
});

async function request(method: string, path: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

describe("tunnels routes", () => {
  beforeEach(async () => {
    await setup(["cloudflare-tunnel.manage"]);
  });

  it("creates, lists without exposing secret, updates, toggles and deletes a tunnel", async () => {
    const localPort = await findFreePort();

    const created = await request("POST", "/tunnels", {
      name: "Northflank Harness",
      hostname: "https://SSH.Vaits.Tech/ssh",
      localPort,
      cfClientId: "client-id-123",
      cfClientSecret: "super-secret-value",
      autoStart: true,
    });

    expect(created.status).toBe(201);
    expect(created.body.tunnel).toMatchObject({
      name: "Northflank Harness",
      hostname: "ssh.vaits.tech",
      localPort,
      listenAddress: `127.0.0.1:${localPort}`,
      cfClientId: "client-id-123",
      hasClientSecret: true,
      autoStart: true,
      status: "running",
    });
    expect(created.body.tunnel.cfClientSecret).toBeUndefined();
    expect(JSON.stringify(created.body)).not.toContain("super-secret-value");

    const id = created.body.tunnel.id;

    // Duplicate port rejected with 409
    const dup = await request("POST", "/tunnels", {
      name: "Duplicate",
      hostname: "other.example.com",
      localPort,
      autoStart: false,
    });
    expect(dup.status).toBe(409);

    // Update name without touching secret -> secret preserved
    const updated = await request("PUT", `/tunnels/${id}`, {
      name: "Harness Renamed",
    });
    expect(updated.status).toBe(200);
    expect(updated.body.tunnel.name).toBe("Harness Renamed");
    expect(updated.body.tunnel.hasClientSecret).toBe(true);
    expect(updated.body.tunnel.status).toBe("running");

    // Stop then start
    const stopped = await request("POST", `/tunnels/${id}/stop`);
    expect(stopped.status).toBe(200);
    expect(stopped.body.tunnel.status).toBe("stopped");

    const started = await request("POST", `/tunnels/${id}/start`);
    expect(started.status).toBe(200);
    expect(started.body.tunnel.status).toBe("running");

    // Clear secret
    const cleared = await request("PUT", `/tunnels/${id}`, {
      clearClientSecret: true,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.tunnel.hasClientSecret).toBe(false);

    // Delete
    const deleted = await request("DELETE", `/tunnels/${id}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ success: true });

    const list = await request("GET", "/tunnels");
    expect(list.body.tunnels).toEqual([]);
  });

  it("rejects invalid hostname or port", async () => {
    const badHost = await request("POST", "/tunnels", {
      name: "Bad",
      hostname: "not a host",
      localPort: 2222,
    });
    expect(badHost.status).toBe(400);

    const badPort = await request("POST", "/tunnels", {
      name: "Bad Port",
      hostname: "ssh.example.com",
      localPort: 22,
    });
    expect(badPort.status).toBe(400);
  });
});

describe("tunnels routes authorization", () => {
  it("refuses callers without cloudflare-tunnel.manage", async () => {
    await setup([]);
    const list = await request("GET", "/tunnels");
    expect(list.status).toBe(403);
  });
});
