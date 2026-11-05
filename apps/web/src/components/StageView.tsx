import { useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent, PointerEvent as ReactPointerEvent } from "react";
import type { Box, Paragraph, Point, ShapeKind, SlotStyle } from "@carpenter/dialect";
import { deckTheme, findSlot, slideLayout } from "@carpenter/dialect";
import { fontFamilyCss } from "@carpenter/fonts";
import { renderSlide } from "@carpenter/renderer";
import { assetUrl } from "../api.js";
import { addImage, addShape, moveBox, replaceParagraphs } from "../actions.js";
import { useStore } from "../state/store.js";
import { addToChat } from "../ui.js";
import AnnotationEditor from "./AnnotationEditor.js";

interface DragState {
  idx: number;
  slideId: string;
  mode: "move" | "resize";
  startX: number;
  startY: number;
  box: Box;
  live: Box;
  el: HTMLElement;
  pointerId: number;
  moved: boolean;
}

interface EditState {
  idx: number;
  id: string;
  text: string;
  original: string;
  box: Box;
  size: number;
  fontFamily: string;
  fontWeight: number;
  fontStyle: "normal" | "italic";
  style?: SlotStyle;
}

interface DrawState {
  kind: ShapeKind;
  points: Point[];
  pointerId?: number;
}

const DRAG_LINES = new Set<ShapeKind>(["line", "arrow", "elbow", "curve"]);

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function applyBox(el: HTMLElement, box: Box): void {
  el.style.left = `${box.x}px`;
  el.style.top = `${box.y}px`;
  el.style.width = `${box.w}px`;
  el.style.height = `${box.h}px`;
}

export default function StageView() {
  const projectId = useStore((s) => s.projectId);
  const active = useStore((s) => s.activeSlide);
  const doc = useStore((s) => s.slideDocs[s.activeSlide]?.doc);
  const selectedId = useStore((s) => s.selectedId);
  const annotations = useStore((s) => s.annotations);
  const manifest = useStore((s) => s.manifest);
  const drawTool = useStore((s) => s.drawTool);
  const hostRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const drawRef = useRef<DrawState | null>(null);
  const editDoneRef = useRef(false);
  const pressedIdRef = useRef<string | null>(null);
  const [scale, setScale] = useState(0.5);
  const [fileOver, setFileOver] = useState(false);
  const [editing, setEditing] = useState<EditState | null>(null);
  const [preview, setPreview] = useState<{ kind: ShapeKind; points: Point[] } | null>(null);
  const [annotatingId, setAnnotatingId] = useState<string | null>(null);

  const selected = selectedId ? doc?.elements.find((e) => e.id === selectedId) : undefined;
  const annotation = selected
    ? annotations.find((a) => a.slide === active + 1 && a.elementId === selected.id)
    : undefined;
  const annotated = !!annotation;

  const html = useMemo(
    () =>
      doc && projectId
        ? renderSlide(doc, active, {
            srcResolver: (src) => assetUrl(projectId, src),
            deck: manifest ?? undefined,
          })
        : "",
    [doc, active, projectId, manifest],
  );

  useEffect(() => {
    if (hostRef.current) hostRef.current.innerHTML = html;
  }, [html]);

  // Selection outline + a single bottom-right resize handle.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.querySelectorAll(".el.selected").forEach((el) => el.classList.remove("selected"));
    host.querySelectorAll(".rz-handle").forEach((el) => el.remove());
    if (!selectedId || editing) return;
    const el = host.querySelector<HTMLElement>(`[data-id="${CSS.escape(selectedId)}"]`);
    if (!el) return;
    el.classList.add("selected");
    const handle = document.createElement("div");
    handle.className = "rz-handle";
    el.appendChild(handle);
  }, [html, selectedId, editing]);

  useEffect(() => {
    setAnnotatingId(null);
  }, [selectedId]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const fit = () => {
      const w = Math.max(1, el.clientWidth - 48);
      const h = Math.max(1, el.clientHeight - 48);
      setScale(Math.min(1, w / 1280, h / 720));
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => ro.disconnect();
  }, []);

  function openAnnotation(): void {
    if (selected) setAnnotatingId(selected.id);
  }

  function beginDrag(e: ReactPointerEvent<HTMLDivElement>): void {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    const el = target.closest(".el") as HTMLElement | null;

    // Empty canvas click clears selection. Selection itself happens on pointerdown:
    // pointer capture retargets the later `click` to the stage, so it can't be trusted.
    if (!el || !doc) {
      if (!editing) useStore.getState().select(null);
      return;
    }
    const idx = Number(el.dataset.elIdx);
    const d = doc.elements[idx];
    if (!d) return;

    pressedIdRef.current = d.id;
    useStore.getState().select(d.id);
    if (editing) return;

    const mode: DragState["mode"] = target.closest(".rz-handle") ? "resize" : "move";
    dragRef.current = {
      idx,
      slideId: doc.id,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      box: { ...d.box },
      live: { ...d.box },
      el,
      pointerId: e.pointerId,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  function stagePoint(e: ReactPointerEvent<HTMLDivElement>): Point {
    const rect = hostRef.current!.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1280, (e.clientX - rect.left) / scale)),
      y: Math.max(0, Math.min(720, (e.clientY - rect.top) / scale)),
    };
  }

  function beginDraw(e: ReactPointerEvent<HTMLDivElement>): void {
    if (!drawTool || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const p = stagePoint(e);

    if (drawTool === "polyline") {
      const points = drawRef.current?.kind === "polyline" ? [...drawRef.current.points, p] : [p];
      drawRef.current = { kind: drawTool, points };
      setPreview({ kind: drawTool, points });
      return;
    }

    drawRef.current = { kind: drawTool, points: [p], pointerId: e.pointerId };
    setPreview({ kind: drawTool, points: [p, p] });
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function moveDraw(e: ReactPointerEvent<HTMLDivElement>): void {
    const d = drawRef.current;
    if (!d) return;
    const p = stagePoint(e);
    if (d.kind === "polyline") {
      if (d.points.length > 0) setPreview({ kind: d.kind, points: [...d.points, p] });
      return;
    }
    if (d.kind === "scribble") {
      const last = d.points[d.points.length - 1]!;
      if (Math.hypot(p.x - last.x, p.y - last.y) < 2) return;
      d.points.push(p);
      setPreview({ kind: d.kind, points: [...d.points] });
      return;
    }
    d.points = [d.points[0]!, p];
    setPreview({ kind: d.kind, points: d.points });
  }

  function finishDraw(d: DrawState): void {
    drawRef.current = null;
    setPreview(null);
    useStore.getState().setDrawTool(null);

    if (d.kind === "polyline" || d.kind === "scribble") {
      const pts = d.points.filter((p, i) => {
        const prev = d.points[i - 1];
        return !prev || Math.hypot(p.x - prev.x, p.y - prev.y) >= 2;
      });
      if (pts.length < 2) return;
      const minX = Math.min(...pts.map((p) => p.x));
      const minY = Math.min(...pts.map((p) => p.y));
      const maxX = Math.max(...pts.map((p) => p.x));
      const maxY = Math.max(...pts.map((p) => p.y));
      const box = {
        x: Math.round(clamp(minX, 0, 1276)),
        y: Math.round(clamp(minY, 0, 716)),
        w: Math.max(4, Math.round(maxX - minX)),
        h: Math.max(4, Math.round(maxY - minY)),
      };
      box.w = Math.min(box.w, 1280 - box.x);
      box.h = Math.min(box.h, 720 - box.y);
      const points = pts.map((p) => ({
        x: clamp((p.x - box.x) / box.w, 0, 1),
        y: clamp((p.y - box.y) / box.h, 0, 1),
      }));
      void addShape(d.kind, { box, points });
      return;
    }

    const start = d.points[0]!;
    const end = d.points[d.points.length - 1]!;
    if (Math.hypot(end.x - start.x, end.y - start.y) < 4) return;
    const box = {
      x: Math.round(Math.min(start.x, end.x)),
      y: Math.round(Math.min(start.y, end.y)),
      w: Math.max(1, Math.round(Math.abs(end.x - start.x))),
      h: Math.max(1, Math.round(Math.abs(end.y - start.y))),
    };
    void addShape(d.kind, {
      box,
      flipH: end.x < start.x,
      flipV: end.y < start.y,
    });
  }

  function endDraw(e: ReactPointerEvent<HTMLDivElement>): void {
    const d = drawRef.current;
    if (!d) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* capture already released */
    }
    if (d.kind === "polyline") return;
    finishDraw(d);
  }

  function finishPolyline(): void {
    const d = drawRef.current;
    if (d?.kind === "polyline") finishDraw(d);
  }

  function cancelDraw(): void {
    drawRef.current = null;
    setPreview(null);
    useStore.getState().setDrawTool(null);
  }

  useEffect(() => {
    if (!drawTool) {
      drawRef.current = null;
      setPreview(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelDraw();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawTool]);

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = (e.clientX - drag.startX) / scale;
    const dy = (e.clientY - drag.startY) / scale;
    if (!drag.moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    drag.moved = true;

    const box = { ...drag.box };
    if (drag.mode === "move") {
      box.x = Math.round(clamp(drag.box.x + dx, 0, 1280 - drag.box.w));
      box.y = Math.round(clamp(drag.box.y + dy, 0, 720 - drag.box.h));
    } else {
      box.w = Math.round(clamp(drag.box.w + dx, 24, 1280 - drag.box.x));
      box.h = Math.round(clamp(drag.box.h + dy, 24, 720 - drag.box.y));
    }
    drag.live = box;
    applyBox(drag.el, box);
  }

  function endDrag(e: ReactPointerEvent<HTMLDivElement>, commit: boolean): void {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    try {
      e.currentTarget.releasePointerCapture(drag.pointerId);
    } catch {
      /* capture already released */
    }
    if (!commit) {
      applyBox(drag.el, drag.box);
      return;
    }
    if (!drag.moved) return;
    const changed = (["x", "y", "w", "h"] as const).some((k) => drag.live[k] !== drag.box[k]);
    if (changed) void moveBox(drag.slideId, drag.idx, drag.live);
  }

  function openEditor(e: React.MouseEvent<HTMLDivElement>): void {
    const id = pressedIdRef.current;
    if (!id || !doc) return;
    const idx = doc.elements.findIndex((el) => el.id === id);
    const d = doc.elements[idx];
    if (!d || d.type !== "text") return;
    e.preventDefault();
    const layout = slideLayout(manifest ?? undefined, doc);
    const slot = findSlot(layout, d.slot);
    const first = d.paragraphs[0]?.runs[0];
    const theme = deckTheme(manifest ?? undefined);
    const fontRef = first?.font ?? slot?.style?.font ?? "minor";
    const text = d.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join("\n");
    editDoneRef.current = false;
    setEditing({
      idx,
      id: d.id,
      text,
      original: text,
      box: { ...d.box },
      size: first?.size ?? slot?.style?.size ?? 20,
      fontFamily: fontFamilyCss(
        fontRef === "major"
          ? theme.fonts.major
          : fontRef === "minor"
            ? theme.fonts.minor
            : fontRef,
      ),
      fontWeight: (first?.bold ?? slot?.style?.bold) ? 700 : 400,
      fontStyle: (first?.italic ?? slot?.style?.italic) ? "italic" : "normal",
      style: slot?.style,
    });
  }

  async function commitEdit(): Promise<void> {
    if (editDoneRef.current) return;
    editDoneRef.current = true;
    const ed = editing;
    setEditing(null);
    if (!ed || !doc || ed.text === ed.original) return;
    const el = doc.elements[ed.idx];
    if (!el || el.type !== "text") return;

    const lines = ed.text.split("\n").filter((l) => l.trim().length > 0);
    if (lines.length === 0) {
      useStore.getState().addChat({ kind: "system", text: "text edit ignored: a text element cannot be empty" });
      return;
    }

    const paragraphs: Paragraph[] = lines.map((line, i) => {
      const base = el.paragraphs[Math.min(i, el.paragraphs.length - 1)] ?? el.paragraphs[0];
      const first = base?.runs[0];
      const style = first
        ? {
            bold: first.bold,
            italic: first.italic,
            underline: first.underline,
            size: first.size,
            color: first.color,
            font: first.font,
          }
        : {
            ...(ed.style?.bold ? { bold: true } : {}),
            ...(ed.style?.italic ? { italic: true } : {}),
            ...(ed.style?.size !== undefined ? { size: ed.style.size } : {}),
            ...(ed.style?.color ? { color: ed.style.color } : {}),
            ...(ed.style?.font ? { font: ed.style.font } : {}),
          };
      const p: Paragraph = { runs: [{ ...style, text: line }] };
      const align = base?.align ?? ed.style?.align;
      if (align) p.align = align;
      if (base?.level !== undefined) p.level = base.level;
      if (base?.bullet) p.bullet = base.bullet;
      if (base?.spaceBefore !== undefined) p.spaceBefore = base.spaceBefore;
      if (base?.spaceAfter !== undefined) p.spaceAfter = base.spaceAfter;
      return p;
    });
    await replaceParagraphs(doc.id, ed.idx, paragraphs);
  }

  async function onDrop(e: DragEvent<HTMLDivElement>): Promise<void> {
    e.preventDefault();
    setFileOver(false);
    const files = [...e.dataTransfer.files].filter(
      (f) => f.type.startsWith("image/") || /\.svg$/i.test(f.name),
    );
    const host = hostRef.current;
    if (!files.length || !host) return;

    // The stage is transform-scaled, so client coords divide back into 1280×720 space.
    const rect = host.getBoundingClientRect();
    const x = (e.clientX - rect.left) / scale;
    const y = (e.clientY - rect.top) / scale;
    for (let i = 0; i < files.length; i++) {
      await addImage(files[i]!, { x: x + i * 24, y: y + i * 24 });
    }
  }

  return (
    <div
      className={`stagewrap ${fileOver ? "dragging" : ""} ${drawTool ? "drawing" : ""}`}
      ref={wrapRef}
      onDragOver={(e) => {
        e.preventDefault();
        setFileOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileOver(false);
      }}
      onDrop={(e) => void onDrop(e)}
    >
      <div className="stageframe" style={{ width: 1280 * scale, height: 720 * scale }}>
        <div
          style={{
            transform: `scale(${scale})`,
            transformOrigin: "top left",
            width: 1280,
            height: 720,
            position: "relative",
          }}
        >
          <div
            ref={hostRef}
            className="stagehost"
            style={{ position: "absolute", inset: 0 }}
            onPointerDown={drawTool ? beginDraw : beginDrag}
            onPointerMove={drawTool ? moveDraw : onPointerMove}
            onPointerUp={drawTool ? endDraw : (e) => endDrag(e, true)}
            onPointerCancel={drawTool ? cancelDraw : (e) => endDrag(e, false)}
            onDoubleClick={drawTool === "polyline" ? finishPolyline : openEditor}
          />
          {preview && preview.points.length > 1 ? (
            <svg
              className="drawpreview"
              viewBox="0 0 1280 720"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <polyline
                points={preview.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                fill="none"
                stroke="#38bdf8"
                strokeWidth={2}
                strokeDasharray="7 5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : null}
          {editing ? (
            <textarea
              className="textedit"
              autoFocus
              spellCheck={false}
              value={editing.text}
              style={{
                left: editing.box.x,
                top: editing.box.y,
                width: editing.box.w,
                height: Math.max(editing.box.h, 48),
                fontSize: editing.size,
                fontFamily: editing.fontFamily,
                fontWeight: editing.fontWeight,
                fontStyle: editing.fontStyle,
              }}
              onChange={(e) => setEditing({ ...editing, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  editDoneRef.current = true;
                  setEditing(null);
                } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void commitEdit();
                }
              }}
              onBlur={() => void commitEdit()}
            />
          ) : null}
        </div>
        {selected ? (
          <div
            className="seltag"
            style={{
              left: selected.box.x * scale,
              top:
                (selected.box.y > 34 ? selected.box.y - 28 : selected.box.y + selected.box.h + 6) *
                scale,
            }}
          >
            <span className="seltagid">
              <span className="material-symbols-outlined">alternate_email</span>#{selected.id}
            </span>
            <button
              type="button"
              className="seltagbtn"
              title={`Add @${selected.id} to chat`}
              aria-label="Add to chat"
              onClick={() => addToChat(selected.id)}
            >
              <span className="material-symbols-outlined">add_comment</span>
            </button>
            <button
              type="button"
              className={`seltagbtn ${annotated ? "active" : ""}`}
              title={annotated ? "Edit annotation" : `Annotate @${selected.id}`}
              aria-label={annotated ? "Edit annotation" : "Annotate"}
              aria-pressed={annotated}
              onClick={openAnnotation}
            >
              <span className="material-symbols-outlined">
                {annotated ? "check" : "sticky_note_2"}
              </span>
            </button>
          </div>
        ) : null}
        {selected && annotatingId === selected.id ? (
          <AnnotationEditor
            key={selected.id}
            elementId={selected.id}
            page={active + 1}
            box={selected.box}
            scale={scale}
            frameW={1280 * scale}
            frameH={720 * scale}
            initialText={annotation?.text ?? ""}
            existing={annotated}
            onClose={() => setAnnotatingId(null)}
          />
        ) : null}
      </div>
      {drawTool ? (
        <div className="drawhint">
          <span className="material-symbols-outlined">
            {drawTool === "polyline" ? "polyline" : drawTool === "scribble" ? "draw" : "gesture"}
          </span>
          {drawTool === "polyline"
            ? "Click points · double-click to finish · Esc to cancel"
            : drawTool === "scribble"
              ? "Drag to scribble · Esc to cancel"
              : "Drag to draw · Esc to cancel"}
          <button onClick={cancelDraw}>Cancel</button>
        </div>
      ) : null}
      <div className="canvasmeta">
        <span>16:9</span>
        <span>•</span>
        <span>1280 × 720</span>
        <span>•</span>
        <span>Fit {Math.round(scale * 100)}%</span>
      </div>
    </div>
  );
}
