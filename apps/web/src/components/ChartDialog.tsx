import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChartKind, ChartSpec } from "@carpenter/dialect";

const KINDS: { value: ChartKind; label: string }[] = [
  { value: "column", label: "Column" },
  { value: "bar", label: "Bar" },
  { value: "line", label: "Line" },
  { value: "area", label: "Area" },
  { value: "pie", label: "Pie" },
  { value: "doughnut", label: "Doughnut" },
];

const splitCats = (s: string): string[] =>
  s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

const splitNums = (s: string): number[] =>
  s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean).map(Number);

export default function ChartDialog({
  onClose,
  onInsert,
}: {
  onClose: () => void;
  onInsert: (chart: ChartSpec) => Promise<void>;
}) {
  const [kind, setKind] = useState<ChartKind>("column");
  const [title, setTitle] = useState("Quarterly revenue");
  const [categories, setCategories] = useState("Q1, Q2, Q3, Q4");
  const [seriesName, setSeriesName] = useState("Revenue");
  const [values, setValues] = useState("12, 18, 15, 24");
  const [stacked, setStacked] = useState(false);
  const [legend, setLegend] = useState(true);
  const [dataLabels, setDataLabels] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const stackedAllowed = kind === "column" || kind === "bar" || kind === "area";

  useEffect(() => {
    titleRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function insert(): Promise<void> {
    const cats = splitCats(categories);
    const vals = splitNums(values);
    if (cats.length === 0) return setError("Add at least one category.");
    if (vals.length === 0) return setError("Add at least one value.");
    if (vals.some((v) => Number.isNaN(v))) return setError("Values must be numbers.");
    if (vals.length !== cats.length) {
      return setError(`Need ${cats.length} value(s), one per category; got ${vals.length}.`);
    }

    const spec: ChartSpec = {
      kind,
      categories: cats,
      series: [{ name: seriesName.trim() || "Series 1", values: vals }],
      legend,
      dataLabels,
    };
    if (title.trim()) spec.title = title.trim();
    if (stackedAllowed && stacked) spec.stacked = true;

    setBusy(true);
    setError(null);
    try {
      await onInsert(spec);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modalback" onMouseDown={onClose}>
      <div className="chartpanel" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Insert chart">
        <div className="charthead">
          <div className="charttitle">
            <span className="mark">
              <span className="material-symbols-outlined">bar_chart</span>
            </span>
            Insert chart
          </div>
          <button className="iconbtn" title="Close" onClick={onClose}>
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div className="chartbody">
          <label className="field">
            <span>Type</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as ChartKind)}>
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Title</span>
            <input ref={titleRef} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Chart title" />
          </label>

          <label className="field">
            <span>Categories</span>
            <input
              value={categories}
              onChange={(e) => setCategories(e.target.value)}
              placeholder="Q1, Q2, Q3, Q4"
            />
          </label>

          <label className="field">
            <span>Series name</span>
            <input value={seriesName} onChange={(e) => setSeriesName(e.target.value)} placeholder="Revenue" />
          </label>

          <label className="field">
            <span>Values</span>
            <input value={values} onChange={(e) => setValues(e.target.value)} placeholder="12, 18, 15, 24" />
          </label>

          <div className="chartopts">
            <label>
              <input type="checkbox" checked={legend} onChange={(e) => setLegend(e.target.checked)} />
              Legend
            </label>
            <label>
              <input type="checkbox" checked={dataLabels} onChange={(e) => setDataLabels(e.target.checked)} />
              Data labels
            </label>
            <label className={stackedAllowed ? "" : "disabled"}>
              <input
                type="checkbox"
                checked={stackedAllowed && stacked}
                disabled={!stackedAllowed}
                onChange={(e) => setStacked(e.target.checked)}
              />
              Stacked
            </label>
          </div>

          {error ? <div className="chartError">{error}</div> : null}
        </div>

        <div className="chartfoot">
          <span className="chartnote">Native chart · editable data</span>
          <div className="chartactions">
            <button className="btn ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => void insert()} disabled={busy}>
              <span className="material-symbols-outlined">add</span>
              Insert chart
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
