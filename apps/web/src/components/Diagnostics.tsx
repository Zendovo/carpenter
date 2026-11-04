import { useEffect, useState } from "react";
import type { Diagnostic } from "@carpenter/dialect";
import { applyFixes } from "../actions.js";
import { useStore } from "../state/store.js";
import { FOCUS_CHECKS } from "../ui.js";

export default function Diagnostics() {
  const diags = useStore((s) => s.diagnostics);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onFocus = () => setOpen(true);
    window.addEventListener(FOCUS_CHECKS, onFocus);
    return () => window.removeEventListener(FOCUS_CHECKS, onFocus);
  }, []);

  const errors = diags.filter((d) => d.level === "error").length;
  const warnings = diags.length - errors;
  const fixable = diags.filter((d) => d.slide !== undefined && d.fixes.length > 0);

  return (
    <div className={`checks ${open ? "open" : ""}`}>
      <div
        className="checkshead"
        role="button"
        tabIndex={0}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((o) => !o);
          }
        }}
      >
        <span className="material-symbols-outlined">fact_check</span>
        <span className="checkstitle">Checks</span>
        {diags.length === 0 ? (
          <span className="checkok">clean</span>
        ) : (
          <span className="checkscounts">
            <span className="checkerr">{errors} err</span>
            <span className="checkwarn">{warnings} warn</span>
          </span>
        )}
        {fixable.length > 0 ? (
          <button
            className="mini fixall"
            onClick={(e) => {
              e.stopPropagation();
              void applyFixes(fixable);
            }}
          >
            Fix all
          </button>
        ) : null}
        <span className="material-symbols-outlined chev">expand_more</span>
      </div>

      {open ? (
        <div className="checksbody">
          {diags.length === 0 ? (
            <div className="checksempty">No schema, geometry, overflow, or contrast issues.</div>
          ) : (
            diags.map((d, i) => (
              <div key={i} className={`diag ${d.level}`} onClick={() => jump(d)}>
                <div className="diaghead">
                  <b>{d.code}</b>
                  <code>{d.target}</code>
                </div>
                <p>{d.message}</p>
                {d.slide !== undefined && d.fixes.length > 0 ? (
                  <button
                    className="mini"
                    onClick={(e) => {
                      e.stopPropagation();
                      void applyFixes([d]);
                    }}
                  >
                    Apply fix
                  </button>
                ) : null}
              </div>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

function jump(d: Diagnostic) {
  const st = useStore.getState();
  if (d.slide === undefined) return;
  st.setActive(d.slide);
  if (d.target && !d.target.includes("~")) st.select(d.target);
}
