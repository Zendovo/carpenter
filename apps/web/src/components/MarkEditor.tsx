import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { DrawMark, MarkAction, MarkIntent } from "@carpenter/dialect";
import { CONSTRUCTIVE_MARK_ACTIONS, DESTRUCTIVE_MARK_ACTIONS } from "@carpenter/dialect";
import { MARK_COLORS, MARK_INTENT_LABELS } from "@carpenter/renderer";
import { useStore } from "../state/store.js";

const WIDTH = 304;

const ACTION_LABELS: Record<MarkAction, string> = {
  remove: "Remove",
  replace: "Replace",
  rewrite: "Rewrite",
  move: "Move",
  resize: "Resize",
  restyle: "Restyle",
  add: "Add here",
  connect: "Connect",
  emphasize: "Emphasize",
  explain: "Explain",
  change: "Change",
};

export default function MarkEditor({
  mark,
  page,
  scale,
  frameW,
  frameH,
  onClose,
}: {
  mark: DrawMark;
  page: number;
  scale: number;
  frameW: number;
  frameH: number;
  onClose: () => void;
}) {
  const updateMark = useStore((s) => s.updateMark);
  const removeMark = useStore((s) => s.removeMark);
  const [label, setLabel] = useState(mark.label ?? "");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setLabel(mark.label ?? "");
  }, [mark.id, mark.label]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [mark.id]);

  const actions = mark.intent === "destructive" ? DESTRUCTIVE_MARK_ACTIONS : CONSTRUCTIVE_MARK_ACTIONS;

  const left = Math.max(8, Math.min(frameW - WIDTH - 8, mark.box.x * scale));
  const above = mark.box.y * scale - 250;
  const below = (mark.box.y + mark.box.h) * scale + 10;
  const top = Math.max(8, Math.min(frameH - 232, below + 232 > frameH - 8 && above > 8 ? above : below));

  function commitLabel(): void {
    const next = label.trim();
    updateMark(mark.id, next ? { label: next } : { label: undefined });
  }

  function switchIntent(intent: MarkIntent): void {
    const list = intent === "destructive" ? DESTRUCTIVE_MARK_ACTIONS : CONSTRUCTIVE_MARK_ACTIONS;
    const action = mark.action && list.includes(mark.action) ? mark.action : undefined;
    updateMark(mark.id, { intent, action });
  }

  return (
    <div
      className="markeditor"
      style={{ left, top, width: WIDTH }}
      role="dialog"
      aria-label={`Mark ${mark.n} annotations`}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          commitLabel();
          onClose();
        }
      }}
    >
      <div className="mkhead">
        <span className="mknum" style={{ background: MARK_COLORS[mark.intent] }}>
          {mark.n}
        </span>
        <div>
          <b>Mark {mark.n}</b>
          <span className="mkmeta">pg{page} · {MARK_INTENT_LABELS[mark.intent]}</span>
        </div>
        <button className="mkclose" title="Close" aria-label="Close" onClick={() => { commitLabel(); onClose(); }}>
          <span className="material-symbols-outlined">close</span>
        </button>
      </div>

      <div className="mkintents">
        {(["change", "destructive"] as MarkIntent[]).map((intent) => (
          <button
            key={intent}
            className={`mkintent ${mark.intent === intent ? "active" : ""}`}
            style={{ "--mk-color": MARK_COLORS[intent] } as CSSProperties}
            onClick={() => switchIntent(intent)}
            title={MARK_INTENT_LABELS[intent]}
          >
            <span className="mkswatch" style={{ background: MARK_COLORS[intent] }} />
            {MARK_INTENT_LABELS[intent]}
          </button>
        ))}
      </div>

      <div className="mkactions">
        {actions.map((action) => (
          <button
            key={action}
            className={`mkaction ${mark.action === action ? "active" : ""}`}
            onClick={() => updateMark(mark.id, { action: mark.action === action ? undefined : action })}
          >
            {ACTION_LABELS[action]}
          </button>
        ))}
      </div>

      <input
        ref={inputRef}
        className="mkinput"
        value={label}
        maxLength={240}
        placeholder="Add a note (optional)…"
        onChange={(e) => setLabel(e.target.value)}
        onBlur={commitLabel}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitLabel();
          }
        }}
      />

      <div className="mkfoot">
        <button
          className="mkdelete"
          onClick={() => {
            removeMark(mark.id);
            onClose();
          }}
        >
          <span className="material-symbols-outlined">delete</span>
          Delete mark
        </button>
        <button className="mkdone" onClick={() => { commitLabel(); onClose(); }}>
          Done
        </button>
      </div>
    </div>
  );
}
