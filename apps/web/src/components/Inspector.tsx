import { setBackground } from "../actions.js";
import { useStore } from "../state/store.js";

/** Inline selection inspector that lives in the floating stage toolbar. */
export default function Inspector() {
  const selectedId = useStore((s) => s.selectedId);
  const doc = useStore((s) => s.slideDocs[s.activeSlide]?.doc);
  const el = selectedId ? doc?.elements.find((e) => e.id === selectedId) : undefined;

  if (!el) return <span className="selhint">Select an element</span>;

  return (
    <div className="inspector">
      <span className="selid">#{el.id}</span>
      <span className="selmeta">
        {el.type} · {el.box.w}×{el.box.h} · {el.box.x},{el.box.y}
      </span>
      {el.type === "image" ? (
        <button className="mini" onClick={() => void setBackground(el.src)}>
          Use as BG
        </button>
      ) : null}
    </div>
  );
}
