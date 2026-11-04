import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { ShapeKind } from "@carpenter/dialect";
import { addShape } from "../actions.js";
import { useStore } from "../state/store.js";

const SHAPES: { kind: ShapeKind; label: string; icon: string }[] = [
  { kind: "rect", label: "Rectangle", icon: "crop_square" },
  { kind: "roundRect", label: "Rounded", icon: "rounded_corner" },
  { kind: "ellipse", label: "Ellipse", icon: "circle" },
  { kind: "triangle", label: "Triangle", icon: "change_history" },
  { kind: "diamond", label: "Diamond", icon: "diamond" },
  { kind: "hexagon", label: "Hexagon", icon: "hexagon" },
  { kind: "star5", label: "Star", icon: "star" },
];

const LINES: { kind: ShapeKind; label: string; icon: string }[] = [
  { kind: "line", label: "Line", icon: "horizontal_rule" },
  { kind: "arrow", label: "Arrow", icon: "arrow_right_alt" },
  { kind: "elbow", label: "Elbow connector", icon: "turn_right" },
  { kind: "curve", label: "Curved connector", icon: "gesture" },
  { kind: "polyline", label: "Polyline", icon: "polyline" },
  { kind: "scribble", label: "Scribble", icon: "draw" },
];

const DRAWN = new Set<ShapeKind>(["line", "arrow", "elbow", "curve", "polyline", "scribble"]);

export default function ShapeMenu({ onClose }: { onClose: () => void }) {
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function pick(kind: ShapeKind): Promise<void> {
    if (DRAWN.has(kind)) {
      useStore.getState().setDrawTool(kind);
      onClose();
      return;
    }
    setBusy(true);
    try {
      await addShape(kind);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modalback" onMouseDown={onClose}>
      <div className="shapedialog" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Insert shape or line">
        <div className="charthead">
          <div className="charttitle">
            <span className="mark">
              <span className="material-symbols-outlined">category</span>
            </span>
            Shapes & lines
          </div>
          <button className="iconbtn" title="Close" onClick={onClose}>
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>
        <div className="shapebody">
          <div className="shapegroup">Shapes</div>
          <div className="shapegrid">
            {SHAPES.map((s) => (
              <button key={s.kind} className="shapepick" disabled={busy} onClick={() => void pick(s.kind)}>
                <span className="material-symbols-outlined">{s.icon}</span>
                <span>{s.label}</span>
              </button>
            ))}
          </div>
          <div className="shapegroup">Lines & connectors</div>
          <div className="shapegrid lines">
            {LINES.map((s) => (
              <button key={s.kind} className="shapepick" disabled={busy} onClick={() => void pick(s.kind)}>
                <span className="material-symbols-outlined">{s.icon}</span>
                <span>{s.label}</span>
              </button>
            ))}
          </div>
          <p className="shapehint">
            Line tools draw on the slide. Polyline: click points, double-click to finish. Scribble: drag to draw.
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
