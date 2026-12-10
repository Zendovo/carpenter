import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { deckDesignRequest, type DesignDocument } from "../api.js";

export default function DeckDesignDialog({ projectId, editingLocked, onClose }: {
  projectId?: string;
  editingLocked: boolean;
  onClose: () => void;
}) {
  const title = projectId ? "Project design" : "Design guidelines";
  const [document, setDocument] = useState<DesignDocument>();
  const [markdown, setMarkdown] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    deckDesignRequest(projectId).then((result) => {
      if (!active) return;
      setDocument(result);
      setMarkdown(result.markdown);
    }).catch((err: Error) => {
      if (active) setError(err.message);
    });
    return () => { active = false; };
  }, [projectId, loadAttempt]);

  async function save() {
    if (!document) return;
    setSaving(true);
    setError("");
    try {
      await deckDesignRequest(projectId, { markdown, revision: document.revision });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save design text.");
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <div className="modalback" onKeyDown={(event) => {
      if (event.key === "Escape" && !saving) onClose();
    }}>
      <form className="chartpanel design-panel" role="dialog" aria-modal="true" aria-label={title}
        onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="charthead">
          <div className="charttitle">{title}</div>
          <button className="iconbtn" type="button" title="Close" disabled={saving} onClick={onClose}>
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>
        <p>{projectId
          ? "Edit the visual direction the agent follows for this deck. Changes guide future edits."
          : "Edit the reusable direction the agent follows when designing presentations."}</p>
        {document && <textarea autoFocus aria-label={`${title} Markdown`} value={markdown}
          disabled={saving || editingLocked} onChange={(event) => setMarkdown(event.target.value)} />}
        {editingLocked && <p role="status">Editing is available after the agent finishes.</p>}
        {error && <p role="alert">{error}</p>}
        <div className="chartfoot">
          {error && <button type="button" className="btn ghost" disabled={saving}
            onClick={() => {
              setError("");
              setDocument(undefined);
              setLoadAttempt((previous) => previous + 1);
            }}>{document ? "Discard draft and reload" : "Retry"}</button>}
          <button type="submit" className="btn primary"
            disabled={!document || document.markdown === markdown || saving || editingLocked}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>,
    window.document.body,
  );
}
