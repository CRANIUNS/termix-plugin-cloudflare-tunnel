import type { Router } from "express";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import { TunnelBridgeManager } from "./bridge.js";
import { registerRoutes, toTunnelConfig, type TunnelRow } from "./routes.js";
import { tunnels } from "./tables.js";

let activeManager: TunnelBridgeManager | null = null;

export async function activate(ctx: PluginContext): Promise<void> {
  const manager = new TunnelBridgeManager({
    onError: (tunnelId, error) => {
      ctx.log.warn(`Tunnel #${tunnelId} error: ${error.message}`);
    },
  });
  activeManager = manager;

  ctx.disposables.add(async () => {
    await manager.stopAll();
    if (activeManager === manager) {
      activeManager = null;
    }
  });

  const tunnelsTable = await ctx.db.define(tunnels);
  registerRoutes(ctx.http.router<Router>(), ctx, tunnelsTable, manager);

  if (typeof ctx.diagnostics?.provide === "function") {
    ctx.diagnostics.provide({
      title: "Cloudflare Tunnels",
      collect: () => manager.getSummary(),
    });
  }

  // Start auto-start bridges without blocking activation if one port fails.
  try {
    const db = await ctx.db.client<BetterSQLite3Database>();
    const rows = (await db.select().from(tunnelsTable as never)) as TunnelRow[];
    for (const row of rows) {
      const autoStart = row.autoStart === true || row.autoStart === 1;
      if (!autoStart) continue;
      try {
        await manager.start(await toTunnelConfig(ctx, row));
        ctx.log.info(
          `Started tunnel #${row.id} (${row.name}) on 127.0.0.1:${row.localPort}`,
        );
      } catch (err) {
        ctx.log.warn(
          `Failed to auto-start tunnel #${row.id} on port ${row.localPort}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  } catch (err) {
    ctx.log.error(
      "Failed to load auto-start tunnels on activation",
      err instanceof Error ? err : new Error(String(err)),
    );
  }
}

export async function deactivate(): Promise<void> {
  if (activeManager) {
    await activeManager.stopAll();
    activeManager = null;
  }
}
