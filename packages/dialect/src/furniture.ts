import type {
  Deck,
  DeckFurniture,
  FurniturePart,
  FurnitureText,
  Slide,
  SlideNumberFurniture,
  TextElement,
} from "./types.js";

export const FURNITURE_BOXES = {
  header: { x: 60, y: 20, w: 1160, h: 28 },
  footer: { x: 60, y: 674, w: 760, h: 26 },
  date: { x: 820, y: 674, w: 180, h: 26 },
  slideNumber: { x: 1010, y: 674, w: 210, h: 26 },
} as const;

const DEFAULT_SIZE = 12;

function textElement(
  id: string,
  role: FurniturePart,
  text: string,
  item: FurnitureText | SlideNumberFurniture,
  fallbackBox: { x: number; y: number; w: number; h: number },
): TextElement {
  return {
    id,
    type: "text",
    role,
    box: item.box ?? fallbackBox,
    vAlign: "middle",
    paragraphs: [
      {
        runs: [
          {
            text,
            size: item.size ?? DEFAULT_SIZE,
            color: item.color ?? "dk1",
            font: item.font ?? "minor",
            ...(item.bold ? { bold: true } : {}),
          },
        ],
        align:
          item.align ??
          (role === "slideNumber" ? "right" : role === "date" ? "center" : "left"),
      },
    ],
  };
}

function tokenized(text: string, page: number, total: number): string {
  return text.replace(/\{page\}/g, String(page)).replace(/\{total\}/g, String(total));
}

function pageNumberText(
  config: SlideNumberFurniture,
  page: number,
  total: number,
): string {
  switch (config.format ?? "number") {
    case "number-total":
      return `${page} / ${total}`;
    case "page-number":
      return `Page ${page}`;
    default:
      return String(page);
  }
}

/** The furniture text elements for one slide, in render/export order. */
export function furnitureElements(
  deck: Deck,
  slide: Slide,
  slideIndex: number,
): TextElement[] {
  const config: DeckFurniture | undefined = deck.furniture;
  if (!config) return [];
  if (config.hideOnTitle && slideIndex === 0) return [];

  const hidden = new Set<FurniturePart>(slide.furniture?.hide ?? []);
  const total = deck.slides.length;
  const page = (config.slideNumber?.start ?? 1) + slideIndex;
  const out: TextElement[] = [];

  if (config.header?.text?.trim() && !hidden.has("header")) {
    out.push(
      textElement(
        "f.header",
        "header",
        tokenized(config.header.text, page, total),
        config.header,
        FURNITURE_BOXES.header,
      ),
    );
  }
  if (config.footer?.text?.trim() && !hidden.has("footer")) {
    out.push(
      textElement(
        "f.footer",
        "footer",
        tokenized(config.footer.text, page, total),
        config.footer,
        FURNITURE_BOXES.footer,
      ),
    );
  }
  if (config.date?.text?.trim() && !hidden.has("date")) {
    out.push(
      textElement(
        "f.date",
        "date",
        tokenized(config.date.text, page, total),
        config.date,
        FURNITURE_BOXES.date,
      ),
    );
  }
  if (config.slideNumber && !hidden.has("slideNumber")) {
    out.push(
      textElement(
        "f.page",
        "slideNumber",
        pageNumberText(config.slideNumber, page, total),
        config.slideNumber,
        FURNITURE_BOXES.slideNumber,
      ),
    );
  }
  return out;
}

export function hasFurniture(deck: Deck): boolean {
  const f = deck.furniture;
  return Boolean(
    f &&
      (f.header?.text?.trim() ||
        f.footer?.text?.trim() ||
        f.date?.text?.trim() ||
        f.slideNumber),
  );
}
