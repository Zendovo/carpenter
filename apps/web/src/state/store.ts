import { create } from "zustand";
import { applyPatches, type ChatAnnotation, type ChatMessage, type ChatView, type Deck, type Diagnostic, type DrawMark, type MarkIntent, type MarkTool, type PatchOp, type ShapeKind, type Slide, type SlideDoc } from "@carpenter/dialect";

export interface ChatItem extends ChatMessage {
  id: number;
}

function savedChat(view?: ChatView) {
  return {
    chatId: view?.id ?? null,
    chats: view?.chats ?? [],
    chat: view?.messages.map((message, index) => ({ ...message, id: -index - 1 })) ?? [],
    chatBusy: view?.busy ?? false,
    pendingRun: view?.pendingRun,
    runningChatId: view?.runningChatId ?? null,
  };
}

interface AppState {
  projectId: string | null;
  projectFolder: string | null;
  saveError: string | null;
  saveRequestError: string | null;
  pendingSaves: number;
  manifest: Deck | null;
  slideDocs: SlideDoc[];
  activeSlide: number;
  selectedId: string | null;
  annotations: ChatAnnotation[];
  marks: DrawMark[];
  chat: ChatItem[];
  chatId: string | null;
  chats: ChatView["chats"];
  pendingRun?: ChatView["pendingRun"];
  runningChatId: string | null;
  setChatView: (view: ChatView) => void;
  chatBusy: boolean;
  model: string | null;
  diagnostics: Diagnostic[];
  pendingMeasure: number;
  canUndo: boolean;
  canRedo: boolean;
  drawTool: ShapeKind | null;
  markupMode: boolean;
  markIntent: MarkIntent;
  markTool: MarkTool;
  editingMarkId: string | null;
  presenting: boolean;
  presentIndex: number;
  setProject: (id: string | null, manifest: Deck | null, slideDocs: SlideDoc[], history?: {
    canUndo: boolean; canRedo: boolean; model?: string | null; folder?: string; saveError?: string | null; chat?: ChatView;
  }) => void;
  setActive: (n: number) => void;
  select: (id: string | null) => void;
  addAnnotation: (annotation: ChatAnnotation) => void;
  removeAnnotation: (slide: number, elementId: string) => void;
  clearAnnotations: () => void;
  addMark: (mark: DrawMark) => void;
  updateMark: (id: string, patch: Partial<Pick<DrawMark, "intent" | "action" | "label">>) => void;
  removeMark: (id: string) => void;
  clearMarks: () => void;
  undoMark: () => void;
  editMark: (id: string | null) => void;
  setModel: (model: string) => void;
  setDrawTool: (tool: ShapeKind | null) => void;
  setMarkupMode: (on: boolean) => void;
  setMarkIntent: (intent: MarkIntent) => void;
  setMarkTool: (tool: MarkTool) => void;
  startPresenting: (n: number) => void;
  stopPresenting: () => void;
  presentNext: () => void;
  presentPrev: () => void;
  addChat: (item: Omit<ChatItem, "id">) => void;
  appendDelta: (text: string) => void;
  appendReasoning: (text: string) => void;
  assistantToReasoning: () => void;
  collapseReasoning: () => void;
  toggleReasoning: (id: number) => void;
  updateToolResult: (name: string, ok: boolean, summary: string, images?: { url: string; alt?: string; width?: number; height?: number }[]) => void;
  setChatBusy: (b: boolean) => void;
  setDiags: (items: Diagnostic[]) => void;
  applySlidePatch: (slideId: string, ops: PatchOp[]) => void;
  refetch: () => Promise<void>;
  bumpMeasure: () => void;
}

let nextId = 1;

export const useStore = create<AppState>((set, get) => ({
  projectId: null,
  projectFolder: null,
  saveError: null,
  saveRequestError: null,
  pendingSaves: 0,
  manifest: null,
  slideDocs: [],
  activeSlide: 0,
  selectedId: null,
  annotations: [],
  marks: [],
  ...savedChat(),
  model: null,
  diagnostics: [],
  pendingMeasure: 0,
  canUndo: false,
  canRedo: false,
  drawTool: null,
  markupMode: false,
  markIntent: "change",
  markTool: "pen",
  editingMarkId: null,
  presenting: false,
  presentIndex: 0,

  setProject: (id, manifest, slideDocs, history) =>
    set((s) => ({
      projectId: id,
      projectFolder: history?.folder ?? null,
      saveError: history?.saveError ?? null,
      saveRequestError: null,
      pendingSaves: 0,
      manifest,
      slideDocs,
      activeSlide: 0,
      selectedId: null,
      annotations: [],
      marks: [],
      diagnostics: [],
      canUndo: history?.canUndo ?? false,
      canRedo: history?.canRedo ?? false,
      ...savedChat(history?.chat),
      model: history?.model ?? null,
      pendingMeasure: s.pendingMeasure + 1,
      drawTool: null,
      markupMode: false,
      markIntent: "change",
      markTool: "pen",
      editingMarkId: null,
      presenting: false,
      presentIndex: 0,
    })),
  setActive: (n) => set((s) => n === s.activeSlide
    ? s
    : { activeSlide: n, selectedId: null, editingMarkId: null }),
  select: (id) => set({ selectedId: id }),
  addAnnotation: (annotation) =>
    set((s) => {
      const exists = s.annotations.some(
        (a) => a.slide === annotation.slide && a.elementId === annotation.elementId,
      );
      if (exists) {
        return {
          annotations: s.annotations.map((a) =>
            a.slide === annotation.slide && a.elementId === annotation.elementId
              ? { ...a, text: annotation.text }
              : a,
          ),
        };
      }
      return { annotations: [...s.annotations, annotation].slice(0, 32) };
    }),
  removeAnnotation: (slide, elementId) =>
    set((s) => ({
      annotations: s.annotations.filter((a) => !(a.slide === slide && a.elementId === elementId)),
    })),
  clearAnnotations: () => set({ annotations: [] }),
  addMark: (mark) =>
    set((s) => ({ marks: [...s.marks, mark].sort((a, b) => a.n - b.n) })),
  updateMark: (id, patch) =>
    set((s) => ({
      marks: s.marks.map((m) => (m.id === id ? { ...m, ...patch } : m)),
    })),
  removeMark: (id) =>
    set((s) => ({
      marks: s.marks.filter((m) => m.id !== id),
      editingMarkId: s.editingMarkId === id ? null : s.editingMarkId,
    })),
  clearMarks: () => set({ marks: [], editingMarkId: null }),
  undoMark: () =>
    set((s) => {
      const last = s.marks[s.marks.length - 1];
      if (!last) return {};
      return {
        marks: s.marks.slice(0, -1),
        editingMarkId: s.editingMarkId === last.id ? null : s.editingMarkId,
      };
    }),
  editMark: (id) => set({ editingMarkId: id }),
  setModel: (model) => set({ model }),
  setDrawTool: (tool) =>
    set({ drawTool: tool, selectedId: null, markupMode: tool ? false : get().markupMode, editingMarkId: null }),
  setMarkupMode: (on) =>
    set({
      markupMode: on,
      drawTool: on ? null : get().drawTool,
      selectedId: on ? null : get().selectedId,
      editingMarkId: on ? get().editingMarkId : null,
    }),
  setMarkIntent: (intent) => set({ markIntent: intent }),
  setMarkTool: (tool) => set({ markTool: tool }),
  startPresenting: (n) => {
    const count = get().slideDocs.length;
    if (count === 0) return;
    set({
      presenting: true,
      presentIndex: Math.max(0, Math.min(count - 1, n)),
      drawTool: null,
      markupMode: false,
      editingMarkId: null,
      selectedId: null,
    });
  },
  stopPresenting: () => set({ presenting: false }),
  presentNext: () => set((s) => ({ presentIndex: Math.min(Math.max(0, s.slideDocs.length - 1), s.presentIndex + 1) })),
  presentPrev: () => set((s) => ({ presentIndex: Math.max(0, s.presentIndex - 1) })),

  addChat: (item) => set((s) => ({ chat: [...s.chat, { ...item, id: nextId++ }] })),

  appendDelta: (text) =>
    set((s) => {
      const last = s.chat[s.chat.length - 1];
      if (last && last.kind === "assistant" && last.tool === undefined) {
        const chat = s.chat.slice(0, -1);
        chat.push({ ...last, text: (last.text ?? "") + text });
        return { chat };
      }
      return { chat: [...s.chat, { id: nextId++, kind: "assistant", text }] };
    }),

  appendReasoning: (text) =>
    set((s) => {
      const last = s.chat[s.chat.length - 1];
      if (last && last.kind === "reasoning" && !last.collapsed) {
        const chat = s.chat.slice(0, -1);
        chat.push({ ...last, text: (last.text ?? "") + text });
        return { chat };
      }
      return { chat: [...s.chat, { id: nextId++, kind: "reasoning", text, collapsed: false }] };
    }),

  collapseReasoning: () =>
    set((s) => ({
      chat: s.chat.map((item) => (item.kind === "reasoning" ? { ...item, collapsed: true } : item)),
    })),

  assistantToReasoning: () =>
    set((s) => {
      let idx = -1;
      for (let i = s.chat.length - 1; i >= 0; i--) {
        if (s.chat[i]!.kind === "assistant") {
          idx = i;
          break;
        }
      }
      const item = idx >= 0 ? s.chat[idx] : undefined;
      if (!item?.text?.trim()) return {};
      const chat = s.chat.slice();
      const prev = chat[idx - 1];
      if (prev && prev.kind === "reasoning" && !prev.collapsed) {
        chat[idx - 1] = {
          ...prev,
          text: `${prev.text ?? ""}${prev.text ? "\n\n" : ""}${item.text}`,
        };
        chat.splice(idx, 1);
      } else {
        chat[idx] = { ...item, kind: "reasoning", collapsed: false };
      }
      return { chat };
    }),

  toggleReasoning: (id) =>
    set((s) => ({
      chat: s.chat.map((item) =>
        item.id === id && item.kind === "reasoning" ? { ...item, collapsed: !item.collapsed } : item,
      ),
    })),

  updateToolResult: (name, ok, summary, images) =>
    set((s) => {
      for (let i = s.chat.length - 1; i >= 0; i--) {
        const it = s.chat[i]!;
        if (it.kind === "tool" && it.tool?.name === name && it.tool.ok === undefined) {
          const chat = s.chat.slice();
          chat[i] = { ...it, tool: { ...it.tool, ok, summary, ...(images?.length ? { images } : {}) } };
          return { chat };
        }
      }
      return {};
    }),

  setChatView: (view) => set(savedChat(view)),
  setChatBusy: (b) => set((s) => ({ chatBusy: b, runningChatId: b ? s.chatId : null })),
  setDiags: (items) => set({ diagnostics: items }),

  applySlidePatch: (slideId, ops) => {
    const s = get();
    const idx = s.slideDocs.findIndex((sd) => sd.doc.id === slideId);
    if (idx < 0) {
      void s.refetch();
      return;
    }
    try {
      const doc = applyPatches(structuredClone(s.slideDocs[idx]!.doc), ops) as Slide;
      const slideDocs = s.slideDocs.slice();
      slideDocs[idx] = { ...s.slideDocs[idx]!, doc };
      set({ slideDocs });
    } catch {
      void s.refetch();
    }
  },

  refetch: async () => {
    const id = get().projectId;
    if (!id) return;
    const res = await fetch(`/api/projects/${id}?chat=0`);
    if (!res.ok) return;
    const j = (await res.json()) as {
      manifest: Deck;
      slideDocs: SlideDoc[];
      canUndo?: boolean;
      canRedo?: boolean;
      saveError?: string | null;
    };
    const current = get();
    if (current.projectId !== id) return;
    const activeId = current.slideDocs[current.activeSlide]?.doc.id;
    const sameSlide = j.slideDocs.findIndex(({ doc }) => doc.id === activeId);
    const active = sameSlide >= 0 ? sameSlide : Math.min(current.activeSlide, Math.max(0, j.slideDocs.length - 1));
    const selectedId = sameSlide >= 0 && j.slideDocs[sameSlide]?.doc.elements.some((el) => el.id === current.selectedId)
      ? current.selectedId
      : null;
    set({
      manifest: j.manifest,
      slideDocs: j.slideDocs,
      activeSlide: active,
      selectedId,
      canUndo: j.canUndo ?? false,
      canRedo: j.canRedo ?? false,
      saveError: j.saveError ?? get().saveError,
    });
  },

  bumpMeasure: () => set((s) => ({ pendingMeasure: s.pendingMeasure + 1 })),
}));
