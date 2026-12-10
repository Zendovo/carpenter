import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Slide } from "@carpenter/dialect";
import { deckLayouts } from "@carpenter/dialect";
import { renderSlide } from "@carpenter/renderer";
import { assetUrl } from "../api.js";
import { addSlide, removeSlide, renameSlide, reorderSlides } from "../actions.js";
import { useStore } from "../state/store.js";

const THUMB_W = 112;
const SCALE = THUMB_W / 1280;

function slideTitle(doc: Slide): string {
  if (doc.name?.trim()) return doc.name.trim();
  for (const el of doc.elements) {
    if (el.type !== "text") continue;
    const text = el.paragraphs[0]?.runs.map((r) => r.text).join("").trim();
    if (text) return text;
  }
  return "Untitled slide";
}

function Thumb({ idx, doc }: { idx: number; doc: Slide }) {
  const ref = useRef<HTMLDivElement>(null);
  const projectId = useStore((s) => s.projectId);
  const manifest = useStore((s) => s.manifest);
  useEffect(() => {
    if (ref.current) {
      ref.current.innerHTML = projectId
        ? renderSlide(doc, idx, {
            srcResolver: (src) => assetUrl(projectId, src),
            deck: manifest ?? undefined,
          })
        : "";
    }
  }, [doc, idx, projectId, manifest]);
  return (
    <div className="thumb" aria-hidden="true">
      {/* Keep the renderer's 1280×720 layout for measuring slide elements. */}
      <div
        ref={ref}
        style={{ transform: `scale(${SCALE})`, transformOrigin: "top left", width: 1280, height: 720 }}
      />
    </div>
  );
}

export default function SlideRail({ projectBusy }: { projectBusy: boolean }) {
  const slideDocs = useStore((s) => s.slideDocs);
  const active = useStore((s) => s.activeSlide);
  const manifest = useStore((s) => s.manifest);
  const layouts = deckLayouts(manifest ?? undefined);
  const stripRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const cancelRenameRef = useRef(false);

  useEffect(() => {
    const strip = stripRef.current;
    const current = strip?.querySelector(".thumbwrap.active");
    if (!strip || !current) return;
    const viewport = strip.getBoundingClientRect();
    const thumb = current.getBoundingClientRect();
    if (thumb.left < viewport.left) strip.scrollLeft += thumb.left - viewport.left - 8;
    else if (thumb.right > viewport.right) strip.scrollLeft += thumb.right - viewport.right + 8;
  }, [active, slideDocs.length]);

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    function scrollWithMouse(event: WheelEvent): void {
      if (!strip || event.ctrlKey || event.shiftKey) return;
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY) || strip.scrollWidth <= strip.clientWidth) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? strip.clientWidth : 1;
      event.preventDefault();
      strip.scrollLeft += event.deltaY * unit;
    }
    strip.addEventListener("wheel", scrollWithMouse, { passive: false });
    return () => strip.removeEventListener("wheel", scrollWithMouse);
  }, []);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    const last = slideDocs.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = Math.max(0, index - 1); break;
      case "ArrowRight": next = Math.min(last, index + 1); break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      default: return;
    }
    event.preventDefault();
    useStore.getState().setActive(next);
    stripRef.current?.querySelectorAll<HTMLButtonElement>(".thumbselect")[next]?.focus({ preventScroll: true });
  }

  function startRename(doc: Slide): void {
    cancelRenameRef.current = false;
    setRenaming({ id: doc.id, value: slideTitle(doc) });
  }

  function commitRename(): void {
    if (renaming && !cancelRenameRef.current && !projectBusy) void renameSlide(renaming.id, renaming.value);
    setRenaming(null);
  }

  function drop(target: number): void {
    const ids = slideDocs.map((sd) => sd.doc.id);
    const from = ids.findIndex((id) => id === dragId);
    setDragId(null);
    if (projectBusy || !dragId || from < 0 || from === target) return;
    ids.splice(from, 1);
    ids.splice(target, 0, dragId);
    void reorderSlides(ids);
  }

  return (
    <nav className="railpane" aria-label="Slides">
      <div className="rail" ref={stripRef}>
        {slideDocs.map(({ doc }, i) => (
          <div
            key={doc.id}
            className={`thumbwrap ${dragId === doc.id ? "dragging" : ""} ${active === i ? "active" : ""}`}
            draggable={!projectBusy && !renaming}
            onDragStart={(event) => {
              setDragId(doc.id);
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", doc.id);
            }}
            onDragEnd={() => setDragId(null)}
            onDragOver={(event) => {
              if (!dragId || projectBusy) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }}
            onDrop={(event) => {
              if (!dragId || projectBusy) return;
              event.preventDefault();
              drop(i);
            }}
          >
            <div className="thumblabel">
              <span className="tindex">{i + 1}</span>
              {renaming?.id === doc.id ? (
                <input
                  className="renameinput"
                  aria-label="Slide name"
                  autoFocus
                  value={renaming.value}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => setRenaming({ id: doc.id, value: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== "Escape") return;
                    event.preventDefault();
                    cancelRenameRef.current = event.key === "Escape";
                    event.currentTarget.blur();
                  }}
                  onBlur={commitRename}
                />
              ) : (
                <span
                  className="tname"
                  title={slideTitle(doc)}
                  onDoubleClick={() => { if (!projectBusy) startRename(doc); }}
                >
                  {slideTitle(doc)}
                </span>
              )}
              {doc.notes?.trim() ? (
                <span className="thumbnote" title="Has speaker notes">
                  <span className="material-symbols-outlined" aria-hidden="true">sticky_note_2</span>
                </span>
              ) : null}
            </div>
            <Thumb idx={i} doc={doc} />
            <button
              type="button"
              className="thumbselect"
              aria-label={`Slide ${i + 1} · ${slideTitle(doc)}`}
              aria-current={active === i ? "true" : undefined}
              tabIndex={active === i ? 0 : -1}
              onClick={() => useStore.getState().setActive(i)}
              onKeyDown={(event) => navigate(event, i)}
            />
            <button
              type="button"
              className="thumbrename"
              aria-label="Rename slide"
              title="Rename slide"
              disabled={projectBusy}
              tabIndex={active === i ? 0 : -1}
              onClick={() => startRename(doc)}
            >
              <span className="material-symbols-outlined" aria-hidden="true">edit</span>
            </button>
            {slideDocs.length > 1 ? (
              <button
                type="button"
                className="thumbdel"
                aria-label="Delete slide"
                title="Delete slide"
                disabled={projectBusy}
                tabIndex={active === i ? 0 : -1}
                onClick={() => void removeSlide(i)}
              >
                <span className="material-symbols-outlined" aria-hidden="true">close</span>
              </button>
            ) : null}
          </div>
        ))}
      </div>

      <div className="railactions" onKeyDown={(event) => {
        if (event.key !== "Escape" || !layoutOpen) return;
        event.preventDefault();
        setLayoutOpen(false);
        addRef.current?.focus();
      }}>
        <button ref={addRef} type="button" className="iconbtn" aria-label="Add slide from layout"
          title="Add slide from layout" disabled={projectBusy} aria-expanded={layoutOpen}
          onClick={() => setLayoutOpen((open) => !open)}>
          <span className="material-symbols-outlined" aria-hidden="true">add</span>
        </button>
        {layoutOpen && !projectBusy ? (
          <>
            <div className="menu-scrim" onClick={() => setLayoutOpen(false)} />
            <div className="layoutmenu">
              <div className="menuhead">Slide layout</div>
              {layouts.map((layout) => (
                <button
                  type="button"
                  key={layout.id}
                  onClick={() => {
                    setLayoutOpen(false);
                    void addSlide(layout.id);
                  }}
                >
                  {layout.name ?? layout.id}
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </nav>
  );
}
