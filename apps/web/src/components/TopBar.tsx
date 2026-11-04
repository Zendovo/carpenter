import { useEffect, useRef, useState } from "react";
import { THEME_PRESETS } from "@carpenter/dialect";
import { FONT_OPTIONS, fontOption } from "@carpenter/fonts";
import { applyFonts, applyTheme, downloadDeck, importDeck, importPptx, redoDeck, renameProject, undoDeck } from "../actions.js";
import { useStore } from "../state/store.js";
import FurnitureDialog from "./FurnitureDialog.js";

export default function TopBar() {
  const title = useStore((s) => s.manifest?.title ?? "Untitled deck");
  const canUndo = useStore((s) => s.canUndo);
  const canRedo = useStore((s) => s.canRedo);
  const chatBusy = useStore((s) => s.chatBusy);
  const activeSlide = useStore((s) => s.activeSlide);
  const startPresenting = useStore((s) => s.startPresenting);
  const currentTheme = useStore((s) => s.manifest?.theme?.name) ?? THEME_PRESETS[0]!.name;
  const currentThemeObj = useStore((s) => s.manifest?.theme);
  const themeForTypography = currentThemeObj ?? THEME_PRESETS[0]!;
  const fontOptionsFor = (current: string) =>
    FONT_OPTIONS.some((f) => f.family === current)
      ? FONT_OPTIONS
      : [{ family: current, label: current, category: "sans" as const }, ...FONT_OPTIONS];
  const majorOption = fontOption(themeForTypography.fonts.major);
  const minorOption = fontOption(themeForTypography.fonts.minor);
  const dirInput = useRef<HTMLInputElement>(null);
  const pptxInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [furnitureOpen, setFurnitureOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(title);
  const titleInput = useRef<HTMLInputElement>(null);
  const skipTitleBlur = useRef(false);

  useEffect(() => {
    if (!editingTitle) setTitleDraft(title);
  }, [title, editingTitle]);

  useEffect(() => {
    const el = dirInput.current;
    if (!el) return;
    el.setAttribute("webkitdirectory", "");
    el.setAttribute("directory", "");
  }, []);

  async function run(fn: () => Promise<void>): Promise<void> {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }

  function startRename(): void {
    setTitleDraft(title);
    setEditingTitle(true);
    requestAnimationFrame(() => {
      titleInput.current?.focus();
      titleInput.current?.select();
    });
  }

  async function commitTitle(): Promise<void> {
    if (!editingTitle) return;
    skipTitleBlur.current = true;
    setEditingTitle(false);
    const next = titleDraft.trim().replace(/\s+/g, " ");
    if (next && next !== title) await renameProject(next);
    skipTitleBlur.current = false;
  }

  function cancelTitle(): void {
    skipTitleBlur.current = true;
    setTitleDraft(title);
    setEditingTitle(false);
  }

  return (
    <header className="topbar">
      <div className="topcluster left">
        <div className="logomark">
          <span className="material-symbols-outlined">handyman</span>
        </div>
        <div className="deckmeta">
          {editingTitle ? (
            <input
              ref={titleInput}
              className="decktitle decktitleinput"
              value={titleDraft}
              maxLength={200}
              aria-label="Deck name"
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => {
                if (skipTitleBlur.current) {
                  skipTitleBlur.current = false;
                  return;
                }
                void commitTitle();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitTitle();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelTitle();
                }
              }}
            />
          ) : (
            <button type="button" className="decktitle decktitlebtn" title="Rename deck" onClick={startRename}>
              {title}
            </button>
          )}
          <span className={`savepill ${chatBusy ? "working" : ""}`}>
            <span className="dot" />
            {chatBusy ? "Working" : "Saved"}
          </span>
        </div>
      </div>

      <div className="topcluster right">
        <button
          className="iconbtn"
          title={`Deck theme: ${currentTheme}`}
          onClick={() => {
            setThemeOpen((o) => !o);
            setImportOpen(false);
          }}
        >
          <span className="material-symbols-outlined">palette</span>
        </button>
        <button
          className="iconbtn"
          title="Header & footer"
          onClick={() => {
            setFurnitureOpen(true);
            setThemeOpen(false);
            setImportOpen(false);
          }}
        >
          <span className="material-symbols-outlined">web_asset</span>
        </button>
        <button
          className="iconbtn"
          title="Undo (⌘Z)"
          disabled={busy || !canUndo}
          onClick={() => void run(undoDeck)}
        >
          <span className="material-symbols-outlined">undo</span>
        </button>
        <button
          className="iconbtn"
          title="Redo (⇧⌘Z)"
          disabled={busy || !canRedo}
          onClick={() => void run(redoDeck)}
        >
          <span className="material-symbols-outlined">redo</span>
        </button>
        <span className="vsep" />
        <button
          className="btn ghost sm"
          disabled={busy}
          onClick={() => {
            setImportOpen((o) => !o);
            setThemeOpen(false);
          }}
        >
          <span className="material-symbols-outlined">folder_open</span>
          Import
        </button>
        <div className="importmenu">
          {importOpen ? (
            <>
              <div className="menu-scrim" onClick={() => setImportOpen(false)} />
              <div className="layoutmenu">
                <div className="menuhead">Import</div>
                <button
                  onClick={() => {
                    setImportOpen(false);
                    dirInput.current?.click();
                  }}
                >
                  <span>Deck folder</span>
                  <span className="slotcount">.json</span>
                </button>
                <button
                  onClick={() => {
                    setImportOpen(false);
                    pptxInput.current?.click();
                  }}
                >
                  <span>PowerPoint</span>
                  <span className="slotcount">.pptx</span>
                </button>
              </div>
            </>
          ) : null}
        </div>
        <input
          ref={dirInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            if (files.length) void run(() => importDeck(files));
          }}
        />
        <input
          ref={pptxInput}
          type="file"
          accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void run(() => importPptx(file));
          }}
        />
        <button className="btn ghost sm" disabled={busy} onClick={() => startPresenting(activeSlide)}>
          <span className="material-symbols-outlined">play_arrow</span>
          Present
        </button>
        <button className="btn primary sm" disabled={busy} onClick={() => void run(downloadDeck)}>
          <span className="material-symbols-outlined">download</span>
          Export
        </button>
        <div className="avatar" title="Carpenter">
          C
        </div>
        {themeOpen ? (
          <>
            <div className="menu-scrim" onClick={() => setThemeOpen(false)} />
            <div className="thememenu">
              <div className="menuhead">Deck theme</div>
              {currentThemeObj && !THEME_PRESETS.some((t) => t.name === currentTheme) ? (
                <div className="themecurrent">
                  <span className="swatches">
                    <span className="swatch" style={{ background: currentThemeObj.colors.lt1 }} />
                    <span className="swatch" style={{ background: currentThemeObj.colors.dk1 }} />
                    <span className="swatch" style={{ background: currentThemeObj.colors.accent1 }} />
                  </span>
                  <span className="themebtnText">
                    <span>{currentTheme}</span>
                    <span className="themedesc">Current / imported theme</span>
                  </span>
                </div>
              ) : null}
              {THEME_PRESETS.map((theme) => {
                const active = currentTheme === theme.name;
                return (
                  <button
                    key={theme.name}
                    className={`themebtn ${active ? "active" : ""}`}
                    onClick={() => {
                      setThemeOpen(false);
                      void run(() => applyTheme(theme));
                    }}
                  >
                    <span className="swatches">
                      <span className="swatch" style={{ background: theme.colors.lt1 }} />
                      <span className="swatch" style={{ background: theme.colors.dk1 }} />
                      <span className="swatch" style={{ background: theme.colors.accent1 }} />
                    </span>
                    <span className="themebtnText">
                      <span>{theme.name}</span>
                      {theme.description ? <span className="themedesc">{theme.description}</span> : null}
                    </span>
                    {active ? <span className="material-symbols-outlined check">check</span> : null}
                  </button>
                );
              })}
              <div className="fontsec">
                <div className="menuhead">Typography</div>
                <label className="fontrow">
                  <span>Headings</span>
                  <select
                    value={themeForTypography.fonts.major}
                    disabled={busy}
                    onChange={(e) =>
                      void run(() =>
                        applyFonts({ ...themeForTypography.fonts, major: e.target.value }),
                      )
                    }
                  >
                    {fontOptionsFor(themeForTypography.fonts.major).map((font) => (
                      <option key={font.family} value={font.family}>
                        {font.label}
                        {font.portable ? " · Office" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="fontrow">
                  <span>Body</span>
                  <select
                    value={themeForTypography.fonts.minor}
                    disabled={busy}
                    onChange={(e) =>
                      void run(() =>
                        applyFonts({ ...themeForTypography.fonts, minor: e.target.value }),
                      )
                    }
                  >
                    {fontOptionsFor(themeForTypography.fonts.minor).map((font) => (
                      <option key={font.family} value={font.family}>
                        {font.label}
                        {font.portable ? " · Office" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                {!majorOption?.portable || !minorOption?.portable ? (
                  <div className="fontnote">Web font — exported PowerPoint may substitute.</div>
                ) : null}
              </div>
            </div>
          </>
        ) : null}
      </div>
      {furnitureOpen ? <FurnitureDialog onClose={() => setFurnitureOpen(false)} /> : null}
    </header>
  );
}
