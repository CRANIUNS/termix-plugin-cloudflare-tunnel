import type { lookup as dnsLookup } from "node:dns";
import https from "node:https";
import net, { type Server, type Socket } from "node:net";
import { pinnedLookup } from "@termix-ssh/plugin-sdk/net-guard";
import WebSocket, { type RawData } from "ws";

export type BridgeState = "running" | "stopped" | "error";

export interface TunnelConfig {
  id: number;
  name: string;
  hostname: string;
  localPort: number;
  cfClientId?: string | null;
  cfClientSecret?: string | null;
}

export interface BridgeStatus {
  status: BridgeState;
  activeConnections: number;
  lastError: string | null;
  startedAt: number | null;
}

export interface TunnelBridgeManagerOptions {
  keepaliveIntervalMs?: number;
  /** Override outbound WebSocket URL builder (for tests). Defaults to wss://<hostname>. */
  buildWsUrl?: (config: TunnelConfig) => string;
  /** Override DNS lookup function (for tests). Defaults to pinnedLookup() SSRF guard. */
  wsLookup?: typeof dnsLookup | null;
  /** Called when a connection or bridge error occurs (optional logging hook). */
  onError?: (tunnelId: number, error: Error) => void;
}

interface ActivePair {
  socket: Socket;
  ws: WebSocket;
  cleanup: () => void;
}

interface BridgeInstance {
  config: TunnelConfig;
  server: Server | null;
  status: BridgeState;
  lastError: string | null;
  startedAt: number | null;
  connections: Set<ActivePair>;
}

const DEFAULT_KEEPALIVE_MS = 30_000;
const HOSTNAME_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Strips protocol schemes (http/https/ws/wss) and any path/query/hash suffix,
 * lowercases, and validates strict DNS hostname syntax.
 */
export function normalizeHostname(raw: string): string {
  if (typeof raw !== "string") {
    throw new Error("Hostname must be a string");
  }
  let value = raw.trim();
  value = value.replace(/^(?:wss?|https?):\/\//i, "");
  value = value.split(/[/?#]/, 1)[0] ?? "";
  value = value.replace(/\.+$/, "").toLowerCase();

  if (!value || !HOSTNAME_RE.test(value)) {
    throw new Error(
      "Invalid hostname. Provide a domain like ssh.example.com without port, credentials, or path.",
    );
  }
  return value;
}

/**
 * Validates that a local loopback port is an integer within 1024..65535.
 */
export function validateLocalPort(raw: unknown): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string"
        ? Number(raw.trim())
        : NaN;
  if (!Number.isInteger(num) || num < 1024 || num > 65535) {
    throw new Error("Local port must be an integer between 1024 and 65535.");
  }
  return num;
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

const STOPPED_STATUS: BridgeStatus = {
  status: "stopped",
  activeConnections: 0,
  lastError: null,
  startedAt: null,
};

export class TunnelBridgeManager {
  private readonly instances = new Map<number, BridgeInstance>();
  private readonly keepaliveIntervalMs: number;
  private readonly buildWsUrl: (config: TunnelConfig) => string;
  private readonly wsLookup: typeof dnsLookup | null;
  private readonly onError?: (tunnelId: number, error: Error) => void;

  constructor(options: TunnelBridgeManagerOptions = {}) {
    this.keepaliveIntervalMs =
      options.keepaliveIntervalMs ?? DEFAULT_KEEPALIVE_MS;
    this.buildWsUrl =
      options.buildWsUrl ?? ((config) => `wss://${config.hostname}`);
    this.wsLookup =
      options.wsLookup === undefined
        ? (pinnedLookup() as unknown as typeof dnsLookup)
        : options.wsLookup;
    this.onError = options.onError;
  }

  async start(config: TunnelConfig): Promise<void> {
    await this.stop(config.id);

    const instance: BridgeInstance = {
      config,
      server: null,
      status: "stopped",
      lastError: null,
      startedAt: null,
      connections: new Set(),
    };
    this.instances.set(config.id, instance);

    const server = net.createServer((socket) => {
      this.handleConnection(instance, socket);
    });
    instance.server = server;

    await new Promise<void>((resolve, reject) => {
      const onListenError = (err: Error) => {
        instance.status = "error";
        instance.lastError = err.message;
        instance.server = null;
        this.onError?.(config.id, err);
        reject(err);
      };

      server.once("error", onListenError);
      server.listen(config.localPort, "127.0.0.1", () => {
        server.removeListener("error", onListenError);
        server.on("error", (err: Error) => {
          instance.status = "error";
          instance.lastError = err.message;
          this.onError?.(config.id, err);
        });
        instance.status = "running";
        instance.lastError = null;
        instance.startedAt = Date.now();
        resolve();
      });
    });
  }

  async stop(id: number): Promise<void> {
    const instance = this.instances.get(id);
    if (!instance) return;

    for (const pair of [...instance.connections]) {
      pair.cleanup();
    }

    const server = instance.server;
    instance.server = null;
    instance.status = "stopped";
    instance.startedAt = null;
    instance.lastError = null;

    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  }

  async stopAll(): Promise<void> {
    const ids = [...this.instances.keys()];
    await Promise.all(ids.map((id) => this.stop(id)));
  }

  getStatus(id: number): BridgeStatus {
    const instance = this.instances.get(id);
    if (!instance) {
      return { ...STOPPED_STATUS };
    }
    return {
      status: instance.status,
      activeConnections: instance.connections.size,
      lastError: instance.lastError,
      startedAt: instance.startedAt,
    };
  }

  getAllStatuses(): Record<number, BridgeStatus> {
    const out: Record<number, BridgeStatus> = {};
    for (const [id, instance] of this.instances.entries()) {
      out[id] = {
        status: instance.status,
        activeConnections: instance.connections.size,
        lastError: instance.lastError,
        startedAt: instance.startedAt,
      };
    }
    return out;
  }

  getSummary(): {
    total: number;
    running: number;
    error: number;
    activeConnections: number;
  } {
    let running = 0;
    let error = 0;
    let activeConnections = 0;
    for (const instance of this.instances.values()) {
      if (instance.status === "running") running += 1;
      if (instance.status === "error") error += 1;
      activeConnections += instance.connections.size;
    }
    return {
      total: this.instances.size,
      running,
      error,
      activeConnections,
    };
  }

  private handleConnection(instance: BridgeInstance, socket: Socket): void {
    // Pause and buffer early TCP bytes (e.g. SSH-2.0-... banner) until WS opens.
    socket.pause();
    socket.setNoDelay(true);

    const headers: Record<string, string> = {};
    const clientId = instance.config.cfClientId?.trim();
    const clientSecret = instance.config.cfClientSecret?.trim();
    if (clientId && clientSecret) {
      headers["CF-Access-Client-Id"] = clientId;
      headers["CF-Access-Client-Secret"] = clientSecret;
    }

    const wsUrl = this.buildWsUrl(instance.config);
    const wsOptions: WebSocket.ClientOptions = {
      headers,
      perMessageDeflate: false,
    };
    if (this.wsLookup && wsUrl.startsWith("wss://")) {
      wsOptions.agent = new https.Agent({
        lookup: this.wsLookup,
        keepAlive: false,
      });
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl, wsOptions);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      instance.lastError = error.message;
      this.onError?.(instance.config.id, error);
      socket.destroy();
      return;
    }

    const pendingChunks: Buffer[] = [];
    let keepaliveTimer: NodeJS.Timeout | null = null;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      pendingChunks.length = 0;
      instance.connections.delete(pair);
      if (!socket.destroyed) {
        socket.destroy();
      }
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        try {
          ws.terminate();
        } catch {
          // Ignore close errors during teardown.
        }
      }
    };

    const pair: ActivePair = { socket, ws, cleanup };
    instance.connections.add(pair);

    ws.on("open", () => {
      if (closed) return;
      for (const chunk of pendingChunks) {
        ws.send(chunk, { binary: true });
      }
      pendingChunks.length = 0;
      socket.resume();

      keepaliveTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.ping();
        }
      }, this.keepaliveIntervalMs);
      keepaliveTimer.unref?.();
    });

    socket.on("data", (chunk: Buffer | string) => {
      if (closed) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(buf, { binary: true });
      } else if (ws.readyState === WebSocket.CONNECTING) {
        pendingChunks.push(buf);
      }
    });

    ws.on("message", (data: RawData) => {
      if (closed || socket.destroyed) return;
      socket.write(rawDataToBuffer(data));
    });

    ws.on("error", (err: Error) => {
      instance.lastError = err.message;
      this.onError?.(instance.config.id, err);
      cleanup();
    });

    ws.on("close", () => {
      cleanup();
    });

    socket.on("error", () => {
      cleanup();
    });

    socket.on("close", () => {
      cleanup();
    });
  }
}
