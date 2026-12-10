import { useRef, useState } from "react";
import { addChart, addImage, addSlide } from "../actions.js";
import { DRAW_TO_PROMPT_ENABLED } from "../features.js";
import { useStore } from "../state/store.js";
import { focusAgent } from "../ui.js";
import ChartDialog from "./ChartDialog.js";
import ShapeMenu from "./ShapeMenu.js";
import TransitionDialog from "./TransitionDialog.js";
import Inspector from "./Inspector.js";

const ACCEPT = "image/png,image/jpeg,image/gif,image/svg+xml,.svg";

export default function Toolbar() {
  const imageInput = useRef<HTMLInputElement>(null);
  const markupMode = useStore((s) => DRAW_TO_PROMPT_ENABLED && s.markupMode);
  const [busy, setBusy] = useState(false);
  const [chartOpen, setChartOpen] = useState(false);
  const [shapeOpen, setShapeOpen] = useState(false);
  const [transitionOpen, setTransitionOpen] = useState(false);

  async function run(fn: () => Promise<void>): Promise<void> {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stagetoolbar">
      <div className="toolrow">
        <span className={`toolbtn ${markupMode ? "" : "active"}`} title="Select tool" aria-label="Select tool">
          <span className="material-symbols-outlined">near_me</span>
        </span>
        {DRAW_TO_PROMPT_ENABLED ? (
          <button
            className={`toolbtn ${markupMode ? "active" : ""}`}
            title="Draw on the slide to prompt the agent (D)"
            aria-pressed={markupMode}
            onClick={() => useStore.getState().setMarkupMode(!markupMode)}
          >
            <span className="material-symbols-outlined">draw</span>
            <span className="tooltext">Markup</span>
          </button>
        ) : null}
        <button
          className="toolbtn"
          title="Insert image"
          disabled={busy}
          onClick={() => imageInput.current?.click()}
        >
          <span className="material-symbols-outlined">image</span>
          <span className="tooltext">Image</span>
        </button>
        <input
          ref={imageInput}
          type="file"
          accept={ACCEPT}
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void run(() => addImage(file));
          }}
        />
        <button className="toolbtn" title="Add slide" disabled={busy} onClick={() => void run(addSlide)}>
          <span className="material-symbols-outlined">add_box</span>
          <span className="tooltext">Slide</span>
        </button>
        <button className="toolbtn" title="Insert chart" disabled={busy} onClick={() => setChartOpen(true)}>
          <span className="material-symbols-outlined">bar_chart</span>
          <span className="tooltext">Chart</span>
        </button>
        <button className="toolbtn" title="Insert shape or line" disabled={busy} onClick={() => setShapeOpen(true)}>
          <span className="material-symbols-outlined">category</span>
          <span className="tooltext">Shape</span>
        </button>
        <button
          className="toolbtn"
          title="Slide transition"
          disabled={busy}
          onClick={() => setTransitionOpen(true)}
        >
          <span className="material-symbols-outlined">animation</span>
          <span className="tooltext">Transition</span>
        </button>
      </div>
      <div className="toolrow toolrowbottom">
        <Inspector />
        <span className="toolspacer" />
        <button className="toolbtn magic" title="Ask Carpenter about this slide" onClick={() => focusAgent()}>
          <span className="material-symbols-outlined">auto_awesome</span>
          <span className="tooltext">Ask</span>
        </button>
      </div>
      {chartOpen ? <ChartDialog onClose={() => setChartOpen(false)} onInsert={addChart} /> : null}
      {shapeOpen ? <ShapeMenu onClose={() => setShapeOpen(false)} /> : null}
      {transitionOpen ? <TransitionDialog onClose={() => setTransitionOpen(false)} /> : null}
    </div>
  );
}
