import { create } from "zustand";
import { applyPatches, type ChatAnnotation, type Deck, type Diagnostic, type PatchOp, type ShapeKind, type Slide, type SlideDoc } from "@carpenter/dialect";

export interface ChatItem {
  id: number;
  kind: "user" | "assistant" | "reasoning" | "system" | "tool";
  text?: string;
  annotations?: ChatAnnotation[];
  collapsed?: boolean;
  tool?: {
    name: string;
    args?: unknown;
    ok?: boolean;
    summary?: string;
    images?: { url: string; alt?: string; width?: number; height?: number }[];
  };
}

interface AppState {
  projectId: string | null;
  manifest: Deck | null;
  slideDocs: SlideDoc[];
  activeSlide: number;
  selectedId: string | null;
  annotations: ChatAnnotation[];
  chat: ChatItem[];
  chatBusy: boolean;
  model: string | null;
  diagnostics: Diagnostic[];
  pendingMeasure: number;
  canUndo: boolean;
  canRedo: boolean;
  drawTool: ShapeKind | null;
  presenting: boolean;
  presentIndex: number;
  setProject: (id: string, manifest: Deck, slideDocs: SlideDoc[], history?: { canUndo: boolean; canRedo: boolean; model?: string | null }) => void;
  setActive: (n: number) => void;
  select: (id: string | null) => void;
  addAnnotation: (annotation: ChatAnnotation) => void;
  removeAnnotation: (slide: number, elementId: string) => void;
  clearAnnotations: () => void;
  setModel: (model: string) => void;
  setDrawTool: (tool: ShapeKind | null) => void;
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
  manifest: null,
  slideDocs: [],
  activeSlide: 0,
  selectedId: null,
  annotations: [],
  chat: [],
  chatBusy: false,
  model: null,
  diagnostics: [],
  pendingMeasure: 0,
  canUndo: false,
  canRedo: false,
  drawTool: null,
  presenting: false,
  presentIndex: 0,

  setProject: (id, manifest, slideDocs, history) =>
    set((s) => ({
      projectId: id,
      manifest,
      slideDocs,
      activeSlide: 0,
      selectedId: null,
      annotations: [],
      diagnostics: [],
      canUndo: history?.canUndo ?? false,
      canRedo: history?.canRedo ?? false,
      chat: [],
      chatBusy: false,
      model: history?.model ?? null,
      pendingMeasure: s.pendingMeasure + 1,
      drawTool: null,
      presenting: false,
      presentIndex: 0,
    })),
  setActive: (n) => set({ activeSlide: n }),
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
  setModel: (model) => set({ model }),
  setDrawTool: (tool) => set({ drawTool: tool, selectedId: null }),
  startPresenting: (n) => {
    const count = get().slideDocs.length;
    if (count === 0) return;
    set({ presenting: true, presentIndex: Math.max(0, Math.min(count - 1, n)), drawTool: null, selectedId: null });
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

  setChatBusy: (b) => set({ chatBusy: b }),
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
    const res = await fetch(`/api/projects/${id}`);
    if (!res.ok) return;
    const j = (await res.json()) as {
      manifest: Deck;
      slideDocs: SlideDoc[];
      canUndo?: boolean;
      canRedo?: boolean;
    };
    const active = Math.min(get().activeSlide, Math.max(0, j.slideDocs.length - 1));
    set({
      manifest: j.manifest,
      slideDocs: j.slideDocs,
      activeSlide: active,
      canUndo: j.canUndo ?? false,
      canRedo: j.canRedo ?? false,
    });
  },

  bumpMeasure: () => set((s) => ({ pendingMeasure: s.pendingMeasure + 1 })),
}));
