import { useEffect, useRef, useState } from "react";
import { setSpeakerNotes } from "../actions.js";
import { useStore } from "../state/store.js";

export default function SpeakerNotes() {
  const doc = useStore((s) => s.slideDocs[s.activeSlide]?.doc);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(doc?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    setText(doc?.notes ?? "");
  }, [doc?.id, doc?.notes]);

  const current = doc?.notes ?? "";
  const dirty = text.trim() !== current.trim();

  async function save(): Promise<void> {
    if (!dirty || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    const ok = await setSpeakerNotes(text);
    savingRef.current = false;
    setSaving(false);
    if (ok) setText((value) => value.trim());
  }

  function toggle(): void {
    if (open) void save();
    setOpen((value) => !value);
  }

  const preview = current.trim().split(/\r?\n/)[0] ?? "";

  return (
    <section className={`notesbar ${open ? "open" : ""}`}>
      <button
        type="button"
        className="notesbarhead"
        aria-expanded={open}
        title={open ? "Hide speaker notes" : "Show speaker notes"}
        onClick={toggle}
      >
        <span className="material-symbols-outlined">sticky_note_2</span>
        <span className="noteslabel">Speaker notes</span>
        <span className="notespreview">{preview || "No notes for this slide"}</span>
        <span className="notesstatus">
          {saving ? "Saving…" : dirty ? "Unsaved" : current.trim() ? "Saved" : ""}
        </span>
        <span className="material-symbols-outlined chev">expand_more</span>
      </button>
      <div className={`notesbodywrap ${open ? "open" : ""}`} aria-hidden={!open}>
        <div className="notesbodyclip">
          <div className="notesbody">
            <textarea
              className="notesarea"
              tabIndex={open ? undefined : -1}
              value={text}
              maxLength={10000}
              placeholder="What should the presenter say on this slide?"
              onChange={(e) => setText(e.target.value)}
              onBlur={() => void save()}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void save();
                }
              }}
            />
            <div className="notesfoot">
              <span>{text.length.toLocaleString()} / 10,000</span>
              <button className="mini" onClick={() => void save()} disabled={!open || !dirty || saving}>
                {saving ? "Saving…" : "Save notes"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
