import {
  boolean,
  defineTable,
  id,
  integer,
  text,
  timestamp,
  varchar,
} from "@termix-ssh/plugin-sdk/db";

// Stored as p_cloudflare_tunnel_tunnels. The prefix comes from the plugin id.
export const tunnels = defineTable("tunnels", {
  id: id(),
  name: varchar(120).notNull(),
  hostname: varchar(255).notNull(),
  localPort: integer().notNull().unique(),
  cfClientId: varchar(255),
  // Sealed at rest with ctx.secrets.seal().
  cfClientSecret: text(),
  autoStart: boolean().notNull().default(true),
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

// termix-plugin migrations reads this list.
export const tables = [tunnels];
