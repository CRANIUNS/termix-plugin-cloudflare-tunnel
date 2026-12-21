import net, { type AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import {
  normalizeHostname,
  TunnelBridgeManager,
  validateLocalPort,
} from "../../src/backend/bridge.js";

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

describe("normalizeHostname", () => {
  it("strips protocols, paths, trailing dots and lowercases", () => {
    expect(normalizeHostname("  HTTPS://SSH.Vaits.Tech/path?a=1#b ")).toBe(
      "ssh.vaits.tech",
    );
    expect(normalizeHostname("wss://ssh.craniuns.qzz.io.")).toBe(
      "ssh.craniuns.qzz.io",
    );
    expect(normalizeHostname("http://sub-1.example.com")).toBe(
      "sub-1.example.com",
    );
    expect(normalizeHostname("ws://node.example.org/ssh")).toBe(
      "node.example.org",
    );
  });

  it("rejects invalid hostnames", () => {
    expect(() => normalizeHostname("")).toThrow();
    expect(() => normalizeHostname("localhost")).toThrow();
    expect(() => normalizeHostname("ssh.example.com:22")).toThrow();
    expect(() => normalizeHostname("user:pass@ssh.example.com")).toThrow();
    expect(() => normalizeHostname("bad host.com")).toThrow();
    expect(() => normalizeHostname("-bad.example.com")).toThrow();
  });
});

describe("validateLocalPort", () => {
  it("accepts valid unprivileged ports", () => {
    expect(validateLocalPort(2222)).toBe(2222);
    expect(validateLocalPort("1024")).toBe(1024);
    expect(validateLocalPort(65535)).toBe(65535);
  });

  it("rejects invalid ports", () => {
    expect(() => validateLocalPort(22)).toThrow();
    expect(() => validateLocalPort(1023)).toThrow();
    expect(() => validateLocalPort(65536)).toThrow();
    expect(() => validateLocalPort(2222.5)).toThrow();
    expect(() => validateLocalPort("abc")).toThrow();
  });
});

describe("TunnelBridgeManager", () => {
  let wss: WebSocketServer | null = null;
  let manager: TunnelBridgeManager | null = null;

  afterEach(async () => {
    if (manager) {
      await manager.stopAll();
      manager = null;
    }
    if (wss) {
      await new Promise<void>((resolve) => wss!.close(() => resolve()));
      wss = null;
    }
  });

  it("pipes early TCP bytes as binary WS frames and sends Access headers", async () => {
    const receivedHeaders: Record<string, string | string[] | undefined>[] = [];
    wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => wss!.once("listening", resolve));
    const wsPort = (wss.address() as AddressInfo).port;

    wss.on("connection", (ws, req) => {
      receivedHeaders.push(req.headers);
      ws.on("message", (data, isBinary) => {
        ws.send(data, { binary: isBinary });
      });
    });

    const localPort = await findFreePort();
    manager = new TunnelBridgeManager({
      keepaliveIntervalMs: 5_000,
      wsLookup: null,
      buildWsUrl: () => `ws://127.0.0.1:${wsPort}`,
    });

    await manager.start({
      id: 1,
      name: "Test Tunnel",
      hostname: "ssh.example.com",
      localPort,
      cfClientId: "test-client-id",
      cfClientSecret: "test-client-secret",
    });

    expect(manager.getStatus(1)).toMatchObject({
      status: "running",
      activeConnections: 0,
      lastError: null,
    });

    const payload = Buffer.from("SSH-2.0-OpenSSH_9.9\r\n");
    const echoed = await new Promise<Buffer>((resolve, reject) => {
      const socket = net.createConnection(localPort, "127.0.0.1", () => {
        // Send immediately on connect before WS handshake finishes.
        socket.write(payload);
      });
      const chunks: Buffer[] = [];
      socket.on("data", (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const combined = Buffer.concat(chunks);
        if (combined.length >= payload.length) {
          socket.end();
          resolve(combined);
        }
      });
      socket.on("error", reject);
      setTimeout(() => {
        socket.destroy();
        reject(new Error("Timed out waiting for echoed bytes"));
      }, 3_000);
    });

    expect(echoed.equals(payload)).toBe(true);
    expect(receivedHeaders[0]?.["cf-access-client-id"]).toBe("test-client-id");
    expect(receivedHeaders[0]?.["cf-access-client-secret"]).toBe(
      "test-client-secret",
    );

    // Give close event a tick to decrement activeConnections.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(manager.getStatus(1).activeConnections).toBe(0);

    await manager.stop(1);
    expect(manager.getStatus(1).status).toBe("stopped");
  });

  it("reports an error when the local port is already in use", async () => {
    const blocker = net.createServer();
    await new Promise<void>((resolve) =>
      blocker.listen(0, "127.0.0.1", resolve),
    );
    const busyPort = (blocker.address() as AddressInfo).port;

    manager = new TunnelBridgeManager({
      wsLookup: null,
      buildWsUrl: () => "ws://127.0.0.1:1",
    });

    try {
      await expect(
        manager.start({
          id: 2,
          name: "Busy",
          hostname: "ssh.example.com",
          localPort: busyPort,
        }),
      ).rejects.toThrow();
      expect(manager.getStatus(2).status).toBe("error");
      expect(manager.getStatus(2).lastError).toBeTruthy();
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });
});
