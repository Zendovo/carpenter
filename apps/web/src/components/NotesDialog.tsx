import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { setSpeakerNotes } from "../actions.js";
import { useStore } from "../state/store.js";

export default function NotesDialog({ onClose }: { onClose: () => void }) {
  const active = useStore((s) => s.activeSlide);
  const doc = useStore((s) => s.slideDocs[s.activeSlide]?.doc);
  const [text, setText] = useState(doc?.notes ?? "");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !busy) {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function save(): Promise<void> {
    setBusy(true);
    try {
      await setSpeakerNotes(text);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modalback" onMouseDown={onClose}>
      <div className="chartpanel notespanel" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Speaker notes">
        <div className="charthead">
          <div className="charttitle">
            <span className="mark">
              <span className="material-symbols-outlined">sticky_note_2</span>
            </span>
            Speaker notes · slide {active + 1}
          </div>
          <button className="iconbtn" title="Close" onClick={onClose}>
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>
        <div className="chartbody">
          <label className="field">
            <span>Notes for this slide</span>
            <textarea
              className="notesarea"
              value={text}
              maxLength={10000}
              autoFocus
              placeholder="What should the presenter say on this slide?"
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <p className="shapehint">
            Saved to the slide and exported to PowerPoint's speaker notes. Use the arrow keys to
            move through slides while presenting.
          </p>
        </div>
        <div className="chartfoot">
          <span className="chartnote">{text.trim().length.toLocaleString()} / 10,000</span>
          <div className="chartactions">
            <button className="btn ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => void save()} disabled={busy}>
              <span className="material-symbols-outlined">check</span>
              Save notes
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
