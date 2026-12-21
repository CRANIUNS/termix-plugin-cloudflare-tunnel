import {
  Cloud,
  Copy,
  KeyRound,
  Pencil,
  Play,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  useDocsUrl,
  useTranslation,
  type TabProps,
  type TermixApp,
} from "@termix-ssh/plugin-sdk/frontend";
import {
  AddButton,
  BackButton,
  Button,
  Checkbox,
  copyToClipboard,
  EmptyState,
  FormFooter,
  Label,
  ListBadge,
  ListRow,
  LoadingState,
  NumberField,
  PANEL,
  PanelFrame,
  PanelList,
  PanelShell,
  RefreshButton,
  SecretField,
  SectionCard,
  StatusBadge,
  SwitchRow,
  TextField,
} from "@termix-ssh/plugin-sdk/ui";
import { toast } from "sonner";

const TAB_ID = "cloudflare-tunnel";
const POLL_INTERVAL_MS = 5_000;
const DEFAULT_LOCAL_PORT = 2222;
const FORM_ID = "cf-tunnel-form";

export interface TunnelItem {
  id: number;
  name: string;
  hostname: string;
  localPort: number;
  listenAddress: string;
  cfClientId: string | null;
  hasClientSecret: boolean;
  autoStart: boolean;
  status: "running" | "stopped" | "error";
  activeConnections: number;
  lastError: string | null;
  startedAt: number | null;
  createdAt: string;
  updatedAt: string;
}

interface TunnelFormState {
  name: string;
  hostname: string;
  localPort: number;
  cfClientId: string;
  cfClientSecret: string;
  clearClientSecret: boolean;
  autoStart: boolean;
}

function emptyForm(): TunnelFormState {
  return {
    name: "",
    hostname: "",
    localPort: DEFAULT_LOCAL_PORT,
    cfClientId: "",
    cfClientSecret: "",
    clearClientSecret: false,
    autoStart: true,
  };
}

function formFromTunnel(tunnel: TunnelItem): TunnelFormState {
  return {
    name: tunnel.name,
    hostname: tunnel.hostname,
    localPort: tunnel.localPort,
    cfClientId: tunnel.cfClientId ?? "",
    cfClientSecret: "",
    clearClientSecret: false,
    autoStart: tunnel.autoStart,
  };
}

function getApiErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object") {
    const response = (err as { response?: { data?: { error?: string } } })
      .response;
    if (typeof response?.data?.error === "string" && response.data.error) {
      return response.data.error;
    }
    if (err instanceof Error && err.message) {
      return err.message;
    }
  }
  return fallback;
}

function createTab(app: TermixApp) {
  return function CloudflareTunnelsTab({ isVisible }: TabProps) {
    const { t } = useTranslation();
    const docsUrl = useDocsUrl();
    const [tunnels, setTunnels] = useState<TunnelItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [busyId, setBusyId] = useState<number | null>(null);

    const [mode, setMode] = useState<"list" | "create" | "edit">("list");
    const [editing, setEditing] = useState<TunnelItem | null>(null);
    const [form, setForm] = useState<TunnelFormState>(emptyForm);
    const [formError, setFormError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const loadTunnels = useCallback(
      async (silent = false) => {
        if (silent) {
          setRefreshing(true);
        } else {
          setLoading(true);
        }
        try {
          const { data } = await app.api.get<{ tunnels: TunnelItem[] }>(
            "/tunnels",
          );
          setTunnels(Array.isArray(data?.tunnels) ? data.tunnels : []);
          setLoadError(null);
        } catch (err) {
          setLoadError(getApiErrorMessage(err, t("tab.loadError")));
        } finally {
          setLoading(false);
          setRefreshing(false);
        }
      },
      [t],
    );

    useEffect(() => {
      if (!isVisible) return;
      void loadTunnels(false);
      const timer = window.setInterval(() => {
        void loadTunnels(true);
      }, POLL_INTERVAL_MS);
      return () => window.clearInterval(timer);
    }, [isVisible, loadTunnels]);

    const openCreate = () => {
      setEditing(null);
      setForm(emptyForm());
      setFormError(null);
      setMode("create");
    };

    const openEdit = (tunnel: TunnelItem) => {
      setEditing(tunnel);
      setForm(formFromTunnel(tunnel));
      setFormError(null);
      setMode("edit");
    };

    const closeForm = () => {
      setMode("list");
      setEditing(null);
      setFormError(null);
    };

    const handleSubmit = async (event?: FormEvent) => {
      event?.preventDefault();
      const name = form.name.trim();
      const hostname = form.hostname.trim();
      const localPort = Number(form.localPort);
      if (
        !name ||
        !hostname ||
        !Number.isInteger(localPort) ||
        localPort < 1024 ||
        localPort > 65535
      ) {
        setFormError(t("form.validationError"));
        return;
      }

      setSaving(true);
      setFormError(null);
      try {
        if (mode === "create") {
          await app.api.post("/tunnels", {
            name,
            hostname,
            localPort,
            cfClientId: form.cfClientId.trim() || undefined,
            cfClientSecret: form.cfClientSecret.trim() || undefined,
            autoStart: form.autoStart,
          });
        } else if (editing) {
          await app.api.put(`/tunnels/${editing.id}`, {
            name,
            hostname,
            localPort,
            cfClientId: form.cfClientId.trim(),
            ...(form.clearClientSecret
              ? { clearClientSecret: true }
              : form.cfClientSecret.trim()
                ? { cfClientSecret: form.cfClientSecret.trim() }
                : {}),
            autoStart: form.autoStart,
          });
        }
        closeForm();
        await loadTunnels(true);
      } catch (err) {
        setFormError(getApiErrorMessage(err, t("tab.actionError")));
      } finally {
        setSaving(false);
      }
    };

    const handleToggle = async (tunnel: TunnelItem) => {
      setBusyId(tunnel.id);
      try {
        const action = tunnel.status === "running" ? "stop" : "start";
        await app.api.post(`/tunnels/${tunnel.id}/${action}`);
      } catch (err) {
        toast.error(getApiErrorMessage(err, t("tab.actionError")));
      } finally {
        setBusyId(null);
        await loadTunnels(true);
      }
    };

    const handleDelete = async (tunnel: TunnelItem) => {
      const confirmed = app.confirm
        ? await app.confirm({
            title: t("tab.deleteTitle"),
            description: t("tab.deleteDescription", { name: tunnel.name }),
            confirmLabel: t("tab.delete"),
            cancelLabel: t("form.cancel"),
            destructive: true,
          })
        : true;
      if (!confirmed) return;

      setBusyId(tunnel.id);
      try {
        await app.api.delete(`/tunnels/${tunnel.id}`);
        await loadTunnels(true);
      } catch (err) {
        toast.error(getApiErrorMessage(err, t("tab.actionError")));
      } finally {
        setBusyId(null);
      }
    };

    const handleCopy = async (address: string) => {
      await copyToClipboard(address);
      toast.success(t("tab.copied"));
    };

    if (mode !== "list") {
      return (
        <PanelFrame>
          <PanelShell
            icon={<Cloud className="size-4" />}
            title={
              mode === "create" ? t("form.createTitle") : t("form.editTitle")
            }
            leading={
              <BackButton onClick={closeForm} label={t("form.cancel")} />
            }
            footer={
              <FormFooter
                form={FORM_ID}
                saveType="submit"
                saving={saving}
                saveLabel={
                  mode === "create" ? t("form.create") : t("form.save")
                }
                cancelLabel={t("form.cancel")}
                onCancel={closeForm}
              />
            }
          >
            <form
              id={FORM_ID}
              onSubmit={(event) => void handleSubmit(event)}
              className="flex flex-col divide-y divide-border"
            >
              <SectionCard
                title={t("tab.title")}
                icon={<Cloud className="size-3.5" />}
              >
                <div className={PANEL.section}>
                  <TextField
                    label={t("form.nameLabel")}
                    placeholder={t("form.namePlaceholder")}
                    value={form.name}
                    onChange={(value) =>
                      setForm((f) => ({ ...f, name: value }))
                    }
                  />
                  <TextField
                    label={t("form.hostnameLabel")}
                    placeholder={t("form.hostnamePlaceholder")}
                    hint={t("form.hostnameHelp")}
                    mono
                    value={form.hostname}
                    onChange={(value) =>
                      setForm((f) => ({ ...f, hostname: value }))
                    }
                  />
                  <NumberField
                    label={t("form.portLabel")}
                    hint={t("form.portHelp")}
                    min={1024}
                    max={65535}
                    value={form.localPort}
                    onChange={(value) =>
                      setForm((f) => ({ ...f, localPort: value }))
                    }
                  />
                  <SwitchRow
                    label={t("form.autoStartLabel")}
                    description={t("form.autoStartDescription")}
                    checked={form.autoStart}
                    onChange={(checked) =>
                      setForm((f) => ({ ...f, autoStart: checked }))
                    }
                  />
                </div>
              </SectionCard>

              <SectionCard
                title={t("form.accessSectionTitle")}
                icon={<KeyRound className="size-3.5" />}
              >
                <div className={PANEL.section}>
                  <p className="text-xs text-muted-foreground">
                    {t("form.accessSectionDescription")}
                  </p>
                  <TextField
                    label={t("form.clientIdLabel")}
                    placeholder={t("form.clientIdPlaceholder")}
                    mono
                    value={form.cfClientId}
                    onChange={(value) =>
                      setForm((f) => ({ ...f, cfClientId: value }))
                    }
                  />
                  <SecretField
                    label={t("form.clientSecretLabel")}
                    placeholder={
                      editing?.hasClientSecret && !form.clearClientSecret
                        ? t("form.clientSecretKeepPlaceholder")
                        : t("form.clientSecretPlaceholder")
                    }
                    disabled={form.clearClientSecret}
                    value={form.cfClientSecret}
                    onChange={(value) =>
                      setForm((f) => ({ ...f, cfClientSecret: value }))
                    }
                  />
                  {editing?.hasClientSecret && (
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id="cf-clear-secret"
                        checked={form.clearClientSecret}
                        onCheckedChange={(checked) =>
                          setForm((f) => ({
                            ...f,
                            clearClientSecret: checked === true,
                            cfClientSecret:
                              checked === true ? "" : f.cfClientSecret,
                          }))
                        }
                      />
                      <Label htmlFor="cf-clear-secret" className="text-xs">
                        {t("form.clearSecretLabel")}
                      </Label>
                    </div>
                  )}
                  {formError && (
                    <p className="text-xs text-destructive">{formError}</p>
                  )}
                </div>
              </SectionCard>
            </form>
          </PanelShell>
        </PanelFrame>
      );
    }

    const runningCount = tunnels.filter(
      (item) => item.status === "running",
    ).length;

    return (
      <PanelFrame>
        <PanelShell
          icon={<Cloud className="size-4" />}
          title={t("tab.title")}
          status={
            tunnels.length > 0
              ? `${runningCount}/${tunnels.length} ${t("tab.status.running").toLowerCase()}`
              : undefined
          }
          actions={
            <div className="flex items-center gap-2">
              <RefreshButton
                onClick={() => void loadTunnels(true)}
                loading={refreshing}
                label={t("tab.refresh")}
              />
              <AddButton label={t("tab.add")} onClick={openCreate} />
            </div>
          }
          docs={docsUrl ?? undefined}
        >
          <div className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
            {t("tab.subtitle")}
          </div>

          {loadError && (
            <div className="border-b border-border px-3 py-2 text-xs text-destructive">
              {loadError}
            </div>
          )}

          {loading ? (
            <LoadingState label={t("tab.loading")} />
          ) : (
            <PanelList
              empty={
                <EmptyState
                  icon={Cloud}
                  title={t("tab.emptyTitle")}
                  hint={t("tab.emptyDescription")}
                  action={
                    <AddButton label={t("tab.add")} onClick={openCreate} />
                  }
                />
              }
            >
              {tunnels.map((tunnel, index) => {
                const isRunning = tunnel.status === "running";
                const isBusy = busyId === tunnel.id;
                return (
                  <ListRow
                    key={tunnel.id}
                    stripe={index}
                    tone={
                      isRunning
                        ? "success"
                        : tunnel.status === "error"
                          ? "destructive"
                          : "muted"
                    }
                    icon={<Cloud className="size-4" />}
                    title={tunnel.name}
                    badges={
                      <>
                        <StatusBadge state={tunnel.status}>
                          {t(`tab.status.${tunnel.status}`)}
                        </StatusBadge>
                        {tunnel.hasClientSecret && (
                          <ListBadge tone="brand">
                            {t("tab.accessTokenConfigured")}
                          </ListBadge>
                        )}
                        {tunnel.autoStart && (
                          <ListBadge tone="muted">
                            {t("tab.autoStartEnabled")}
                          </ListBadge>
                        )}
                      </>
                    }
                    meta={
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs">
                        <span>{`wss://${tunnel.hostname}`}</span>
                        <span>{"→"}</span>
                        <span>{tunnel.listenAddress}</span>
                        <span className="font-sans text-muted-foreground">
                          {t("tab.connections", {
                            count: tunnel.activeConnections,
                          })}
                        </span>
                      </span>
                    }
                    trailing={
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={t("tab.copyAddress")}
                          onClick={() => void handleCopy(tunnel.listenAddress)}
                        >
                          <Copy className="size-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant={isRunning ? "outline" : "default"}
                          disabled={isBusy}
                          onClick={() => void handleToggle(tunnel)}
                        >
                          {isRunning ? (
                            <>
                              <Square className="size-3.5" />
                              <span>{t("tab.stop")}</span>
                            </>
                          ) : (
                            <>
                              <Play className="size-3.5" />
                              <span>{t("tab.start")}</span>
                            </>
                          )}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          aria-label={t("tab.edit")}
                          onClick={() => openEdit(tunnel)}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          aria-label={t("tab.delete")}
                          onClick={() => void handleDelete(tunnel)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    }
                  >
                    {tunnel.lastError && (
                      <p className="mt-1 text-xs text-destructive">
                        {`${t("tab.lastErrorLabel")}: ${tunnel.lastError}`}
                      </p>
                    )}
                  </ListRow>
                );
              })}
            </PanelList>
          )}
        </PanelShell>
      </PanelFrame>
    );
  };
}

export function activate(app: TermixApp): void {
  app.registerRailItem({
    id: TAB_ID,
    icon: Cloud,
    titleKey: "tab.title",
    kind: "tab",
    permission: "manage",
  });
  app.registerTab(TAB_ID, createTab(app), {
    icon: Cloud,
    titleKey: "tab.title",
    singleton: true,
    hostless: true,
  });
}
