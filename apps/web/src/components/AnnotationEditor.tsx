import { useEffect, useRef, useState } from "react";
import type { Box } from "@carpenter/dialect";
import { useStore } from "../state/store.js";

const WIDTH = 300;
const HEIGHT = 196;
const MAX = 2000;

export default function AnnotationEditor({
  elementId,
  page,
  box,
  scale,
  frameW,
  frameH,
  initialText,
  existing,
  onClose,
}: {
  elementId: string;
  page: number;
  box: Box;
  scale: number;
  frameW: number;
  frameH: number;
  initialText: string;
  existing: boolean;
  onClose: () => void;
}) {
  const [text, setText] = useState(initialText);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, []);

  const tagTop = (box.y > 34 ? box.y - 28 : box.y + box.h + 6) * scale;
  const left = Math.max(8, Math.min(frameW - WIDTH - 8, box.x * scale));
  const above = tagTop - HEIGHT - 6;
  const below = tagTop + 28;
  const top = Math.max(
    8,
    Math.min(frameH - HEIGHT - 8, below + HEIGHT > frameH - 8 && above > 8 ? above : below),
  );

  function save(): void {
    const note = text.trim().slice(0, MAX);
    useStore.getState().addAnnotation({
      slide: page,
      elementId,
      ...(note ? { text: note } : {}),
    });
    onClose();
  }

  function remove(): void {
    useStore.getState().removeAnnotation(page, elementId);
    onClose();
  }

  return (
    <div
      className="annotationeditor"
      style={{ left, top, width: WIDTH }}
      role="dialog"
      aria-label={`Annotate ${elementId}`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="annhead">
        <span className="annicon">
          <span className="material-symbols-outlined">sticky_note_2</span>
        </span>
        <div>
          <b>Annotate #{elementId}</b>
          <span className="annmeta">pg{page} · sent with chat</span>
        </div>
        <button className="annclose" title="Close" aria-label="Close" onClick={onClose}>
          <span className="material-symbols-outlined">close</span>
        </button>
      </div>

      <textarea
        ref={inputRef}
        className="anntext"
        value={text}
        maxLength={MAX}
        placeholder="What should Carpenter know about this element?"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
      />

      <div className="annfoot">
        <span className="anncount">{text.length.toLocaleString()} / 2,000</span>
        <div className="annactions">
          {existing ? (
            <button className="anndelete" onClick={remove}>
              <span className="material-symbols-outlined">delete</span>
              Remove
            </button>
          ) : null}
          <button className="anndone" onClick={save}>
            {text.trim() ? "Save annotation" : "Add reference"}
          </button>
        </div>
      </div>
    </div>
  );
}
