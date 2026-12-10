import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, DragEvent, PointerEvent as ReactPointerEvent } from "react";
import type {
  Box,
  DrawMark,
  MarkIntent,
  MarkPoint,
  MarkTool,
  Paragraph,
  Point,
  ShapeKind,
  SlotStyle,
} from "@carpenter/dialect";
import {
  bboxOfPoints,
  clampBox,
  connectorGeometry,
  deckTheme,
  findSlot,
  isConnectorShape,
  simplifyPath,
  slideLayout,
} from "@carpenter/dialect";
import { fontFamilyCss } from "@carpenter/fonts";
import { renderMarkupSvg, renderSlide, MARK_COLORS } from "@carpenter/renderer";
import { assetUrl } from "../api.js";
import { addImage, addShape, moveBox, replaceParagraphs } from "../actions.js";
import { DRAW_TO_PROMPT_ENABLED } from "../features.js";
import { useStore } from "../state/store.js";
import { addToChat } from "../ui.js";
import MarkEditor from "./MarkEditor.js";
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

interface MarkState {
  id: string;
  n: number;
  tool: MarkTool;
  intent: MarkIntent;
  slide: number;
  slideId: string;
  start: MarkPoint;
  points: MarkPoint[];
  pointerId: number;
}

const MARK_TOOL_OPTIONS: { tool: MarkTool; icon: string; label: string }[] = [
  { tool: "pen", icon: "draw", label: "Freehand" },
  { tool: "arrow", icon: "arrow_outward", label: "Arrow" },
  { tool: "rect", icon: "crop_square", label: "Box" },
  { tool: "ellipse", icon: "circle", label: "Circle" },
  { tool: "pin", icon: "push_pin", label: "Pin" },
];

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function applyBox(el: HTMLElement, box: Box): void {
  el.style.left = `${box.x}px`;
  el.style.top = `${box.y}px`;
  el.style.width = `${box.w || 1}px`;
  el.style.height = `${box.h || 1}px`;
}

export default function StageView() {
  const projectId = useStore((s) => s.projectId);
  const active = useStore((s) => s.activeSlide);
  const doc = useStore((s) => s.slideDocs[s.activeSlide]?.doc);
  const selectedId = useStore((s) => s.selectedId);
  const annotations = useStore((s) => s.annotations);
  const manifest = useStore((s) => s.manifest);
  const drawTool = useStore((s) => s.drawTool);
  const marks = useStore((s) => s.marks);
  const markupMode = useStore((s) => DRAW_TO_PROMPT_ENABLED && s.markupMode);
  const markIntent = useStore((s) => s.markIntent);
  const markTool = useStore((s) => s.markTool);
  const editingMarkId = useStore((s) => DRAW_TO_PROMPT_ENABLED ? s.editingMarkId : null);
  const hostRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const drawRef = useRef<DrawState | null>(null);
  const markRef = useRef<MarkState | null>(null);
  const editDoneRef = useRef(false);
  const pressedIdRef = useRef<string | null>(null);
  const [scale, setScale] = useState(0.5);
  const [fileOver, setFileOver] = useState(false);
  const [editing, setEditing] = useState<EditState | null>(null);
  const [preview, setPreview] = useState<{ kind: ShapeKind; points: Point[] } | null>(null);
  const [liveMark, setLiveMark] = useState<DrawMark | null>(null);
  const [annotatingId, setAnnotatingId] = useState<string | null>(null);

  const selected = selectedId ? doc?.elements.find((e) => e.id === selectedId) : undefined;
  const annotation = selected
    ? annotations.find((a) => a.slide === active + 1 && a.elementId === selected.id)
    : undefined;
  const annotated = !!annotation;

  const activeMarks = useMemo(
    () =>
      DRAW_TO_PROMPT_ENABLED && doc
        ? marks.filter((m) => (m.slideId ? m.slideId === doc.id : m.slide === active + 1))
        : [],
    [marks, doc, active],
  );
  const editingMark = editingMarkId
    ? activeMarks.find((m) => m.id === editingMarkId)
    : undefined;
  const lastActiveMark = activeMarks.length > 0
    ? activeMarks.reduce((last, m) => (m.n > last.n ? m : last), activeMarks[0]!)
    : undefined;
  const nextMarkNumber = useMemo(
    () => marks.reduce((max, m) => Math.max(max, m.n), 0) + 1,
    [marks],
  );
  const markupSvg = useMemo(() => {
    if (!DRAW_TO_PROMPT_ENABLED) return "";
    const shown = liveMark
      ? [...activeMarks.filter((m) => m.id !== liveMark.id), liveMark]
      : activeMarks;
    return renderMarkupSvg(shown);
  }, [activeMarks, liveMark]);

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
    if (useStore.getState().editingMarkId) useStore.getState().editMark(null);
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

  function boxBetween(a: MarkPoint, b: MarkPoint): Box {
    return clampBox({
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      w: Math.max(1, Math.abs(b.x - a.x)),
      h: Math.max(1, Math.abs(b.y - a.y)),
    });
  }

  function makeLiveMark(st: MarkState, current: MarkPoint): DrawMark {
    let box: Box;
    let points: MarkPoint[] | undefined;
    let from: MarkPoint | undefined;
    let to: MarkPoint | undefined;

    if (st.tool === "pen") {
      points = [...st.points];
      box = bboxOfPoints(points);
    } else if (st.tool === "arrow") {
      from = st.start;
      to = current;
      points = [from, to];
      box = bboxOfPoints(points);
    } else if (st.tool === "pin") {
      box = { x: st.start.x, y: st.start.y, w: 1, h: 1 };
    } else {
      box = boxBetween(st.start, current);
    }

    return {
      id: st.id,
      n: st.n,
      slide: st.slide,
      slideId: st.slideId,
      intent: st.intent,
      tool: st.tool,
      box,
      ...(points ? { points } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    };
  }

  function finishMark(st: MarkState): DrawMark | null {
    const base = {
      id: st.id,
      n: st.n,
      slide: st.slide,
      slideId: st.slideId,
      intent: st.intent,
      tool: st.tool,
    };

    if (st.tool === "pen") {
      const points = simplifyPath(st.points, 1.5, 200);
      if (points.length < 2) return null;
      let length = 0;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!;
        const b = points[i]!;
        length += Math.hypot(b.x - a.x, b.y - a.y);
      }
      if (length < 4) return null;
      return { ...base, box: bboxOfPoints(points), points };
    }

    if (st.tool === "arrow") {
      const to = st.points[st.points.length - 1] ?? st.start;
      if (Math.hypot(to.x - st.start.x, to.y - st.start.y) < 6) return null;
      const points = [st.start, to];
      return { ...base, box: bboxOfPoints(points), points, from: st.start, to };
    }

    if (st.tool === "pin") {
      return {
        ...base,
        box: { x: st.start.x, y: st.start.y, w: 1, h: 1 },
        from: st.start,
        to: st.start,
      };
    }

    const to = st.points[st.points.length - 1] ?? st.start;
    const box = boxBetween(st.start, to);
    if (Math.max(box.w, box.h) < 6) return null;
    return { ...base, box };
  }

  function beginMark(e: ReactPointerEvent<HTMLDivElement>): void {
    if (!markupMode || e.button !== 0 || !doc) return;
    if (marks.length >= 64) {
      useStore.getState().addChat({
        kind: "system",
        text: "Markup limit reached (64 marks). Clear or remove some marks to keep drawing.",
      });
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    useStore.getState().editMark(null);
    const p = stagePoint(e);
    const n = nextMarkNumber;
    const st: MarkState = {
      id: `mark-${n}-${Date.now().toString(36)}`,
      n,
      tool: markTool,
      intent: markIntent,
      slide: active + 1,
      slideId: doc.id,
      start: p,
      points: [p],
      pointerId: e.pointerId,
    };
    markRef.current = st;
    setLiveMark(makeLiveMark(st, p));
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function moveMark(e: ReactPointerEvent<HTMLDivElement>): void {
    const st = markRef.current;
    if (!st) return;
    const p = stagePoint(e);
    if (st.tool === "pin") return;
    if (st.tool === "pen") {
      const last = st.points[st.points.length - 1]!;
      if (Math.hypot(p.x - last.x, p.y - last.y) < 2) return;
      st.points.push(p);
    } else {
      st.points = [st.start, p];
    }
    setLiveMark(makeLiveMark(st, p));
  }

  function endMark(e: ReactPointerEvent<HTMLDivElement>): void {
    const st = markRef.current;
    if (!st) return;
    markRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(st.pointerId);
    } catch {
      /* capture already released */
    }
    setLiveMark(null);
    const final = finishMark(st);
    if (final) useStore.getState().addMark(final);
  }

  function cancelMark(): void {
    markRef.current = null;
    setLiveMark(null);
  }

  useEffect(() => {
    if (!markupMode) {
      markRef.current = null;
      setLiveMark(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      // The mark editor owns Escape/Enter while it is open.
      if (useStore.getState().editingMarkId) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (markRef.current) cancelMark();
        else useStore.getState().setMarkupMode(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (markRef.current) cancelMark();
        else useStore.getState().undoMark();
        return;
      }
      if (e.key === "Enter" && !markRef.current) {
        if (target?.closest("button")) return;
        const st = useStore.getState();
        const current = st.slideDocs[st.activeSlide]?.doc;
        if (!current) return;
        const last = st.marks
          .filter((m) => m.slideId === current.id)
          .reduce<DrawMark | null>((found, m) => (!found || m.n > found.n ? m : found), null);
        if (last) {
          e.preventDefault();
          st.editMark(last.id);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [markupMode]);

  function beginDraw(e: ReactPointerEvent<HTMLDivElement>): void {
    if (!drawTool || e.button !== 0) return;
    if (useStore.getState().editingMarkId) useStore.getState().editMark(null);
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
    void addShape(d.kind, connectorGeometry(start, end));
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
    if (isConnectorShape(d.kind)) d.points = [d.points[0]!, stagePoint(e)];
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
      box.x = clamp(drag.box.x + Math.round(dx), 0, 1280 - drag.box.w);
      box.y = clamp(drag.box.y + Math.round(dy), 0, 720 - drag.box.h);
    } else {
      if (drag.box.w !== 0) box.w = clamp(drag.box.w + Math.round(dx), 24, 1280 - drag.box.x);
      if (drag.box.h !== 0) box.h = clamp(drag.box.h + Math.round(dy), 24, 720 - drag.box.y);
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
      className={`stagewrap ${fileOver ? "dragging" : ""} ${drawTool ? "drawing" : ""} ${markupMode ? "markup" : ""}`}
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
          {DRAW_TO_PROMPT_ENABLED ? (
            <div
              className={`marklayer ${markupMode ? "active" : ""}`}
              onPointerDown={markupMode ? beginMark : undefined}
              onPointerMove={markupMode ? moveMark : undefined}
              onPointerUp={markupMode ? endMark : undefined}
              onPointerCancel={markupMode ? cancelMark : undefined}
              dangerouslySetInnerHTML={{ __html: markupSvg }}
            />
          ) : null}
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
              left: Math.min(selected.box.x * scale, Math.max(0, 1280 * scale - 220)),
              top: Math.min(
                (selected.box.y > 34 ? selected.box.y - 28 : selected.box.y + selected.box.h + 6) * scale,
                Math.max(0, 720 * scale - 28),
              ),
            }}
          >
            <span className="seltagid">
              <span className="material-symbols-outlined" aria-hidden="true">alternate_email</span>
              <span className="seltagname" title={selected.id}>{selected.id}</span>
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
              className={`seltagbtn annotate ${annotated ? "active" : ""}`}
              title={annotated ? "Edit annotation" : `Annotate @${selected.id}`}
              aria-label={annotated ? "Edit annotation" : "Annotate"}
              aria-pressed={annotated}
              onClick={openAnnotation}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                {annotated ? "check" : "sticky_note_2"}
              </span>
              {annotated ? "Edit note" : "Annotate"}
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
        {editingMark ? (
          <MarkEditor
            key={editingMark.id}
            mark={editingMark}
            page={active + 1}
            scale={scale}
            frameW={1280 * scale}
            frameH={720 * scale}
            onClose={() => useStore.getState().editMark(null)}
          />
        ) : null}
      </div>
      {markupMode ? (
        <div className="markupbar">
          <div className="mkbarrow">
            {MARK_TOOL_OPTIONS.map((opt) => (
              <button
                key={opt.tool}
                className={`mktool ${markTool === opt.tool ? "active" : ""}`}
                title={opt.label}
                aria-label={opt.label}
                aria-pressed={markTool === opt.tool}
                onClick={() => useStore.getState().setMarkTool(opt.tool)}
              >
                <span className="material-symbols-outlined">{opt.icon}</span>
              </button>
            ))}
          </div>
          <span className="mkdivider" />
          <div className="mkbarrow">
            {(["change", "destructive"] as MarkIntent[]).map((intent) => (
              <button
                key={intent}
                className={`mkintent ${markIntent === intent ? "active" : ""}`}
                style={{ "--mk-color": MARK_COLORS[intent] } as CSSProperties}
                title={intent === "destructive" ? "Remove / replace" : "Change"}
                aria-pressed={markIntent === intent}
                onClick={() => useStore.getState().setMarkIntent(intent)}
              >
                <span className="mkswatch" style={{ background: MARK_COLORS[intent] }} />
                {intent === "destructive" ? "Remove" : "Change"}
              </button>
            ))}
          </div>
          <span className="mkdivider" />
          <button
            className="mkbtn"
            disabled={!lastActiveMark}
            title="Add a note or pick an action for the last mark"
            onClick={() => lastActiveMark && useStore.getState().editMark(lastActiveMark.id)}
          >
            <span className="material-symbols-outlined">edit_note</span>
            Note
          </button>
          <button
            className="mkbtn"
            disabled={activeMarks.length === 0}
            title="Undo the last mark"
            onClick={() => useStore.getState().undoMark()}
          >
            <span className="material-symbols-outlined">undo</span>
            Undo
          </button>
          <button
            className="mkbtn"
            disabled={marks.length === 0}
            title="Clear all marks"
            onClick={() => useStore.getState().clearMarks()}
          >
            <span className="material-symbols-outlined">delete_sweep</span>
            Clear
          </button>
          <button className="mkbtn done" onClick={() => useStore.getState().setMarkupMode(false)}>
            Done
          </button>
          <span className="mkcount">
            {activeMarks.length} here · {marks.length} total
          </span>
          <span className="mkhint">Red = remove / replace · Cyan = change · Enter to label · Esc to exit</span>
        </div>
      ) : null}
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
