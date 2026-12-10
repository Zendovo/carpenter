import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentEvent, ChatAnnotation, Diagnostic, DrawMark, PatchOp } from "@carpenter/dialect";
import { effectiveBackground } from "@carpenter/dialect";
import { measureStage, stageCss } from "@carpenter/renderer";
import { DRAW_TO_PROMPT_ENABLED } from "./features.js";
import { useStore } from "./state/store.js";
import { cancelRun, chatPath, connectProjectSession, createChat, getChat, newProject, openRecentProject, reloadProject, selectChat, streamEvents, type ProjectPayload } from "./api.js";
import { activateProject, redoDeck, undoDeck } from "./actions.js";
import StageView from "./components/StageView.js";
import SlideRail from "./components/SlideRail.js";
import ChatPanel from "./components/ChatPanel.js";
import Diagnostics from "./components/Diagnostics.js";
import TopBar from "./components/TopBar.js";
import SpeakerNotes from "./components/SpeakerNotes.js";
import PresentView from "./components/PresentView.js";

import ProjectHome from "./components/ProjectHome.js";
import ProjectLocationDialog, { type ProjectLocationMode } from "./components/ProjectLocationDialog.js";
import ProjectFiles from "./components/ProjectFiles.js";

function rememberOpenProject(id?: string) {
  const url = new URL(location.href);
  if (id) url.searchParams.set("project", id);
  else url.searchParams.delete("project");
  history.replaceState(null, "", url);
}

export default function App() {
  const projectId = useStore((s) => s.projectId);
  const pendingMeasure = useStore((s) => s.pendingMeasure);
  const presenting = useStore((s) => s.presenting);
  const folder = useStore((s) => s.projectFolder);
  const title = useStore((s) => s.manifest?.title ?? "Untitled deck");
  const saveError = useStore((s) => s.saveError);
  const saveRequestError = useStore((s) => s.saveRequestError);
  const chatId = useStore((s) => s.chatId);
  const chats = useStore((s) => s.chats);
  const pendingRun = useStore((s) => s.pendingRun);
  const chatBusy = useStore((s) => s.chatBusy);
  const pendingSaves = useStore((s) => s.pendingSaves);
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState("");
  const [localError, setLocalError] = useState("");
  const [reloading, setReloading] = useState(false);
  const [locationMode, setLocationMode] = useState<ProjectLocationMode | null>(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const [switchingChat, setSwitchingChat] = useState(false);
  const [chatError, setChatError] = useState("");
  const chatGeneration = useRef(0);
  const streamingGeneration = useRef<number | null>(null);
  const initialMeasurement = useRef(0);
  const demoSent = useRef(false);
  const projectBusy = chatBusy || pendingSaves > 0 || reloading;

  useEffect(() => {
    let active = true;
    async function boot() {
      let launchProjectId: string | undefined;
      try {
        ({ launchProjectId } = await connectProjectSession());
      } catch (failure) {
        if (active) setBootError(failure instanceof Error ? failure.message : String(failure));
        return;
      }
      if (!active) return;
      try {
        const previous = new URLSearchParams(location.search).get("project");
        const requested = previous ?? launchProjectId;
        if (requested) {
          if (previous) demoSent.current = true;
          const project = await openRecentProject(requested);
          if (active) enterProject(project);
        } else if (new URLSearchParams(location.search).has("demo")) {
          const project = await newProject(`Carpenter demo ${crypto.randomUUID().slice(0, 8)}`, "Carpenter demo");
          if (active) enterProject(project);
        }
      } catch (failure) {
        if (active) {
          rememberOpenProject();
          setLocalError(failure instanceof Error ? failure.message : String(failure));
        }
      }
      if (active) setReady(true);
    }
    void boot();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!projectId || demoSent.current || !new URLSearchParams(location.search).has("demo")) return;
    demoSent.current = true;
    void send("make me a 3-slide deck about testing");
  }, [projectId]);

  function enterProject(project: ProjectPayload & { warnings?: string[] }) {
    chatGeneration.current++;
    setChatError("");
    setFilesOpen(false);
    rememberOpenProject(project.id);
    activateProject(project);
    initialMeasurement.current = useStore.getState().pendingMeasure;
    setLocationMode(null);
    setLocalError("");
    if (project.warnings?.length) {
      useStore.getState().addChat({ kind: "system", text: project.warnings.slice(0, 3).join("\n") });
    }
  }

  async function reload() {
    if (!projectId) return;
    setReloading(true);
    setLocalError("");
    try {
      enterProject(await reloadProject(projectId));
    } catch (failure) {
      setLocalError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setReloading(false);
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
        break;
      case "done":
        st.collapseReasoning();
        break;
    }
  }, []);

  async function changeChat(id?: string) {
    if (!projectId || switchingChat) return;
    setSwitchingChat(true);
    setChatError("");
    try {
      const view = id ? await selectChat(projectId, id) : await createChat(projectId);
      if (useStore.getState().projectId === projectId) {
        chatGeneration.current++;
        useStore.getState().setChatView(view);
      }
    } catch (error) {
      setChatError(error instanceof Error ? error.message : String(error));
    } finally {
      setSwitchingChat(false);
    }
  }

  useEffect(() => {
    if (!projectId || !chatId || !chatBusy) return;
    let cancelled = false;
    let polling = false;
    const generation = chatGeneration.current;
    const timer = setInterval(async () => {
      if (polling || streamingGeneration.current === chatGeneration.current) return;
      polling = true;
      try {
        const view = await getChat(projectId, chatId);
        if (cancelled || chatGeneration.current !== generation) return;
        useStore.getState().setChatView(view);
        if (!view.busy) await useStore.getState().refetch();
      } catch (error) {
        if (!cancelled) setChatError(error instanceof Error ? error.message : String(error));
      } finally {
        polling = false;
      }
    }, 1000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [projectId, chatId, chatBusy]);

  async function runChatStream(id: string, conversation: string, path: string, body: unknown) {
    const st = useStore.getState();
    const generation = chatGeneration.current;
    streamingGeneration.current = generation;
    st.setChatBusy(true);
    setChatError("");
    let failure = "";
    try {
      await streamEvents(path, body, (event, data) => {
        if (useStore.getState().projectId !== id) return;
        if (chatGeneration.current === generation) void dispatch(event, data);
        else if (event === "patch_applied") void st.refetch().catch(() => {});
      });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      if (streamingGeneration.current === generation) streamingGeneration.current = null;
      if (useStore.getState().projectId === id) {
        await st.refetch().catch(() => {});
        if (chatGeneration.current === generation && useStore.getState().chatId === conversation) {
          try {
            const view = await getChat(id, conversation);
            if (chatGeneration.current === generation) st.setChatView(view);
          } catch (error) {
            failure ||= error instanceof Error ? error.message : String(error);
            if (chatGeneration.current === generation) st.setChatBusy(false);
          }
          if (failure && chatGeneration.current === generation) setChatError(failure);
        }
      }
    }
  }

  async function send(text: string, annotations: ChatAnnotation[] = [], marks: DrawMark[] = []) {
    const st = useStore.getState();
    if (!st.projectId || !st.chatId || st.chatBusy || st.pendingRun || switchingChat) return;
    if (!text.trim() && annotations.length === 0 && marks.length === 0) return;
    st.addChat({ kind: "user", text, annotations, marks });
    const target = st.selectedId ? { slide: st.activeSlide + 1, elementId: st.selectedId } : undefined;
    await runChatStream(st.projectId, st.chatId, `/api${chatPath(st.projectId, st.chatId)}/messages`, {
      message: text, target, annotations, marks,
    });
  }

  async function resolveRun(approved?: boolean) {
    if (!projectId || !chatId || !pendingRun || chatBusy || switchingChat) return;
    const id = projectId;
    const generation = chatGeneration.current;
    if (approved !== undefined) {
      await runChatStream(id, chatId, `/api/projects/${id}/runs/${pendingRun.id}/resume`, { approved });
      return;
    }
    // A running record has no active invocation after a restart and can be resumed.
    setSwitchingChat(true);
    try {
      await cancelRun(id, pendingRun.id);
      const view = await getChat(id, chatId);
      if (chatGeneration.current === generation) useStore.getState().setChatView(view);
    } catch (error) {
      if (chatGeneration.current === generation) setChatError(error instanceof Error ? error.message : String(error));
    } finally {
      setSwitchingChat(false);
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
    if (useStore.getState().projectId !== st.projectId) return;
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
    if (useStore.getState().projectId !== st.projectId) return;
    st.setDiags([...staticDiags, ...measured]);

    const errors = measured.filter((d) => d.level === "error");
    const current = useStore.getState();
    if (errors.length > 0 && st.pendingMeasure > initialMeasurement.current && st.chatId && current.chatId === st.chatId &&
        !current.chatBusy && !current.pendingRun && !current.saveError) {
      await runChatStream(st.projectId, st.chatId, `/api${chatPath(st.projectId, st.chatId)}/measure`, { diagnostics: measured });
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState();
      if (!st.projectId || st.presenting || document.querySelector(".project-dialog[open]")) return;
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);

      // D toggles the persistent markup layer (never while typing).
      if (
        DRAW_TO_PROMPT_ENABLED &&
        !typing && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "d"
      ) {
        e.preventDefault();
        st.setMarkupMode(!st.markupMode);
        return;
      }
      if (e.key === "F5") {
        if (st.slideDocs.length > 0) {
          e.preventDefault();
          st.startPresenting(e.shiftKey ? st.activeSlide : 0);
        }
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
      if (typing) return;
      // Markup mode owns undo so it removes a stroke, not a deck edit.
      if (DRAW_TO_PROMPT_ENABLED && st.markupMode) return;
      e.preventDefault();
      void (e.shiftKey ? redoDeck() : undoDeck());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!ready) return bootError ? (
    <main className="project-connect-error">
      <h1>Could not connect to Carpenter</h1>
      <p className="project-error" role="alert">{bootError}</p>
      <button className="btn primary" onClick={() => location.reload()}>Retry</button>
    </main>
  ) : <div className="boot">connecting…</div>;

  const locationDialog = locationMode && (
    <ProjectLocationDialog mode={locationMode} onClose={() => setLocationMode(null)} onProject={enterProject} />
  );

  if (!projectId) return (
    <>
      <ProjectHome onProject={enterProject} onLocation={setLocationMode} launchError={localError} />
      {locationDialog}
    </>
  );

  if (presenting) return <PresentView />;

  function saveCopy() {
    if (projectId) setLocationMode({ kind: "copy", id: projectId, title });
  }

  return (
    <div className="app">
      <style dangerouslySetInnerHTML={{ __html: stageCss }} />
      <TopBar onProjects={() => {
        chatGeneration.current++;
        setFilesOpen(false);
        rememberOpenProject();
        useStore.getState().setProject(null, null, []);
      }} onImport={() => setLocationMode({ kind: "import" })} onCopy={saveCopy} />
      {saveError && (
        <div className="project-save-banner" role="alert">
          <span>{saveError}</span>
          <button className="btn ghost sm" disabled={projectBusy} onClick={() => void reload()}>Reload</button>
          <button className="btn ghost sm" disabled={projectBusy} onClick={saveCopy}>Save a copy</button>
        </div>
      )}
      {(localError || saveRequestError) && (
        <p className="project-error project-editor-error" role="alert">{localError || saveRequestError}</p>
      )}
      <div className="workspace">
        <main className="stagepane">
          <StageView />
          <SpeakerNotes />
          <SlideRail projectBusy={projectBusy} />
        </main>
        <section className={`copilotpane${filesOpen ? " files-open" : ""}`} aria-label="Project sidebar">
          <div className="chat-workspace">
            <div className="chat-navigation">
              <select aria-label="Conversation" value={chatId ?? ""} disabled={switchingChat}
                onChange={(event) => void changeChat(event.target.value)}>
                {chats.map((chat) => <option key={chat.id} value={chat.id}>{chat.title}</option>)}
              </select>
              <button className="iconbtn" aria-label="New chat" title="New chat" disabled={switchingChat}
                onClick={() => void changeChat()}>
                <span className="material-symbols-outlined" aria-hidden="true">add_comment</span>
              </button>
              <button className="iconbtn" aria-label="Project files" title="Project files" aria-expanded={filesOpen}
                onClick={() => setFilesOpen(!filesOpen)}>
                <span className="material-symbols-outlined" aria-hidden="true">folder_open</span>
              </button>
            </div>
            {pendingRun && !chatBusy && (
              <div className="chat-run-controls" role="status">
                {pendingRun.approvals.length > 0 ? (
                  <details>
                    <summary>{pendingRun.approvals.map((tool) => tool.name).join(", ")} requires approval</summary>
                    <pre>{JSON.stringify(pendingRun.approvals, null, 2)}</pre>
                  </details>
                ) : <span>Interrupted agent run</span>}
                <button className="btn ghost sm" disabled={switchingChat} onClick={() => void resolveRun(true)}>
                  {pendingRun.approvals.length > 0 ? "Approve" : "Resume"}
                </button>
                {pendingRun.approvals.length > 0 && (
                  <button className="btn ghost sm" disabled={switchingChat} onClick={() => void resolveRun(false)}>Deny</button>
                )}
                <button className="btn ghost sm" disabled={switchingChat} onClick={() => void resolveRun()}>Cancel run</button>
              </div>
            )}
            {chatError && <p className="project-error" role="alert">{chatError}</p>}
            <ChatPanel key={chatId} onSend={send} composerDisabled={switchingChat || Boolean(pendingRun)} checks={<Diagnostics />} />
          </div>
          {filesOpen && folder && <ProjectFiles key={projectId} id={projectId} folder={folder}
            disabled={projectBusy} onClose={() => setFilesOpen(false)} />}
        </section>
      </div>
      {locationDialog}
    </div>
  );
}

export type { AgentEvent };
