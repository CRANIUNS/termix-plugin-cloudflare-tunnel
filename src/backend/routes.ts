import type { Request, Response, Router } from "express";
import { asc, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import {
  normalizeHostname,
  validateLocalPort,
  type BridgeStatus,
  type TunnelBridgeManager,
  type TunnelConfig,
} from "./bridge.js";

// The table object ctx.db.define hands back. Drizzle's own types are
// per dialect, so the routes treat it loosely.
export type TunnelsTable = any;

export interface TunnelRow {
  id: number;
  name: string;
  hostname: string;
  localPort: number;
  cfClientId: string | null;
  cfClientSecret: string | null;
  autoStart: boolean | number;
  createdAt: string;
  updatedAt: string;
}

export interface PublicTunnel extends BridgeStatus {
  id: number;
  name: string;
  hostname: string;
  localPort: number;
  listenAddress: string;
  cfClientId: string | null;
  hasClientSecret: boolean;
  autoStart: boolean;
  createdAt: string;
  updatedAt: string;
}

function parseId(raw: unknown): number | null {
  const num = typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

function toBool(value: boolean | number | null | undefined): boolean {
  return value === true || value === 1;
}

export function toPublicTunnel(
  row: TunnelRow,
  status: BridgeStatus,
): PublicTunnel {
  return {
    id: row.id,
    name: row.name,
    hostname: row.hostname,
    localPort: row.localPort,
    listenAddress: `127.0.0.1:${row.localPort}`,
    cfClientId: row.cfClientId ?? null,
    hasClientSecret: Boolean(row.cfClientSecret),
    autoStart: toBool(row.autoStart),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    status: status.status,
    activeConnections: status.activeConnections,
    lastError: status.lastError,
    startedAt: status.startedAt,
  };
}

export async function toTunnelConfig(
  ctx: PluginContext,
  row: TunnelRow,
): Promise<TunnelConfig> {
  let cfClientSecret: string | null = null;
  if (row.cfClientSecret) {
    cfClientSecret = await ctx.secrets.unseal(row.cfClientSecret);
  }
  return {
    id: row.id,
    name: row.name,
    hostname: row.hostname,
    localPort: row.localPort,
    cfClientId: row.cfClientId,
    cfClientSecret,
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  const message =
    err instanceof Error
      ? `${err.message} ${(err as { cause?: { message?: string } }).cause?.message ?? ""}`
      : String(err);
  return /unique|duplicate/i.test(message);
}

export function registerRoutes(
  router: Router,
  ctx: PluginContext,
  tunnelsTable: TunnelsTable,
  bridgeManager: TunnelBridgeManager,
): void {
  router.use(ctx.rbac.require("manage") as never);

  const client = () => ctx.db.client<BetterSQLite3Database>();

  const findById = async (id: number): Promise<TunnelRow | null> => {
    const db = await client();
    const rows = (await db
      .select()
      .from(tunnelsTable)
      .where(eq(tunnelsTable.id, id))) as TunnelRow[];
    return rows[0] ?? null;
  };

  /**
   * @openapi
   * /plugin-api/cloudflare-tunnel/tunnels:
   *   get:
   *     summary: List all Cloudflare Tunnel bridges and their live status
   *     tags:
   *       - Cloudflare Tunnels
   *     responses:
   *       200:
   *         description: Configured tunnels with live runtime status (secrets are never returned)
   *       403:
   *         description: Caller lacks cloudflare-tunnel.manage permission
   */
  router.get("/tunnels", async (_req: Request, res: Response) => {
    const db = await client();
    const rows = (await db
      .select()
      .from(tunnelsTable)
      .orderBy(asc(tunnelsTable.id))) as TunnelRow[];
    const tunnels = rows.map((row) =>
      toPublicTunnel(row, bridgeManager.getStatus(row.id)),
    );
    res.json({ tunnels });
  });

  /**
   * @openapi
   * /plugin-api/cloudflare-tunnel/tunnels:
   *   post:
   *     summary: Create a new Cloudflare Tunnel bridge
   *     tags:
   *       - Cloudflare Tunnels
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [name, hostname, localPort]
   *             properties:
   *               name:
   *                 type: string
   *               hostname:
   *                 type: string
   *               localPort:
   *                 type: integer
   *               cfClientId:
   *                 type: string
   *               cfClientSecret:
   *                 type: string
   *               autoStart:
   *                 type: boolean
   *     responses:
   *       201:
   *         description: Tunnel created
   *       400:
   *         description: Invalid tunnel fields
   *       409:
   *         description: Local port is already used by another tunnel
   */
  router.post("/tunnels", async (req: Request, res: Response) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (!name || name.length > 120) {
      return res
        .status(400)
        .json({ error: "Name is required (max 120 characters)." });
    }

    let hostname: string;
    let localPort: number;
    try {
      hostname = normalizeHostname(req.body?.hostname);
      localPort = validateLocalPort(req.body?.localPort);
    } catch (err) {
      return res
        .status(400)
        .json({ error: err instanceof Error ? err.message : "Invalid input" });
    }

    const cfClientId =
      typeof req.body?.cfClientId === "string" && req.body.cfClientId.trim()
        ? req.body.cfClientId.trim()
        : null;
    if (cfClientId && cfClientId.length > 255) {
      return res
        .status(400)
        .json({ error: "CF-Access-Client-Id is too long (max 255)." });
    }

    const rawSecret =
      typeof req.body?.cfClientSecret === "string" &&
      req.body.cfClientSecret.trim()
        ? req.body.cfClientSecret.trim()
        : null;
    const cfClientSecret = rawSecret ? await ctx.secrets.seal(rawSecret) : null;
    const autoStart =
      typeof req.body?.autoStart === "boolean" ? req.body.autoStart : true;
    const now = new Date().toISOString();

    const db = await client();
    const existing = (await db
      .select()
      .from(tunnelsTable)
      .where(eq(tunnelsTable.localPort, localPort))) as TunnelRow[];
    if (existing.length > 0) {
      return res.status(409).json({
        error: `Local port ${localPort} is already configured by another tunnel.`,
      });
    }

    try {
      // No returning(): MySQL does not support it.
      await db.insert(tunnelsTable).values({
        name,
        hostname,
        localPort,
        cfClientId,
        cfClientSecret,
        autoStart,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.persist();
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return res.status(409).json({
          error: `Local port ${localPort} is already configured by another tunnel.`,
        });
      }
      throw err;
    }

    const createdRows = (await db
      .select()
      .from(tunnelsTable)
      .where(eq(tunnelsTable.localPort, localPort))) as TunnelRow[];
    const created = createdRows[0];

    if (created && autoStart) {
      try {
        await bridgeManager.start(await toTunnelConfig(ctx, created));
      } catch (err) {
        ctx.log.warn(
          `Failed to auto-start tunnel ${created.id} on port ${created.localPort}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    res.status(201).json({
      tunnel: toPublicTunnel(created, bridgeManager.getStatus(created.id)),
    });
  });

  /**
   * @openapi
   * /plugin-api/cloudflare-tunnel/tunnels/{id}:
   *   put:
   *     summary: Update an existing Cloudflare Tunnel bridge
   *     tags:
   *       - Cloudflare Tunnels
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: integer
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               name:
   *                 type: string
   *               hostname:
   *                 type: string
   *               localPort:
   *                 type: integer
   *               cfClientId:
   *                 type: string
   *               cfClientSecret:
   *                 type: string
   *               clearClientSecret:
   *                 type: boolean
   *               autoStart:
   *                 type: boolean
   *     responses:
   *       200:
   *         description: Tunnel updated
   *       400:
   *         description: Invalid tunnel id or fields
   *       404:
   *         description: Tunnel not found
   *       409:
   *         description: Local port is already used by another tunnel
   */
  router.put("/tunnels/:id", async (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: "Invalid tunnel id." });
    }

    const existing = await findById(id);
    if (!existing) {
      return res.status(404).json({ error: "Tunnel not found." });
    }

    const name =
      req.body?.name !== undefined
        ? typeof req.body.name === "string"
          ? req.body.name.trim()
          : ""
        : existing.name;
    if (!name || name.length > 120) {
      return res
        .status(400)
        .json({ error: "Name is required (max 120 characters)." });
    }

    let hostname = existing.hostname;
    let localPort = existing.localPort;
    try {
      if (req.body?.hostname !== undefined) {
        hostname = normalizeHostname(req.body.hostname);
      }
      if (req.body?.localPort !== undefined) {
        localPort = validateLocalPort(req.body.localPort);
      }
    } catch (err) {
      return res
        .status(400)
        .json({ error: err instanceof Error ? err.message : "Invalid input" });
    }

    const db = await client();
    if (localPort !== existing.localPort) {
      const conflict = (await db
        .select()
        .from(tunnelsTable)
        .where(eq(tunnelsTable.localPort, localPort))) as TunnelRow[];
      if (conflict.some((row) => row.id !== id)) {
        return res.status(409).json({
          error: `Local port ${localPort} is already configured by another tunnel.`,
        });
      }
    }

    let cfClientId = existing.cfClientId;
    if (req.body?.cfClientId !== undefined) {
      const trimmed =
        typeof req.body.cfClientId === "string"
          ? req.body.cfClientId.trim()
          : "";
      if (trimmed.length > 255) {
        return res
          .status(400)
          .json({ error: "CF-Access-Client-Id is too long (max 255)." });
      }
      cfClientId = trimmed || null;
    }

    let cfClientSecret = existing.cfClientSecret;
    if (req.body?.clearClientSecret === true) {
      cfClientSecret = null;
    } else if (
      typeof req.body?.cfClientSecret === "string" &&
      req.body.cfClientSecret.trim()
    ) {
      cfClientSecret = await ctx.secrets.seal(req.body.cfClientSecret.trim());
    }

    const autoStart =
      typeof req.body?.autoStart === "boolean"
        ? req.body.autoStart
        : toBool(existing.autoStart);
    const updatedAt = new Date().toISOString();

    try {
      await db
        .update(tunnelsTable)
        .set({
          name,
          hostname,
          localPort,
          cfClientId,
          cfClientSecret,
          autoStart,
          updatedAt,
        })
        .where(eq(tunnelsTable.id, id));
      await ctx.db.persist();
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return res.status(409).json({
          error: `Local port ${localPort} is already configured by another tunnel.`,
        });
      }
      throw err;
    }

    const updated = (await findById(id)) as TunnelRow;
    const wasRunning = bridgeManager.getStatus(id).status === "running";
    if (wasRunning) {
      try {
        await bridgeManager.start(await toTunnelConfig(ctx, updated));
      } catch (err) {
        ctx.log.warn(
          `Failed to restart tunnel ${id} after update: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    res.json({
      tunnel: toPublicTunnel(updated, bridgeManager.getStatus(id)),
    });
  });

  /**
   * @openapi
   * /plugin-api/cloudflare-tunnel/tunnels/{id}:
   *   delete:
   *     summary: Stop and delete a Cloudflare Tunnel bridge
   *     tags:
   *       - Cloudflare Tunnels
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: Tunnel deleted
   *       400:
   *         description: Invalid tunnel id
   *       404:
   *         description: Tunnel not found
   */
  router.delete("/tunnels/:id", async (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: "Invalid tunnel id." });
    }

    const existing = await findById(id);
    if (!existing) {
      return res.status(404).json({ error: "Tunnel not found." });
    }

    await bridgeManager.stop(id);
    const db = await client();
    await db.delete(tunnelsTable).where(eq(tunnelsTable.id, id));
    await ctx.db.persist();
    res.json({ success: true });
  });

  /**
   * @openapi
   * /plugin-api/cloudflare-tunnel/tunnels/{id}/start:
   *   post:
   *     summary: Start a Cloudflare Tunnel bridge listener on 127.0.0.1
   *     tags:
   *       - Cloudflare Tunnels
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: Tunnel started
   *       400:
   *         description: Invalid tunnel id
   *       404:
   *         description: Tunnel not found
   *       409:
   *         description: Failed to bind local loopback port
   */
  router.post("/tunnels/:id/start", async (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: "Invalid tunnel id." });
    }

    const row = await findById(id);
    if (!row) {
      return res.status(404).json({ error: "Tunnel not found." });
    }

    try {
      await bridgeManager.start(await toTunnelConfig(ctx, row));
      res.json({
        tunnel: toPublicTunnel(row, bridgeManager.getStatus(id)),
      });
    } catch (err) {
      res.status(409).json({
        error: err instanceof Error ? err.message : "Failed to start bridge.",
        tunnel: toPublicTunnel(row, bridgeManager.getStatus(id)),
      });
    }
  });

  /**
   * @openapi
   * /plugin-api/cloudflare-tunnel/tunnels/{id}/stop:
   *   post:
   *     summary: Stop a running Cloudflare Tunnel bridge
   *     tags:
   *       - Cloudflare Tunnels
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: Tunnel stopped
   *       400:
   *         description: Invalid tunnel id
   *       404:
   *         description: Tunnel not found
   */
  router.post("/tunnels/:id/stop", async (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: "Invalid tunnel id." });
    }

    const row = await findById(id);
    if (!row) {
      return res.status(404).json({ error: "Tunnel not found." });
    }

    await bridgeManager.stop(id);
    res.json({
      tunnel: toPublicTunnel(row, bridgeManager.getStatus(id)),
    });
  });
}
