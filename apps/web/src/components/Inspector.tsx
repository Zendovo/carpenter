import { findSlot, slideLayout } from "@carpenter/dialect";
import { FONT_OPTIONS } from "@carpenter/fonts";
import { setBackground, setTextFont } from "../actions.js";
import { useStore } from "../state/store.js";

/** Inline selection inspector that lives in the floating stage toolbar. */
export default function Inspector() {
  const selectedId = useStore((s) => s.selectedId);
  const manifest = useStore((s) => s.manifest);
  const doc = useStore((s) => s.slideDocs[s.activeSlide]?.doc);
  const el = selectedId ? doc?.elements.find((e) => e.id === selectedId) : undefined;

  if (!el || !doc) return <span className="selhint">Select an element</span>;

  const runs = el.type === "text" ? el.paragraphs.flatMap((p) => p.runs) : [];
  const slot = el.type === "text" ? findSlot(slideLayout(manifest ?? undefined, doc), el.slot) : undefined;
  const explicit = runs.find((r) => r.font)?.font ?? slot?.style?.font;
  const current =
    explicit === "major"
      ? "theme:major"
      : explicit === "minor"
        ? "theme:minor"
        : explicit ?? "default";
  const unknown = explicit && explicit !== "major" && explicit !== "minor" &&
    !FONT_OPTIONS.some((f) => f.family === explicit)
    ? explicit
    : null;

  function changeFont(value: string): void {
    void setTextFont(
      value === "default"
        ? undefined
        : value === "theme:major"
          ? "major"
          : value === "theme:minor"
            ? "minor"
            : value,
    );
  }

  return (
    <div className="inspector">
      <span className="selid">#{el.id}</span>
      <span className="selmeta">
        {el.type} · {el.box.w}×{el.box.h} · {el.box.x},{el.box.y}
      </span>
      {el.type === "text" ? (
        <label className="inspectorfont" title="Font family for this text element">
          <span className="material-symbols-outlined">font_download</span>
          <select value={current} onChange={(e) => changeFont(e.target.value)}>
            <option value="default">Theme default</option>
            <option value="theme:major">Theme heading</option>
            <option value="theme:minor">Theme body</option>
            {unknown ? <option value={unknown}>{unknown}</option> : null}
            {FONT_OPTIONS.map((font) => (
              <option key={font.family} value={font.family}>
                {font.label}
                {font.portable ? " · Office" : ""}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {el.type === "image" ? (
        <button className="mini" onClick={() => void setBackground(el.src)}>
          Use as BG
        </button>
      ) : null}
    </div>
  );
}
