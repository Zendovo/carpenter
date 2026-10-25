import { useEffect, useRef, useState } from "react";
import { fetchModelCatalog, setModelRequest, type ModelCatalog, type ModelOption } from "../api.js";
import { useStore } from "../state/store.js";
import ModelSettingsDialog from "./ModelSettingsDialog.js";

const FALLBACK_RECOMMENDED: ModelOption[] = [
  { id: "muse-spark-1.3-contributor", name: "Muse", description: "Default · balanced", recommended: true },
  { id: "deepseek-v4.1-flash", name: "DeepSeek v4.1 Flash", description: "Fast reasoning", recommended: true },
  { id: "claude-haiku-5-5", name: "Haiku 5.5", description: "Fast Claude", recommended: true },
  { id: "gpt-6-luna", name: "GPT-6 Luna", description: "Strong tool use", recommended: true },
  { id: "minimax-m3", name: "MiniMax M3", description: "Alternative", recommended: true },
];

function providerLabel(provider: ModelCatalog["provider"] | undefined): string {
  if (provider === "opencode") return "opencode gateway";
  if (provider === "openai") return "openai";
  if (provider === "custom") return "custom endpoint";
  if (provider === "demo") return "demo / no key";
  return "loading";
}

export default function ModelPicker({ compact = false }: { compact?: boolean }) {
  const projectId = useStore((s) => s.projectId);
  const current = useStore((s) => s.model);
  const busy = useStore((s) => s.chatBusy);
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  async function loadCatalog(refresh = false): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      setCatalog(await fetchModelCatalog(refresh));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCatalog((old) => old ?? { provider: "demo", defaultModel: "muse-spark-1.3-contributor", models: FALLBACK_RECOMMENDED, fetched: false });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadCatalog();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const models = catalog?.models ?? FALLBACK_RECOMMENDED;
  const selected = models.find((m) => m.id === current);
  const label = selected?.name ?? current ?? catalog?.defaultModel ?? "Model";
  const recommended = models.filter((m) => m.recommended);
  const others = models.filter((m) => !m.recommended);
  const defaultLabel = models.find((m) => m.id === catalog?.defaultModel)?.name ?? catalog?.defaultModel;

  async function choose(model: ModelOption): Promise<void> {
    if (!projectId || busy || saving || model.available === false) return;
    if (model.id === current) {
      setOpen(false);
      return;
    }
    setSaving(model.id);
    setError(null);
    try {
      const r = await setModelRequest(projectId, model.id);
      useStore.getState().setModel(r.model);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className={`modelpick ${compact ? "compact" : ""}`} ref={rootRef}>
      <button
        className={`modelbtn ${open ? "open" : ""}`}
        title="Choose agent model"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="material-symbols-outlined">memory</span>
        <span className="modelname">{label}</span>
        <span className="material-symbols-outlined chev">expand_more</span>
      </button>

      {open ? (
        <div className="modelmenu">
          <div className="modelmenuhead">
            <span>Agent model</span>
            <button
              className="modelrefresh"
              title="Refresh model list"
              disabled={loading}
              onClick={() => void loadCatalog(true)}
            >
              <span className={`material-symbols-outlined ${loading ? "spinning" : ""}`}>refresh</span>
            </button>
          </div>

          {error ? <div className="modelerror">{error}</div> : null}

          {recommended.length > 0 ? <div className="modelgroup">Recommended</div> : null}
          {recommended.map((m) => (
            <button
              key={m.id}
              className={`modeloption ${current === m.id ? "active" : ""}`}
              disabled={saving !== null || m.available === false}
              onClick={() => void choose(m)}
            >
              <span className="modeltext">
                <span className="modeloptname">{m.name}</span>
                <span className="modeloptid">
                  {m.description ? `${m.description} · ` : ""}
                  {m.id}
                  {m.available === false ? " · unavailable" : ""}
                </span>
              </span>
              {saving === m.id ? (
                <span className="material-symbols-outlined spinning">progress_activity</span>
              ) : current === m.id ? (
                <span className="material-symbols-outlined modelcheckicon">check</span>
              ) : null}
            </button>
          ))}

          {others.length > 0 ? (
            <>
              <div className="modelgroup">
                {recommended.length > 0 ? `More models · ${others.length}` : `Available models · ${others.length}`}
              </div>
              <div className="modelall">
                {others.map((m) => (
                  <button
                    key={m.id}
                    className={`modeloption compact ${current === m.id ? "active" : ""}`}
                    disabled={saving !== null || m.available === false}
                    onClick={() => void choose(m)}
                  >
                    <span className="modeltext">
                      <span className="modeloptname mono">{m.name}</span>
                    </span>
                    {saving === m.id ? (
                      <span className="material-symbols-outlined spinning">progress_activity</span>
                    ) : current === m.id ? (
                      <span className="material-symbols-outlined modelcheckicon">check</span>
                    ) : null}
                  </button>
                ))}
              </div>
            </>
          ) : null}

          <div className="modelfoot">
            <button
              className="modelsettingsbtn"
              onClick={() => {
                setOpen(false);
                setSettingsOpen(true);
              }}
            >
              <span className="material-symbols-outlined">tune</span>
              Model settings
            </button>
            <span className="modelprovider">{providerLabel(catalog?.provider)}</span>
          </div>
          {current && !models.some((m) => m.id === current) ? (
            <div className="modelnote">Current model is not in the endpoint catalog; it may fail on the next run.</div>
          ) : null}
          {catalog?.provider === "demo" && !catalog.error ? (
            <div className="modelnote">
              No provider key is configured. Add one in Model settings to use the catalog.
              {defaultLabel ? ` Default: ${defaultLabel}.` : ""}
            </div>
          ) : null}
          {catalog?.error ? <div className="modelnote">{catalog.error}</div> : null}
          {catalog?.fetched && catalog.provider === "opencode" ? (
            <div className="modelnote">Live catalog · tool support varies outside Recommended.</div>
          ) : null}
        </div>
      ) : null}

      {settingsOpen ? (
        <ModelSettingsDialog
          onClose={() => setSettingsOpen(false)}
          onSaved={() => void loadCatalog(true)}
        />
      ) : null}
    </div>
  );
}
