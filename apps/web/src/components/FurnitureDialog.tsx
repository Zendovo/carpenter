import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { DeckFurniture, FurniturePart } from "@carpenter/dialect";
import { applyFurniture } from "../actions.js";
import { useStore } from "../state/store.js";

const PARTS: { id: FurniturePart; label: string }[] = [
  { id: "header", label: "Header" },
  { id: "footer", label: "Footer" },
  { id: "date", label: "Date" },
  { id: "slideNumber", label: "Page number" },
];

export default function FurnitureDialog({ onClose }: { onClose: () => void }) {
  const manifest = useStore((s) => s.manifest);
  const active = useStore((s) => s.activeSlide);
  const doc = useStore((s) => s.slideDocs[s.activeSlide]?.doc);
  const config = manifest?.furniture;
  const [header, setHeader] = useState(config?.header?.text ?? "");
  const [footer, setFooter] = useState(config?.footer?.text ?? "");
  const [date, setDate] = useState(config?.date?.text ?? "");
  const [pageOn, setPageOn] = useState(Boolean(config?.slideNumber));
  const [pageFormat, setPageFormat] = useState(config?.slideNumber?.format ?? "number");
  const [pageStart, setPageStart] = useState(config?.slideNumber?.start ?? 1);
  const [hideOnTitle, setHideOnTitle] = useState(Boolean(config?.hideOnTitle));
  const [hide, setHide] = useState<FurniturePart[]>(doc?.furniture?.hide ?? []);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function toggleHide(id: FurniturePart): void {
    setHide((current) =>
      current.includes(id) ? current.filter((p) => p !== id) : [...current, id],
    );
  }

  function today(): void {
    setDate(
      new Date().toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      }),
    );
  }

  async function apply(): Promise<void> {
    setBusy(true);
    try {
      const furniture: DeckFurniture = {
        ...(header.trim() ? { header: { ...(config?.header ?? {}), text: header.trim() } } : {}),
        ...(footer.trim() ? { footer: { ...(config?.footer ?? {}), text: footer.trim() } } : {}),
        ...(date.trim() ? { date: { ...(config?.date ?? {}), text: date.trim() } } : {}),
        ...(pageOn
          ? {
              slideNumber: {
                ...(config?.slideNumber ?? {}),
                format: pageFormat as "number" | "number-total" | "page-number",
                start: Math.max(1, Math.min(9999, Math.floor(pageStart) || 1)),
              },
            }
          : {}),
        ...(hideOnTitle ? { hideOnTitle: true } : {}),
      };
      const hasAny =
        furniture.header || furniture.footer || furniture.date || furniture.slideNumber || furniture.hideOnTitle;
      await applyFurniture(hasAny ? furniture : null, hide);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modalback" onMouseDown={onClose}>
      <div className="chartpanel furniturepanel" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Header and footer">
        <div className="charthead">
          <div className="charttitle">
            <span className="mark">
              <span className="material-symbols-outlined">web_asset</span>
            </span>
            Header &amp; footer
          </div>
          <button className="iconbtn" title="Close" onClick={onClose}>
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div className="chartbody furniturebody">
          <div className="furnituregrid">
            <label className="field">
              <span>Header</span>
              <input
                value={header}
                maxLength={300}
                placeholder="e.g. Q3 review"
                onChange={(e) => setHeader(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Footer</span>
              <input
                value={footer}
                maxLength={300}
                placeholder="e.g. Confidential"
                onChange={(e) => setFooter(e.target.value)}
              />
            </label>
          </div>

          <div className="furnituregrid">
            <label className="field">
              <span>Date</span>
              <div className="furnitureinline">
                <input
                  value={date}
                  maxLength={120}
                  placeholder="e.g. Nov 2026"
                  onChange={(e) => setDate(e.target.value)}
                />
                <button className="btn ghost sm" onClick={today} type="button">
                  Today
                </button>
              </div>
            </label>
            <label className="field">
              <span>Page numbers</span>
              <select value={pageOn ? pageFormat : "off"} onChange={(e) => {
                if (e.target.value === "off") setPageOn(false);
                else {
                  setPageOn(true);
                  setPageFormat(e.target.value as typeof pageFormat);
                }
              }}>
                <option value="off">Off</option>
                <option value="number">1</option>
                <option value="number-total">1 / 12</option>
                <option value="page-number">Page 1</option>
              </select>
            </label>
          </div>

          <div className="furnituregrid">
            <label className="field">
              <span>Start at</span>
              <input
                type="number"
                min={1}
                max={9999}
                value={pageStart}
                disabled={!pageOn}
                onChange={(e) => setPageStart(Number(e.target.value) || 1)}
              />
            </label>
            <label className="furniturecheck">
              <input
                type="checkbox"
                checked={hideOnTitle}
                onChange={(e) => setHideOnTitle(e.target.checked)}
              />
              Hide on title slide
            </label>
          </div>

          <div className="furniturehide">
            <div className="menuhead">Hide on slide {active + 1}</div>
            {PARTS.map((part) => (
              <label key={part.id} className="furniturecheck">
                <input
                  type="checkbox"
                  checked={hide.includes(part.id)}
                  onChange={() => toggleHide(part.id)}
                />
                {part.label}
              </label>
            ))}
          </div>

          <p className="shapehint">
            Headers, footers and page numbers apply to the whole deck. Page numbers count every slide and are written to the PPTX.
          </p>
        </div>

        <div className="chartfoot">
          <span className="chartnote">Deck-wide · hidden items are per slide</span>
          <div className="chartactions">
            <button className="btn ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => void apply()} disabled={busy}>
              <span className="material-symbols-outlined">check</span>
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
