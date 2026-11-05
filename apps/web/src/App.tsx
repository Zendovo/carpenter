import { useCallback, useEffect, useRef } from "react";
import type { AgentEvent, ChatAnnotation, Diagnostic, PatchOp } from "@carpenter/dialect";
import { effectiveBackground } from "@carpenter/dialect";
import { measureStage, stageCss } from "@carpenter/renderer";
import { useStore } from "./state/store.js";
import { streamEvents } from "./api.js";
import { redoDeck, undoDeck } from "./actions.js";
import StageView from "./components/StageView.js";
import SlideRail from "./components/SlideRail.js";
import ChatPanel from "./components/ChatPanel.js";
import Diagnostics from "./components/Diagnostics.js";
import Toolbar from "./components/Toolbar.js";
import TopBar from "./components/TopBar.js";
import SpeakerNotes from "./components/SpeakerNotes.js";
import PresentView from "./components/PresentView.js";

let booted = false;

export default function App() {
  const projectId = useStore((s) => s.projectId);
  const pendingMeasure = useStore((s) => s.pendingMeasure);
  const presenting = useStore((s) => s.presenting);
  const demoSent = useRef(false);

  useEffect(() => {
    if (booted) return;
    booted = true;
    void boot();
  }, []);

  async function boot() {
    const st = useStore.getState();
    const saved =
      localStorage.getItem("carpenter.project") ?? localStorage.getItem("pptthing.project");
    if (saved) {
      const res = await fetch(`/api/projects/${saved}`);
      if (res.ok) {
        const j = await res.json();
        st.setProject(j.id, j.manifest, j.slideDocs, { canUndo: j.canUndo, canRedo: j.canRedo, model: j.model });
        afterBoot();
        return;
      }
    }
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Untitled deck" }),
    });
    if (!res.ok) return;
    const j = await res.json();
    localStorage.setItem("carpenter.project", j.id);
    st.setProject(j.id, j.manifest, j.slideDocs, { canUndo: j.canUndo, canRedo: j.canRedo, model: j.model });
    afterBoot();
  }

  function afterBoot() {
    if (demoSent.current) return;
    if (new URLSearchParams(location.search).has("demo")) {
      demoSent.current = true;
      void send("make me a 3-slide deck about testing");
    }
  }

  const dispatch = useCallback(async (event: string, data: Record<string, unknown>) => {
    const st = useStore.getState();
    switch (event) {
      case "assistant_delta":
        st.appendDelta(String(data.text ?? ""));
        break;
      case "assistant_reasoning":
        st.assistantToReasoning();
        break;
      case "reasoning_delta":
        st.appendReasoning(String(data.text ?? ""));
        break;
      case "tool_call":
        st.addChat({ kind: "tool", tool: { name: String(data.name), args: data.args } });
        break;
      case "tool_result":
        st.updateToolResult(
          String(data.name),
          Boolean(data.ok),
          String(data.summary ?? ""),
          Array.isArray(data.images)
            ? (data.images as { url: string; alt?: string; width?: number; height?: number }[])
            : undefined,
        );
        break;
      case "patch_applied": {
        // Tool cards already show the action; don't add a system chat line per patch.
        if (data.scope === "slide" && data.slideId) {
          st.applySlidePatch(String(data.slideId), data.ops as PatchOp[]);
          // Keep history flags (and the manifest view) in sync with committed agent edits.
          void (async () => {
            await st.refetch();
            st.bumpMeasure();
          })();
        } else {
          // deck-scope: refetch for the new truth, then measure the fresh DOM
          void (async () => {
            await st.refetch();
            st.bumpMeasure();
          })();
        }
        break;
      }
      case "diagnostics":
        st.setDiags(data.items as Diagnostic[]);
        break;
      case "notice":
        st.addChat({ kind: "system", text: String(data.message ?? "") });
        break;
      case "error":
        st.addChat({ kind: "system", text: `error: ${String(data.message)}` });
        st.collapseReasoning();
        st.setChatBusy(false);
        break;
      case "done":
        st.collapseReasoning();
        break;
    }
  }, []);

  async function send(text: string, annotations: ChatAnnotation[] = []) {
    const st = useStore.getState();
    if (!st.projectId || st.chatBusy || (!text.trim() && annotations.length === 0)) return;
    st.addChat({ kind: "user", text, ...(annotations.length > 0 ? { annotations } : {}) });
    st.setChatBusy(true);
    const target = st.selectedId
      ? { slide: st.activeSlide + 1, elementId: st.selectedId }
      : undefined;
    try {
      await streamEvents(
        `/api/projects/${st.projectId}/chat`,
        { message: text, target, ...(annotations.length > 0 ? { annotations } : {}) },
        dispatch,
      );
    } finally {
      st.collapseReasoning();
      st.setChatBusy(false);
    }
  }

  useEffect(() => {
    if (pendingMeasure === 0 || !projectId) return;
    void runMeasure();
  }, [pendingMeasure, projectId]);

  /** Stage 3: the browser is the measurement oracle; errors flow back into the agent session. */
  async function runMeasure() {
    const st = useStore.getState();
    if (!st.projectId) return;
    const themeFonts = st.manifest?.theme?.fonts;
    if (themeFonts) {
      await Promise.all(
        [themeFonts.major, themeFonts.minor].map((family) =>
          document.fonts.load(`400 20px '${family.replace(/["'\\]/g, "")}'`).catch(() => []),
        ),
      );
    }
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const measured: Diagnostic[] = [];
    document.querySelectorAll<HTMLElement>(".rail .stage").forEach((stage) => {
      const idx = Number(stage.dataset.slideIdx);
      const manifest = useStore.getState().manifest ?? undefined;
      const doc = useStore.getState().slideDocs[idx]?.doc;
      if (doc) {
        const bg = effectiveBackground(manifest, doc);
        measured.push(
          ...measureStage(stage, doc, {
            slideIdx: idx,
            defaultBgColor: bg.image ? null : bg.color,
          }),
        );
      }
    });

    // Static checks (schema, ids, geometry, assets) live on the server; merge for one panel.
    let staticDiags: Diagnostic[] = [];
    try {
      const res = await fetch(`/api/projects/${st.projectId}/check`, { method: "POST" });
      if (res.ok) {
        const j = (await res.json()) as { diagnostics?: Diagnostic[] };
        staticDiags = j.diagnostics ?? [];
      }
    } catch {
      /* offline — measured results still stand */
    }
    st.setDiags([...staticDiags, ...measured]);

    const errors = measured.filter((d) => d.level === "error");
    if (errors.length > 0) {
      st.setChatBusy(true);
      await streamEvents(`/api/projects/${st.projectId}/measure`, { diagnostics: measured }, dispatch);
      st.setChatBusy(false);
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useStore.getState().presenting) return;
      if (e.key === "F5") {
        const st = useStore.getState();
        if (st.slideDocs.length > 0) {
          e.preventDefault();
          st.startPresenting(e.shiftKey ? st.activeSlide : 0);
        }
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      e.preventDefault();
      void (e.shiftKey ? redoDeck() : undoDeck());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!projectId) {
    return <div className="boot">connecting…</div>;
  }

  if (presenting) return <PresentView />;

  return (
    <div className="app">
      <style dangerouslySetInnerHTML={{ __html: stageCss }} />
      <TopBar />
      <div className="workspace">
        <SlideRail />
        <main className="stagepane">
          <Toolbar />
          <StageView />
          <SpeakerNotes />
        </main>
        <section className="copilotpane">
          <ChatPanel onSend={send} checks={<Diagnostics />} />
        </section>
      </div>
    </div>
  );
}

// referenced so the AgentEvent import is used for future typing of dispatch payloads
export type { AgentEvent };
