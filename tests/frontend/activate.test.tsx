import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import {
  renderWithApp,
  type RenderedPluginApp,
} from "@termix-ssh/plugin-sdk/testing";
import type { PluginManifest } from "@termix-ssh/plugin-sdk/manifest";
import * as plugin from "../../src/frontend/index";
import manifestJson from "../../manifest.json";
import locales from "../../locales/en.json";

const manifest = manifestJson as unknown as PluginManifest;

let rendered: RenderedPluginApp | null = null;

afterEach(async () => {
  await rendered?.deactivate();
  rendered = null;
});

describe(`${manifest.id} activate`, () => {
  it("registers the rail item and tab", async () => {
    rendered = await renderWithApp(plugin, { manifest, locales });
    expect(rendered.registered.tabs()).toEqual(["cloudflare-tunnel"]);
    expect(rendered.registered.railItems()).toEqual([
      expect.objectContaining({
        id: "cloudflare-tunnel",
        permission: "cloudflare-tunnel.manage",
      }),
    ]);
  });

  it("renders configured tunnels and status", async () => {
    rendered = await renderWithApp(plugin, {
      manifest,
      locales,
      api: {
        get: vi.fn(async () => ({
          data: {
            tunnels: [
              {
                id: 1,
                name: "Northflank Harness",
                hostname: "ssh.vaits.tech",
                localPort: 2222,
                listenAddress: "127.0.0.1:2222",
                cfClientId: "abc",
                hasClientSecret: true,
                autoStart: true,
                status: "running",
                activeConnections: 2,
                lastError: null,
                startedAt: Date.now(),
                createdAt: "",
                updatedAt: "",
              },
            ],
          },
        })),
      } as never,
    });

    rendered.renderTab("cloudflare-tunnel", { isVisible: true });
    expect(await screen.findByText("Northflank Harness")).toBeTruthy();
    expect(screen.getByText("wss://ssh.vaits.tech")).toBeTruthy();
    expect(screen.getByText("127.0.0.1:2222")).toBeTruthy();
    expect(screen.getByText(locales.tab.accessTokenConfigured)).toBeTruthy();
  });

  it("submits the create tunnel form", async () => {
    const post = vi.fn(async () => ({ data: {} }));
    rendered = await renderWithApp(plugin, {
      manifest,
      locales,
      api: {
        get: vi.fn(async () => ({ data: { tunnels: [] } })),
        post,
      } as never,
    });

    rendered.renderTab("cloudflare-tunnel", { isVisible: true });
    await screen.findByText(locales.tab.emptyTitle);

    fireEvent.click(screen.getAllByText(locales.tab.add)[0]);
    fireEvent.change(
      screen.getByPlaceholderText(locales.form.namePlaceholder),
      {
        target: { value: "My Harness" },
      },
    );
    fireEvent.change(
      screen.getByPlaceholderText(locales.form.hostnamePlaceholder),
      { target: { value: "ssh.example.com" } },
    );
    fireEvent.click(screen.getByText(locales.form.create));

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        "/tunnels",
        expect.objectContaining({
          name: "My Harness",
          hostname: "ssh.example.com",
          localPort: 2222,
          autoStart: true,
        }),
      );
    });
  });
});
