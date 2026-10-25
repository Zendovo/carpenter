import type {
  Deck,
  Layout,
  LayoutSlot,
  Slide,
  TextElement,
  Theme,
  ThemeColorKey,
} from "./types.js";

export const THEME_COLOR_KEYS: ThemeColorKey[] = [
  "dk1",
  "lt1",
  "dk2",
  "lt2",
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
  "hlink",
  "folHlink",
];

export const isThemeColor = (value: string): value is ThemeColorKey =>
  (THEME_COLOR_KEYS as string[]).includes(value);

export const DEFAULT_THEME: Theme = {
  name: "Studio Light",
  description: "Neutral studio palette with indigo accents.",
  colors: {
    dk1: "#0F172A",
    lt1: "#FFFFFF",
    dk2: "#1E293B",
    lt2: "#F1F5F9",
    accent1: "#6366F1",
    accent2: "#8B5CF6",
    accent3: "#38BDF8",
    accent4: "#10B981",
    accent5: "#F59E0B",
    accent6: "#EF4444",
    hlink: "#2563EB",
    folHlink: "#7C3AED",
  },
  fonts: { major: "Arial", minor: "Arial" },
};

export const NO_THEME: Theme = {
  name: "No theme",
  description: "Office-default colors and Calibri type.",
  colors: {
    dk1: "#000000",
    lt1: "#FFFFFF",
    dk2: "#44546A",
    lt2: "#E7E6E6",
    accent1: "#4472C4",
    accent2: "#ED7D31",
    accent3: "#A5A5A5",
    accent4: "#FFC000",
    accent5: "#5B9BD5",
    accent6: "#70AD47",
    hlink: "#0563C1",
    folHlink: "#954F72",
  },
  fonts: { major: "Calibri Light", minor: "Calibri" },
};

export const THEME_PRESETS: Theme[] = [
  DEFAULT_THEME,
  {
    name: "Studio Dark",
    description: "Dark slides with light type and violet accents.",
    colors: {
      dk1: "#F8FAFC",
      lt1: "#0F172A",
      dk2: "#CBD5E1",
      lt2: "#1E293B",
      accent1: "#818CF8",
      accent2: "#A78BFA",
      accent3: "#38BDF8",
      accent4: "#34D399",
      accent5: "#FBBF24",
      accent6: "#F87171",
      hlink: "#93C5FD",
      folHlink: "#C4B5FD",
    },
    fonts: { major: "Arial", minor: "Arial" },
  },
  {
    name: "Warm Paper",
    description: "Warm editorial palette with serif headlines.",
    colors: {
      dk1: "#292524",
      lt1: "#FFFBF5",
      dk2: "#57534E",
      lt2: "#F5EFE6",
      accent1: "#C2410C",
      accent2: "#B45309",
      accent3: "#0F766E",
      accent4: "#4D7C0F",
      accent5: "#A16207",
      accent6: "#BE123C",
      hlink: "#1D4ED8",
      folHlink: "#7E22CE",
    },
    fonts: { major: "Georgia", minor: "Arial" },
  },
  NO_THEME,
];

export const DEFAULT_LAYOUT_ID = "title-body";

export const DEFAULT_LAYOUTS: Layout[] = [
  {
    id: "title",
    name: "Title slide",
    slots: [
      {
        id: "title",
        placeholder: "ctrTitle",
        box: { x: 80, y: 220, w: 1120, h: 180 },
        style: {
          font: "major",
          size: 56,
          bold: true,
          color: "dk1",
          align: "center",
          vAlign: "middle",
        },
      },
      {
        id: "subtitle",
        placeholder: "subTitle",
        idx: 1,
        box: { x: 80, y: 420, w: 1120, h: 80 },
        style: { font: "minor", size: 24, color: "dk2", align: "center", vAlign: "middle" },
      },
    ],
  },
  {
    id: "title-body",
    name: "Title and body",
    slots: [
      {
        id: "title",
        placeholder: "title",
        box: { x: 60, y: 48, w: 1160, h: 90 },
        style: { font: "major", size: 40, bold: true, color: "dk1", vAlign: "middle" },
      },
      {
        id: "body",
        placeholder: "body",
        idx: 1,
        box: { x: 60, y: 170, w: 1160, h: 480 },
        style: { font: "minor", size: 20, color: "dk1" },
      },
    ],
  },
  {
    id: "section",
    name: "Section header",
    slots: [
      {
        id: "title",
        placeholder: "title",
        box: { x: 80, y: 260, w: 1120, h: 140 },
        style: {
          font: "major",
          size: 48,
          bold: true,
          color: "dk1",
          align: "center",
          vAlign: "middle",
        },
      },
      {
        id: "subtitle",
        placeholder: "subTitle",
        idx: 1,
        box: { x: 80, y: 420, w: 1120, h: 80 },
        style: { font: "minor", size: 24, color: "dk2", align: "center", vAlign: "middle" },
      },
    ],
  },
  {
    id: "two-column",
    name: "Two columns",
    slots: [
      {
        id: "title",
        placeholder: "title",
        box: { x: 60, y: 48, w: 1160, h: 90 },
        style: { font: "major", size: 40, bold: true, color: "dk1", vAlign: "middle" },
      },
      {
        id: "left",
        placeholder: "body",
        idx: 1,
        box: { x: 60, y: 170, w: 560, h: 480 },
        style: { font: "minor", size: 18, color: "dk1" },
      },
      {
        id: "right",
        placeholder: "body",
        idx: 2,
        box: { x: 660, y: 170, w: 560, h: 480 },
        style: { font: "minor", size: 18, color: "dk1" },
      },
    ],
  },
  {
    id: "blank",
    name: "Blank",
    slots: [],
  },
];

export function deckTheme(deck: Deck | undefined): Theme {
  return deck?.theme ?? DEFAULT_THEME;
}

export function deckLayouts(deck: Deck | undefined): Layout[] {
  return deck?.layouts && deck.layouts.length > 0 ? deck.layouts : DEFAULT_LAYOUTS;
}

export function findLayout(deck: Deck | undefined, id: string | undefined): Layout | undefined {
  if (!id) return undefined;
  return deckLayouts(deck).find((l) => l.id === id);
}

/** The layout a slide is attached to, falling back to the default template. */
export function slideLayout(deck: Deck | undefined, slide: Slide): Layout | undefined {
  return (
    findLayout(deck, slide.layout) ??
    findLayout(deck, DEFAULT_LAYOUT_ID) ??
    deckLayouts(deck)[0]
  );
}

export function findSlot(layout: Layout | undefined, slotId: string | undefined): LayoutSlot | undefined {
  if (!layout || !slotId) return undefined;
  return layout.slots.find((s) => s.id === slotId);
}

export function resolveColor(value: string | undefined, theme: Theme, fallback = "#000000"): string {
  if (!value) return fallback;
  return isThemeColor(value) ? theme.colors[value] : value;
}

export interface EffectiveBackground {
  color: string;
  /** Set when the color should be emitted as a theme scheme reference. */
  themeColor?: ThemeColorKey;
  /** True when the color comes from the theme default (maps to `bg1` in OOXML). */
  themeDefault?: boolean;
  image?: string;
  fit?: "fill" | "cover";
}

const colorFrom = (
  color: string | undefined,
  theme: Theme,
  fallback: string,
): { color: string; themeColor?: ThemeColorKey } => {
  if (color && isThemeColor(color)) {
    return { color: theme.colors[color], themeColor: color };
  }
  return { color: color ?? fallback };
};

/** slide bg → layout bg → deck default → theme light. Renderer and writer share this. */
export function effectiveBackground(deck: Deck | undefined, slide: Slide): EffectiveBackground {
  const theme = deckTheme(deck);
  const layout = slideLayout(deck, slide);

  if (slide.bg?.image) {
    return {
      ...colorFrom(slide.bg.color, theme, theme.colors.lt1),
      image: slide.bg.image,
      fit: slide.bg.fit ?? "fill",
    };
  }
  if (slide.bg?.color) return colorFrom(slide.bg.color, theme, theme.colors.lt1);
  if (layout?.background?.color) return colorFrom(layout.background.color, theme, theme.colors.lt1);
  if (deck?.defaultBackground?.image) {
    return {
      ...colorFrom(deck.defaultBackground.color, theme, theme.colors.lt1),
      image: deck.defaultBackground.image,
      fit: deck.defaultBackground.fit ?? "fill",
    };
  }
  if (deck?.defaultBackground?.color) {
    return colorFrom(deck.defaultBackground.color, theme, theme.colors.lt1);
  }
  return { color: theme.colors.lt1, themeColor: "lt1", themeDefault: true };
}

/** Default text color (tx1) for a deck. Runs can override it. */
export function effectiveTextColor(deck: Deck | undefined): string {
  return deckTheme(deck).colors.dk1;
}

const TEXT_PLACEHOLDERS = new Set(["title", "body", "ctrTitle", "subTitle"]);

/**
 * Materialise a layout as empty, editable text placeholders. Boxes are baked
 * into the slide so renderer/checker stay absolute; `slot` preserves the link
 * to the layout for OOXML placeholders.
 */
export function layoutPlaceholderElements(layout: Layout, slideId: string): TextElement[] {
  return layout.slots
    .filter((slot) => TEXT_PLACEHOLDERS.has(slot.placeholder))
    .map((slot) => ({
      id: `${slideId}.${slot.id}`,
      type: "text" as const,
      role: slot.placeholder,
      slot: slot.id,
      box: { ...slot.box },
      ...(slot.style?.vAlign ? { vAlign: slot.style.vAlign } : {}),
      paragraphs: [],
    }));
}
