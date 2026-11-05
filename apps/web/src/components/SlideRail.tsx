import { useEffect, useRef, useState } from "react";
import type { Slide } from "@carpenter/dialect";
import { deckLayouts } from "@carpenter/dialect";
import { renderSlide } from "@carpenter/renderer";
import { assetUrl } from "../api.js";
import { addSlide, newDeck, removeSlide, renameSlide, reorderSlides } from "../actions.js";
import { useStore } from "../state/store.js";

const THUMB_W = 200;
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
    <div className="thumb">
      {/* Natural 1280×720 layout scaled by transform: measurement stays valid. */}
      <div
        ref={ref}
        style={{ transform: `scale(${SCALE})`, transformOrigin: "top left", width: 1280, height: 720 }}
      />
    </div>
  );
}

export default function SlideRail() {
  const slideDocs = useStore((s) => s.slideDocs);
  const active = useStore((s) => s.activeSlide);
  const manifest = useStore((s) => s.manifest);
  const layouts = deckLayouts(manifest ?? undefined);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [renaming, setRenaming] = useState<{ idx: number; value: string } | null>(null);
  const cancelRenameRef = useRef(false);

  function startRename(idx: number): void {
    const doc = slideDocs[idx]?.doc;
    if (!doc) return;
    cancelRenameRef.current = false;
    setRenaming({ idx, value: slideTitle(doc) });
  }

  function commitRename(): void {
    const r = renaming;
    setRenaming(null);
    if (!r) return;
    const doc = slideDocs[r.idx]?.doc;
    if (doc) void renameSlide(doc.id, r.value);
  }

  function drop(target: number): void {
    if (dragIdx === null || dragIdx === target) return;
    const ids = slideDocs.map((sd) => sd.doc.id);
    const [moved] = ids.splice(dragIdx, 1);
    if (!moved) return;
    ids.splice(target, 0, moved);
    void reorderSlides(ids);
    setDragIdx(null);
  }

  return (
    <aside className="railpane">
      <div className="railhead">
        <div className="railtitle">
          Slides
          <span className="count">{String(slideDocs.length).padStart(2, "0")}</span>
        </div>
        <button className="iconbtn" title="New slide from layout" onClick={() => setLayoutOpen((o) => !o)}>
          <span className="material-symbols-outlined">add</span>
        </button>
        {layoutOpen ? (
          <>
            <div className="menu-scrim" onClick={() => setLayoutOpen(false)} />
            <div className="layoutmenu">
              <div className="menuhead">New slide from layout</div>
              {layouts.map((layout) => (
                <button
                  key={layout.id}
                  onClick={() => {
                    setLayoutOpen(false);
                    void addSlide(layout.id);
                  }}
                >
                  <span>{layout.name ?? layout.id}</span>
                  <span className="slotcount">
                    {layout.slots.length} {layout.slots.length === 1 ? "slot" : "slots"}
                  </span>
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>

      <div className="rail">
        {slideDocs.map((sd, i) => (
          <div
            key={`${sd.doc.id}-${i}`}
            className={`thumbwrap ${dragIdx === i ? "dragging" : ""} ${active === i ? "active" : ""}`}
            draggable
            onDragStart={(e) => {
              setDragIdx(i);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", String(i));
            }}
            onDragEnd={() => setDragIdx(null)}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
            }}
            onDrop={(e) => {
              e.preventDefault();
              drop(i);
            }}
            onClick={() => useStore.getState().setActive(i)}
          >
            <div className="thumblabel">
              <span className="tindex">{String(i + 1).padStart(2, "0")}</span>
              {renaming?.idx === i ? (
                <input
                  className="renameinput"
                  autoFocus
                  value={renaming.value}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setRenaming({ idx: i, value: e.target.value })}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.currentTarget.blur();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      cancelRenameRef.current = true;
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={() => {
                    if (cancelRenameRef.current) {
                      cancelRenameRef.current = false;
                      setRenaming(null);
                      return;
                    }
                    commitRename();
                  }}
                />
              ) : (
                <span
                  className="tname"
                  title="Double-click to rename"
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    startRename(i);
                  }}
                >
                  {slideTitle(sd.doc)}
                </span>
              )}
              {sd.doc.notes?.trim() ? (
                <span className="thumbnote" title="Has speaker notes">
                  <span className="material-symbols-outlined">sticky_note_2</span>
                </span>
              ) : null}
            </div>
            <Thumb idx={i} doc={sd.doc} />
            <button
              className="thumbrename"
              title="Rename slide"
              onClick={(e) => {
                e.stopPropagation();
                startRename(i);
              }}
            >
              <span className="material-symbols-outlined">edit</span>
            </button>
            {slideDocs.length > 1 ? (
              <button
                className="thumbdel"
                title="Delete slide"
                onClick={(e) => {
                  e.stopPropagation();
                  void removeSlide(i);
                }}
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            ) : null}
          </div>
        ))}
      </div>

      <div className="railfoot">
        <button className="btn wide" onClick={() => void addSlide()}>
          <span className="material-symbols-outlined">add</span>
          New slide
        </button>
        <button className="btn ghost wide" onClick={() => void newDeck()}>
          <span className="material-symbols-outlined">note_add</span>
          New deck
        </button>
      </div>
    </aside>
  );
}
