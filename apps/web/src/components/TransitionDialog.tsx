import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Transition, TransitionType } from "@carpenter/dialect";
import { setTransition } from "../actions.js";
import { useStore } from "../state/store.js";

const TYPES: { value: TransitionType; label: string; icon: string }[] = [
  { value: "none", label: "None", icon: "block" },
  { value: "fade", label: "Fade", icon: "opacity" },
  { value: "push", label: "Push", icon: "open_with" },
  { value: "wipe", label: "Wipe", icon: "gradient" },
  { value: "zoom", label: "Zoom", icon: "zoom_in" },
];

export default function TransitionDialog({ onClose }: { onClose: () => void }) {
  const current = useStore((s) => s.slideDocs[s.activeSlide]?.doc.transition);
  const [type, setType] = useState<TransitionType>(current?.type ?? "none");
  const [direction, setDirection] = useState<NonNullable<Transition["direction"]>>(current?.direction ?? "left");
  const [duration, setDuration] = useState(current?.duration ?? 500);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function apply(): Promise<void> {
    setBusy(true);
    try {
      const t: Transition | null =
        type === "none" ? null : { type, duration, ...(type === "push" || type === "wipe" ? { direction } : {}) };
      await setTransition(t);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  const directional = type === "push" || type === "wipe";

  return createPortal(
    <div className="modalback" onMouseDown={onClose}>
      <div className="transitionpanel" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Slide transition">
        <div className="charthead">
          <div className="charttitle">
            <span className="mark">
              <span className="material-symbols-outlined">animation</span>
            </span>
            Slide transition
          </div>
          <button className="iconbtn" title="Close" onClick={onClose}>
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>
        <div className="transitionbody">
          <div className="transgrid">
            {TYPES.map((t) => (
              <button
                key={t.value}
                className={`transpick ${type === t.value ? "active" : ""}`}
                onClick={() => setType(t.value)}
              >
                <span className="material-symbols-outlined">{t.icon}</span>
                {t.label}
              </button>
            ))}
          </div>
          {directional ? (
            <label className="field">
              <span>Direction</span>
              <select value={direction} onChange={(e) => setDirection(e.target.value as typeof direction)}>
                <option value="left">Left</option>
                <option value="right">Right</option>
                <option value="up">Up</option>
                <option value="down">Down</option>
              </select>
            </label>
          ) : null}
          {type !== "none" ? (
            <label className="field">
              <span>Duration (ms)</span>
              <input
                type="number"
                min={100}
                max={5000}
                step={100}
                value={duration}
                onChange={(e) => setDuration(Math.max(100, Math.min(5000, Number(e.target.value) || 500)))}
              />
            </label>
          ) : null}
          <p className="shapehint">
            Transitions are written to the PPTX and played in Present. PowerPoint quantises duration to fast / medium / slow.
          </p>
        </div>
        <div className="chartfoot">
          <span className="chartnote">Applies to the active slide</span>
          <div className="chartactions">
            <button className="btn ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => void apply()} disabled={busy}>
              <span className="material-symbols-outlined">check</span>
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
