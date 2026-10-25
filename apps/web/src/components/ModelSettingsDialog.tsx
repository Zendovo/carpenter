import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { fetchModelSettings, saveModelSettingsRequest, type ModelSettingsInfo } from "../api.js";

const KEY_SOURCE_LABEL: Record<ModelSettingsInfo["keySource"], string> = {
  settings: "saved in model settings",
  "opencode-auth": "opencode auth.json",
  env: "environment variable",
  none: "not configured",
};

export default function ModelSettingsDialog({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const [info, setInfo] = useState<ModelSettingsInfo | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchModelSettings()
      .then((settings) => {
        if (!alive) return;
        setInfo(settings);
        setBaseUrl(settings.configuredBaseUrl ?? "");
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function save(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await saveModelSettingsRequest({
        baseUrl: baseUrl.trim() || null,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(clearKey ? { clearApiKey: true } : {}),
      });
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modalback" onMouseDown={onClose}>
      <div className="modelpanel" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Model settings">
        <div className="charthead">
          <div className="charttitle">
            <span className="mark">
              <span className="material-symbols-outlined">tune</span>
            </span>
            Model settings
          </div>
          <button className="iconbtn" title="Close" onClick={onClose}>
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div className="modelbody">
          {!info && !error ? <div className="modelmuted">Loading connection settings…</div> : null}

          <label className="field">
            <span>API URL</span>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={info?.defaultBaseUrl ?? "https://opencode.ai/zen/go/v1"}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <div className="modelhint">
            {info?.configuredBaseUrl
              ? "Custom endpoint saved. Clear this field and save to return to the default."
              : `Using the default endpoint${info ? `: ${info.defaultBaseUrl}` : ""}.`}
          </div>

          <label className="field">
            <span>API key</span>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                if (e.target.value) setClearKey(false);
              }}
              placeholder={
                info?.keySource === "settings"
                  ? "Saved key — leave blank to keep it"
                  : info?.keySource === "opencode-auth"
                    ? "Using opencode auth.json — enter to replace"
                    : info?.keySource === "env"
                      ? "Using an environment key — enter to replace"
                      : "Enter an API key"
              }
              spellCheck={false}
              autoComplete="new-password"
            />
          </label>
          <div className="modelhint">
            Key source: {info ? KEY_SOURCE_LABEL[info.keySource] : "…"}. The key is stored locally on this machine
            and is never sent back to the browser.
          </div>

          {info?.keySource === "settings" ? (
            <label className="modelcheck">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(e) => {
                  setClearKey(e.target.checked);
                  if (e.target.checked) setApiKey("");
                }}
              />
              Remove the saved API key
            </label>
          ) : null}

          {error ? <div className="chartError">{error}</div> : null}
        </div>

        <div className="chartfoot">
          <span className="chartnote">
            {info ? `${info.provider} · ${info.hasApiKey ? "key ready" : "no key"}` : "connection"}
          </span>
          <div className="chartactions">
            <button className="btn ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => void save()} disabled={busy || !info}>
              <span className="material-symbols-outlined">check</span>
              Save settings
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
