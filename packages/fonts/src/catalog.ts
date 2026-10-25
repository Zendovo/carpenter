export type FontCategory = "sans" | "serif" | "mono";

export interface FontOption {
  family: string;
  label: string;
  category: FontCategory;
  description?: string;
  /** Bundled metric-compatible Office substitution, so exports stay portable. */
  portable?: boolean;
  /** Known substitutions for imported decks. */
  aliases?: string[];
}

/**
 * Curated deck-font library. Each family has local WOFF2 faces in
 * apps/web/public/fonts/fonts.css; only used families are loaded by the browser.
 */
export const FONT_OPTIONS: FontOption[] = [
  {
    family: "Arial",
    label: "Arial",
    category: "sans",
    description: "Office-safe · Arimo metrics",
    portable: true,
  },
  {
    family: "Calibri",
    label: "Calibri",
    category: "sans",
    description: "Office-safe · Carlito metrics",
    portable: true,
  },
  {
    family: "Calibri Light",
    label: "Calibri Light",
    category: "sans",
    description: "Office-safe · Carlito fallback",
    portable: true,
  },
  {
    family: "Georgia",
    label: "Georgia",
    category: "serif",
    description: "Office-safe · Gelasio metrics",
    portable: true,
  },
  {
    family: "Cambria",
    label: "Cambria",
    category: "serif",
    description: "Office-safe · Caladea metrics",
    portable: true,
  },
  {
    family: "Times New Roman",
    label: "Times New Roman",
    category: "serif",
    description: "Office-safe · Tinos metrics",
    portable: true,
  },
  {
    family: "Courier New",
    label: "Courier New",
    category: "mono",
    description: "Office-safe · Cousine metrics",
    portable: true,
  },
  {
    family: "Inter",
    label: "Inter",
    category: "sans",
    description: "Modern UI sans",
  },
  {
    family: "Plus Jakarta Sans",
    label: "Plus Jakarta Sans",
    category: "sans",
    description: "Geometric display sans",
  },
  {
    family: "Source Sans 3",
    label: "Source Sans 3",
    category: "sans",
    description: "Humanist workhorse",
  },
  {
    family: "Space Grotesk",
    label: "Space Grotesk",
    category: "sans",
    description: "Technical display sans",
  },
  {
    family: "Lora",
    label: "Lora",
    category: "serif",
    description: "Readable contemporary serif",
  },
  {
    family: "Playfair Display",
    label: "Playfair Display",
    category: "serif",
    description: "High-contrast editorial serif",
  },
  {
    family: "JetBrains Mono",
    label: "JetBrains Mono",
    category: "mono",
    description: "Code / technical mono",
  },
];

const BY_FAMILY = new Map(FONT_OPTIONS.map((font) => [font.family.toLowerCase(), font]));

export function fontOption(family: string | undefined): FontOption | undefined {
  return family ? BY_FAMILY.get(family.trim().toLowerCase()) : undefined;
}

export function fontCategory(family: string | undefined): FontCategory {
  const known = fontOption(family);
  if (known) return known.category;
  const hay = (family ?? "").toLowerCase();
  if (/(mono|code|console|courier|typewriter)/.test(hay)) return "mono";
  if (/(serif|georgia|times|baskerville|playfair|lora|garamond|didot|bodoni|caslon)/.test(hay)) {
    return "serif";
  }
  return "sans";
}

/** Category-correct fallback stack for a requested family. */
export function fontFallbackStack(family: string | undefined): string {
  const category = fontCategory(family);
  if (category === "mono") return "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace";
  if (category === "serif") return "Georgia, 'Times New Roman', serif";
  return "Arial, Helvetica, sans-serif";
}

/** Safe CSS family declaration for a requested theme font. */
export function fontFamilyCss(family: string | undefined): string {
  const safe = (family ?? "").replace(/["'\\;{}<>]/g, "").trim() || "Arial";
  return `'${safe}', ${fontFallbackStack(safe)}`;
}

export function fontsByCategory(): Record<FontCategory, FontOption[]> {
  return {
    sans: FONT_OPTIONS.filter((f) => f.category === "sans"),
    serif: FONT_OPTIONS.filter((f) => f.category === "serif"),
    mono: FONT_OPTIONS.filter((f) => f.category === "mono"),
  };
}
