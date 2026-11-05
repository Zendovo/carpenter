import { useRef, useState } from "react";
import { addChart, addImage, addSlide } from "../actions.js";
import { focusAgent } from "../ui.js";
import ChartDialog from "./ChartDialog.js";
import NotesDialog from "./NotesDialog.js";
import ShapeMenu from "./ShapeMenu.js";
import TransitionDialog from "./TransitionDialog.js";
import Inspector from "./Inspector.js";

const ACCEPT = "image/png,image/jpeg,image/gif,image/svg+xml,.svg";

export default function Toolbar() {
  const imageInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [chartOpen, setChartOpen] = useState(false);
  const [shapeOpen, setShapeOpen] = useState(false);
  const [transitionOpen, setTransitionOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);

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
        <span className="toolbtn active" title="Select tool" aria-label="Select tool">
          <span className="material-symbols-outlined">near_me</span>
        </span>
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
        <button
          className="toolbtn"
          title="Speaker notes"
          disabled={busy}
          onClick={() => setNotesOpen(true)}
        >
          <span className="material-symbols-outlined">sticky_note_2</span>
          <span className="tooltext">Notes</span>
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
      {notesOpen ? <NotesDialog onClose={() => setNotesOpen(false)} /> : null}
    </div>
  );
}
