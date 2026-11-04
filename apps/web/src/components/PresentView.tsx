import { useEffect, useMemo, useRef, useState } from "react";
import { renderSlide, stageCss } from "@carpenter/renderer";
import { assetUrl } from "../api.js";
import { useStore } from "../state/store.js";

export default function PresentView() {
  const projectId = useStore((s) => s.projectId);
  const manifest = useStore((s) => s.manifest);
  const docs = useStore((s) => s.slideDocs);
  const index = useStore((s) => s.presentIndex);
  const next = useStore((s) => s.presentNext);
  const prev = useStore((s) => s.presentPrev);
  const stop = useStore((s) => s.stopPresenting);
  const hostRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  const doc = docs[index]?.doc;
  const transition = doc?.transition;

  const html = useMemo(
    () =>
      doc && projectId
        ? renderSlide(doc, index, {
            deck: manifest ?? undefined,
            srcResolver: (src) => assetUrl(projectId, src),
          })
        : "",
    [doc, index, projectId, manifest],
  );

  useEffect(() => {
    if (hostRef.current) hostRef.current.innerHTML = html;
  }, [html, index]);

  useEffect(() => {
    const fit = () => {
      setScale(Math.max(0.05, Math.min(window.innerWidth / 1280, window.innerHeight / 720)));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  useEffect(() => {
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
    const onFs = () => {
      if (!document.fullscreenElement) stop();
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
    };
  }, [stop]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        stop();
        return;
      }
      if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) {
        e.preventDefault();
        next();
      } else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) {
        e.preventDefault();
        prev();
      } else if (e.key === "Home") {
        e.preventDefault();
        useStore.setState({ presentIndex: 0 });
      } else if (e.key === "End") {
        e.preventDefault();
        useStore.setState({ presentIndex: Math.max(0, docs.length - 1) });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, stop, docs.length]);

  const type = transition?.type ?? "none";
  const direction = transition?.direction ?? "left";
  const duration = transition?.duration ?? 450;
  const animClass = `presentanim trans-${type} dir-${direction}`;

  return (
    <div className="present" onMouseDown={() => next()}>
      <style dangerouslySetInnerHTML={{ __html: stageCss + PRESENT_CSS }} />
      <div className="presentfit" style={{ width: 1280 * scale, height: 720 * scale }}>
        <div
          key={`${index}-${type}-${direction}`}
          className={animClass}
          style={{ animationDuration: `${duration}ms` }}
        >
          <div
            ref={hostRef}
            style={{ width: 1280, height: 720, transform: `scale(${scale})`, transformOrigin: "top left" }}
          />
        </div>
      </div>
      <button
        className="presentexit"
        title="Exit presentation (Esc)"
        aria-label="Exit presentation"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={stop}
      >
        <span className="material-symbols-outlined">close</span>
      </button>
    </div>
  );
}

const PRESENT_CSS = `
.present{position:fixed;inset:0;z-index:300;background:#000;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:default}
.presentfit{position:relative;flex:none;background:#000}
.presentanim{position:absolute;inset:0;overflow:hidden;animation-fill-mode:both;animation-timing-function:cubic-bezier(.2,.8,.2,1)}
.presentanim .stage{width:1280px;height:720px}
.presentexit{position:absolute;right:20px;top:18px;z-index:2;display:grid;place-items:center;width:36px;height:36px;border:0;border-radius:9px;background:rgba(20,20,24,.55);color:#ddd;cursor:pointer;opacity:.28;transition:opacity .15s,background .15s}
.presentexit:hover,.presentexit:focus-visible{opacity:1;background:rgba(40,40,46,.88)}
@keyframes p-fade{from{opacity:0}to{opacity:1}}
@keyframes p-left{from{transform:translateX(100%)}to{transform:translateX(0)}}
@keyframes p-right{from{transform:translateX(-100%)}to{transform:translateX(0)}}
@keyframes p-up{from{transform:translateY(100%)}to{transform:translateY(0)}}
@keyframes p-down{from{transform:translateY(-100%)}to{transform:translateY(0)}}
@keyframes p-wipe-left{from{clip-path:inset(0 0 0 100%)}to{clip-path:inset(0 0 0 0)}}
@keyframes p-wipe-right{from{clip-path:inset(0 100% 0 0)}to{clip-path:inset(0 0 0 0)}}
@keyframes p-wipe-up{from{clip-path:inset(100% 0 0 0)}to{clip-path:inset(0 0 0 0)}}
@keyframes p-wipe-down{from{clip-path:inset(0 0 100% 0)}to{clip-path:inset(0 0 0 0)}}
@keyframes p-zoom{from{opacity:.3;transform:scale(.92)}to{opacity:1;transform:scale(1)}}
.trans-fade{animation-name:p-fade}
.trans-none{animation:none}
.trans-push.dir-left{animation-name:p-left}
.trans-push.dir-right{animation-name:p-right}
.trans-push.dir-up{animation-name:p-up}
.trans-push.dir-down{animation-name:p-down}
.trans-wipe.dir-left{animation-name:p-wipe-left}
.trans-wipe.dir-right{animation-name:p-wipe-right}
.trans-wipe.dir-up{animation-name:p-wipe-up}
.trans-wipe.dir-down{animation-name:p-wipe-down}
.trans-zoom{animation-name:p-zoom}
`;
