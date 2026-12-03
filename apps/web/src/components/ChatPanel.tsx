import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { agentRuntime, type AgentRuntime, type ChatAnnotation } from "@carpenter/dialect";
import type { ChatItem } from "../state/store.js";
import { addImage, addSlide, applyFixes, attachDocument } from "../actions.js";
import { rewritePromptRequest, setModelRequest, type AgentSelection } from "../api.js";
import { useStore } from "../state/store.js";
import { ADD_TO_CHAT, FOCUS_AGENT, focusAgent } from "../ui.js";
import Markdown from "./Markdown.js";
import ModelPicker from "./ModelPicker.js";

const ACCEPT = "image/png,image/jpeg,image/gif,image/svg+xml,.svg,application/pdf,.pdf";

const TOOL_ICONS: Record<string, string> = {
  read_deck: "menu_book",
  read_slide: "description",
  patch_slide: "edit_note",
  add_slide: "add_box",
  delete_slide: "delete",
  reorder_slides: "swap_vert",
  set_bg: "wallpaper",
  set_furniture: "web_asset",
  add_chart: "bar_chart",
  add_table: "table_chart",
  add_shape: "category",
  add_sequence_diagram: "schema",
  add_flowchart: "account_tree",
  add_composition: "dashboard",
  set_transition: "animation",
  inspect_slide: "visibility",
  inspect_deck: "grid_view",
  list_documents: "library_books",
  read_document_outline: "toc",
  list_document_tables: "table_chart",
  read_document_table: "table_rows",
  search_document_tables: "manage_search",
  search_document: "manage_search",
  read_document_pages: "description",
};

function renderUserText(text: string): ReactNode[] {
  return text.split(/(@[a-zA-Z][a-zA-Z0-9_.-]*)/g).map((part, i) =>
    part.startsWith("@") ? (
      <span key={i} className="mentionchip">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

function ToolCard({ item }: { item: ChatItem }) {
  const [open, setOpen] = useState(false);
  const ok = item.tool?.ok;
  const state = ok === undefined ? "running" : ok ? "done" : "rejected";
  const icon = TOOL_ICONS[item.tool?.name ?? ""] ?? "build";
  return (
    <div className={`msg tool ${ok === false ? "bad" : ""} ${open ? "open" : ""}`}>
      <button
        className="toolhead"
        aria-expanded={open}
        title={open ? "Collapse action" : "Expand action"}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="toolicon">
          <span className="material-symbols-outlined">{icon}</span>
        </span>
        <b>{item.tool?.name}</b>
        {item.tool?.images?.length ? (
          <span className="toolimgcount">
            <span className="material-symbols-outlined">image</span>
            {item.tool.images.length}
          </span>
        ) : null}
        <span className={`toolstate ${state}`}>{state}</span>
        <span className="material-symbols-outlined chev">expand_more</span>
      </button>
      {open ? (
        <div className="toolbody">
          {item.tool?.images?.length ? (
            <div className="toolshots">
              {item.tool.images.map((img, i) => (
                <a
                  key={`${img.url}-${i}`}
                  href={img.url}
                  target="_blank"
                  rel="noreferrer"
                  className="toolshot"
                  title="Open screenshot"
                >
                  <img src={img.url} alt={img.alt ?? "Visual inspection screenshot"} loading="lazy" />
                </a>
              ))}
            </div>
          ) : null}
          {item.tool?.summary ? <div className="toolsum">{item.tool.summary}</div> : null}
          {item.tool?.args != null ? (
            <div className="toolargs">
              <div className="toolargshead">Arguments</div>
              <pre>{JSON.stringify(item.tool.args, null, 2)}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ReasoningBlock({ item }: { item: ChatItem }) {
  const busy = useStore((s) => s.chatBusy);
  const open = !item.collapsed;
  return (
    <div className={`msg reasoning ${open ? "open" : ""}`}>
      <button
        className="reasonhead"
        aria-expanded={open}
        title={open ? "Collapse reasoning" : "Expand reasoning"}
        onClick={() => useStore.getState().toggleReasoning(item.id)}
      >
        <span className="material-symbols-outlined">psychology</span>
        <span className="reasonlabel">Reasoning</span>
        {busy && open ? <span className="reasonlive">live</span> : null}
        <span className="material-symbols-outlined chev">expand_more</span>
      </button>
      {open ? (
        <div className="reasonbody">
          <Markdown text={item.text ?? ""} />
        </div>
      ) : null}
    </div>
  );
}

export default function ChatPanel({
  onSend,
  checks,
}: {
  onSend: (text: string, annotations: ChatAnnotation[]) => void;
  checks?: ReactNode;
}) {
  const chat = useStore((s) => s.chat);
  const busy = useStore((s) => s.chatBusy);
  const projectId = useStore((s) => s.projectId);
  const model = useStore((s) => s.model);
  const runtime = agentRuntime(model);
  const selectedId = useStore((s) => s.selectedId);
  const annotations = useStore((s) => s.annotations);
  const diagnostics = useStore((s) => s.diagnostics);
  const slideDocs = useStore((s) => s.slideDocs);
  const active = useStore((s) => s.activeSlide);
  const [text, setText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [modelError, setModelError] = useState("");
  const [composerFocused, setComposerFocused] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<{ start: number; query: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const fixable = diagnostics.filter((d) => d.slide !== undefined && d.fixes.length > 0);

  const candidates = useMemo(
    () =>
      slideDocs.flatMap((sd, slide) =>
        sd.doc.elements.map((el) => {
          const text =
            el.type === "text"
              ? el.paragraphs[0]?.runs.map((r) => r.text).join("") ?? ""
              : el.type === "chart"
                ? el.chart.title ?? ""
                : el.alt ?? "";
          return {
            id: el.id,
            slide,
            type: el.type,
            role: el.role,
            text: text.slice(0, 64),
          };
        }),
      ),
    [slideDocs],
  );

  const mentionMatches = useMemo(() => {
    if (!mentionQuery) return [];
    const q = mentionQuery.query.toLowerCase();
    return candidates
      .map((c) => {
        const hay = `${c.id} ${c.role ?? ""} ${c.text}`.toLowerCase();
        const at = q ? hay.indexOf(q) : 0;
        if (q && at < 0) return null;
        const slideBias = c.slide === active ? 0 : 10;
        return { c, score: slideBias + at };
      })
      .filter((x): x is { c: (typeof candidates)[number]; score: number } => x !== null)
      .sort((a, b) => a.score - b.score)
      .slice(0, 8)
      .map((x) => x.c);
  }, [mentionQuery, candidates, active]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [chat]);

  useEffect(() => {
    const ta = textRef.current;
    if (!ta) return;
    ta.style.height = "0px";
    ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`;
  }, [text]);

  useEffect(() => {
    const onFocus = (e: Event) => {
      const detail = (e as CustomEvent<string | undefined>).detail;
      if (typeof detail === "string" && detail.trim()) setText(detail);
      setMentionQuery(null);
      requestAnimationFrame(() => textRef.current?.focus());
    };
    window.addEventListener(FOCUS_AGENT, onFocus);
    return () => window.removeEventListener(FOCUS_AGENT, onFocus);
  }, []);

  useEffect(() => {
    const onAddToChat = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (typeof id !== "string" || !id.trim()) return;
      setText((prev) => `${prev.trim() ? `${prev.trim()} ` : ""}@${id.trim()} `);
      setMentionQuery(null);
      requestAnimationFrame(() => {
        const ta = textRef.current;
        ta?.focus();
        ta?.setSelectionRange(ta.value.length, ta.value.length);
      });
    };
    window.addEventListener(ADD_TO_CHAT, onAddToChat);
    return () => window.removeEventListener(ADD_TO_CHAT, onAddToChat);
  }, []);

  function send(): void {
    const t = text.trim();
    if ((!t && annotations.length === 0) || busy || savingModel) return;
    onSend(t, annotations);
    setText("");
    setMentionQuery(null);
    useStore.getState().clearAnnotations();
  }

  async function selectAgent(selection: AgentSelection): Promise<boolean> {
    if (!projectId || busy || savingModel) return false;
    setSavingModel(true);
    setModelError("");
    try {
      const result = await setModelRequest(projectId, selection);
      const state = useStore.getState();
      if (state.projectId === projectId) state.setModel(result.model);
      return true;
    } catch (error) {
      if (useStore.getState().projectId === projectId) {
        setModelError(error instanceof Error ? error.message : String(error));
      }
      return false;
    } finally {
      setSavingModel(false);
    }
  }

  function mention(): void {
    if (!selectedId) return;
    setText((prev) => `${prev.trim() ? `${prev.trim()} ` : ""}@${selectedId} `);
    setMentionQuery(null);
    textRef.current?.focus();
  }

  async function rewriteDraft(): Promise<void> {
    const draft = text.trim();
    if (!draft || busy || rewriting || !projectId) {
      textRef.current?.focus();
      return;
    }
    setRewriting(true);
    try {
      const result = await rewritePromptRequest(projectId, draft);
      setText(result.prompt);
      setMentionQuery(null);
      requestAnimationFrame(() => {
        const ta = textRef.current;
        ta?.focus();
        ta?.setSelectionRange(result.prompt.length, result.prompt.length);
      });
    } catch (e) {
      useStore.getState().addChat({
        kind: "system",
        text: `error: ${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      setRewriting(false);
    }
  }

  function updateMention(value: string, caret: number): void {
    const before = value.slice(0, caret);
    const match = /(^|\s)@([\w.-]*)$/.exec(before);
    if (!match) {
      setMentionQuery(null);
      return;
    }
    setMentionQuery({ start: before.lastIndexOf("@"), query: match[2] ?? "" });
    setMentionIndex(0);
  }

  function insertMention(candidate: (typeof candidates)[number]): void {
    if (!mentionQuery) return;
    const ta = textRef.current;
    const caret = ta?.selectionStart ?? text.length;
    const after = text.slice(caret).replace(/^\s+/, "");
    const next = `${text.slice(0, mentionQuery.start)}@${candidate.id} ${after}`;
    setText(next);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      const pos = mentionQuery.start + candidate.id.length + 2;
      ta?.focus();
      ta?.setSelectionRange(pos, pos);
    });
  }

  return (
    <div className="chat">
      <div className="chathead">
        <div className="chatbrand">
          <span className="mark">
            <img src="/carpenter-mark.png" alt="" />
          </span>
          Carpenter
        </div>
        <div className="chatheadright">
          {selectedId ? (
            <button
              className="targeting"
              title="Clear targeting"
              onClick={() => useStore.getState().select(null)}
            >
              @{selectedId}
              <span className="material-symbols-outlined">close</span>
            </button>
          ) : null}
          <select
            className="runtimeselect"
            aria-label="Agent runtime"
            value={runtime}
            disabled={busy || savingModel || !projectId}
            onChange={(event) => void selectAgent({ runtime: event.target.value as AgentRuntime })}
          >
            <option value="codex">Codex</option>
            <option value="api">API</option>
          </select>
        </div>
      </div>

      <div className="chatlist" ref={listRef}>
        {chat.map((it) => {
          if (it.kind === "user") {
            return (
              <div key={it.id} className="msg user">
                {it.annotations?.length ? (
                  <div className="msgrefs">
                    {it.annotations.map((a) => (
                      <div key={`${a.slide}:${a.elementId}`} className="msgref msgrefcard">
                        <div className="msgrefhead">
                          <span className="material-symbols-outlined">alternate_email</span>
                          @{a.elementId}
                          <span className="msgrefpg">pg{a.slide}</span>
                        </div>
                        {a.text ? <div className="msgreftext">{a.text}</div> : null}
                      </div>
                    ))}
                  </div>
                ) : null}
                {it.text ? <div>{renderUserText(it.text)}</div> : null}
              </div>
            );
          }
          if (it.kind === "reasoning") {
            return <ReasoningBlock key={it.id} item={it} />;
          }
          if (it.kind === "assistant") {
            return (
              <div key={it.id} className="msg assistant">
                <Markdown text={it.text ?? ""} />
              </div>
            );
          }
          if (it.kind === "system") {
            return (
              <div key={it.id} className="msg system">
                {it.text}
              </div>
            );
          }
          return <ToolCard key={it.id} item={it} />;
        })}
        {busy ? (
          <div className="busy">
            <span className="material-symbols-outlined">auto_awesome</span>
            Working…
          </div>
        ) : null}
      </div>

      {chat.length === 0 && !busy && !text.trim() && annotations.length === 0 && !composerFocused ? (
        <div className="emptychat">
          <div className="emptyicon">
            <span className="material-symbols-outlined">handyman</span>
          </div>
          <h3>Carpenter</h3>
          <p>Edit the deck, build a slide, or ask about the current selection.</p>
          <div className="emptysuggestions">
            <button onClick={() => focusAgent("Make this slide clearer and more direct.")}>
              Make this slide clearer
            </button>
            <button onClick={() => focusAgent("Add a slide about our roadmap.")}>
              Add a roadmap slide
            </button>
            <button onClick={() => focusAgent("Review this deck and fix any layout issues.")}>
              Review the layout
            </button>
          </div>
        </div>
      ) : null}

      {checks}

      <div className="composer">
        {mentionQuery ? (
          <div className="mentions">
            <div className="mentionhead">Reference an element</div>
            {mentionMatches.length > 0 ? (
              mentionMatches.map((c, i) => (
                <button
                  key={c.id}
                  className={`mentionitem ${i === mentionIndex ? "active" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertMention(c);
                  }}
                >
                  <span className="mentionid">@{c.id}</span>
                  <span className="mentionmeta">
                    {c.type}
                    {c.role ? ` · ${c.role}` : ""} · pg{c.slide + 1}
                  </span>
                  {c.text ? <span className="mentiontext">{c.text}</span> : null}
                </button>
              ))
            ) : (
              <div className="mentionempty">No matching elements</div>
            )}
          </div>
        ) : null}
        <div className="qchips">
          <button
            className="qchip"
            onClick={() => {
              if (fixable.length > 0) void applyFixes(fixable);
              else focusAgent("Review this slide for layout, overflow, and contrast issues and fix them.");
            }}
            title="Apply the checker's suggested repairs"
          >
            <span className="material-symbols-outlined">fact_check</span>
            {fixable.length > 0 ? `Fix ${fixable.length}` : "Fix"}
          </button>
          <button className="qchip" onClick={() => void addSlide()}>
            <span className="material-symbols-outlined">add</span>
            Slide
          </button>
          <button
            className="qchip"
            disabled={busy || rewriting || !text.trim()}
            title="Rewrite the prompt in the message box"
            onClick={() => void rewriteDraft()}
          >
            <span className={`material-symbols-outlined ${rewriting ? "spinning" : ""}`}>
              {rewriting ? "progress_activity" : "refresh"}
            </span>
            {rewriting ? "Rewriting…" : "Rewrite"}
          </button>
          <button
            className="qchip"
            onClick={() =>
              focusAgent("Align and distribute the elements on this slide so the layout feels intentional.")
            }
          >
            <span className="material-symbols-outlined">view_quilt</span>
            Align
          </button>
        </div>

        {annotations.length > 0 ? (
          <div className="annotations">
            <div className="annotationshead">
              <span>
                <span className="material-symbols-outlined">sticky_note_2</span>
                Annotations
              </span>
              <button onClick={() => useStore.getState().clearAnnotations()}>Clear</button>
            </div>
            <div className="annotationlist">
              {annotations.map((a) => (
                <div key={`${a.slide}:${a.elementId}`} className="annotationchip annotationcard">
                  <div className="annotationchiphead">
                    <span className="material-symbols-outlined">alternate_email</span>
                    <span className="annotationid">@{a.elementId}</span>
                    <span className="annotationpg">pg{a.slide}</span>
                    <button
                      title="Remove annotation"
                      aria-label={`Remove ${a.elementId}`}
                      onClick={() => useStore.getState().removeAnnotation(a.slide, a.elementId)}
                    >
                      <span className="material-symbols-outlined">close</span>
                    </button>
                  </div>
                  {a.text ? <div className="annotationtext">{a.text}</div> : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {modelError ? <div className="modelerror" role="alert">{modelError}</div> : null}
        <div className="composerbox">
          <textarea
            id="agent-prompt-input"
            ref={textRef}
            rows={2}
            value={text}
            onChange={(e) => {
              const value = e.target.value;
              setText(value);
              updateMention(value, e.target.selectionStart ?? value.length);
            }}
            onFocus={() => setComposerFocused(true)}
            onBlur={() => {
              setComposerFocused(false);
              setMentionQuery(null);
            }}
            onClick={(e) => {
              const ta = e.currentTarget;
              updateMention(ta.value, ta.selectionStart ?? ta.value.length);
            }}
            onKeyUp={(e) => {
              if (["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key)) return;
              const ta = e.currentTarget;
              updateMention(ta.value, ta.selectionStart ?? ta.value.length);
            }}
            onKeyDown={(e) => {
              if (mentionQuery && mentionMatches.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMentionIndex((i) => (i + 1) % mentionMatches.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMentionIndex((i) => (i - 1 + mentionMatches.length) % mentionMatches.length);
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  insertMention(mentionMatches[mentionIndex] ?? mentionMatches[0]!);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setMentionQuery(null);
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={
              busy
                ? "Working…"
                : annotations.length > 0
                  ? "Add a note for these annotations, or send as-is…"
                  : "Ask Carpenter to edit this slide or @mention an element…"
            }
            disabled={busy}
          />
          <div className="composerbar">
            <div className="left">
              <button
                className="iconbtn"
                title={selectedId ? `Mention @${selectedId}` : "Select an element first"}
                disabled={!selectedId || busy}
                onClick={mention}
              >
                <span className="material-symbols-outlined">alternate_email</span>
              </button>
              <button
                className="iconbtn"
                title="Attach image or PDF"
                disabled={busy || uploading}
                onClick={() => fileRef.current?.click()}
              >
                <span className="material-symbols-outlined">attach_file</span>
              </button>
              <input
                ref={fileRef}
                type="file"
                accept={ACCEPT}
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  setUploading(true);
                  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
                  void (isPdf ? attachDocument(file) : addImage(file)).finally(() =>
                    setUploading(false),
                  );
                }}
              />
            </div>
            <ModelPicker
              key={runtime}
              runtime={runtime}
              current={model}
              disabled={busy || savingModel || !projectId}
              onChoose={(next) => selectAgent({ model: next })}
            />
            <button
              className="sendbtn"
              onClick={send}
              disabled={busy || savingModel || (!text.trim() && annotations.length === 0)}
            >
              Send
              <span className="material-symbols-outlined">arrow_upward</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
