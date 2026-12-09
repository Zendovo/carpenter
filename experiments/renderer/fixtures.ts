import { DEFAULT_THEME, type Deck, type Element, type Slide } from "@carpenter/dialect";

export const IMAGE_SRC = "assets/hero.png";
export const VIEWPORT = { width: 1280, height: 720 };
export const WORKLOADS = ["standard", "dense"] as const;
export type Workload = typeof WORKLOADS[number];

export function fixture(workload: Workload): Omit<Deck, "slides"> & { slides: Slide[] } {
  const slides = [0, 1].map((version): Slide => {
    const elements: Element[] = [
      {
        id: "title", type: "text", box: { x: 48, y: 32, w: 1184, h: 54 },
        paragraphs: [{ runs: [{ text: version ? "Review the second quarter" : "Review the first quarter", size: 42, bold: true }] }],
      },
      {
        id: "summary", type: "text", box: { x: 48, y: 93, w: 620, h: 78 },
        paragraphs: [
          { runs: [{ text: "Three regions", bold: true }, { text: " exceeded their original forecast. Two teams will revisit the milestone before the next reporting window." }], spaceAfter: 5 },
          { runs: [{ text: "Draft for discussion", size: 14, color: "accent1" }] },
        ],
      },
      { id: "hero", type: "image", src: IMAGE_SRC, fit: "cover", box: { x: 685, y: 90, w: 370, h: 85 } },
      { id: "detail", type: "image", src: IMAGE_SRC, fit: "contain", box: { x: 1080, y: 90, w: 152, h: 85 } },
    ];
    const [columns, rows] = workload === "dense" ? [8, 6] : [4, 3];
    const width = 1184 / columns;
    const height = 498 / rows;
    for (let cell = 0; cell < columns * rows; cell++) {
      const x = 48 + (cell % columns) * width;
      const y = 194 + Math.floor(cell / columns) * height;
      elements.push(
        { id: `panel${cell}`, type: "shape", shape: "rect", fill: "lt2", stroke: { width: 0 }, box: { x, y, w: width - 10, h: height - 9 } },
        { id: `dot${cell}`, type: "shape", shape: "ellipse", fill: cell % 2 ? "accent1" : "accent3", stroke: { width: 0 }, box: { x: x + 12, y: y + 12, w: 12, h: 12 } },
        { id: `line${cell}`, type: "shape", shape: "line", flipH: cell % 2 === 0, stroke: { color: "accent2", width: 2 }, box: { x: x + 12, y: y + height - 22, w: width - 34, h: 3 } },
        {
          id: `label${cell}`, type: "text", box: { x: x + 33, y: y + 7, w: width - 48, h: height - 28 },
          paragraphs: [
            { runs: [{ text: `${version ? "Region" : "Team"} ${cell + 1}`, bold: true, size: workload === "dense" ? 14 : 19 }], spaceAfter: 3 },
            { runs: [{ text: "Delivery on pace for the revised target", size: workload === "dense" ? 12 : 16 }] },
          ],
        },
      );
    }
    return { id: `perf-${workload}-${version}`, elements };
  });
  return { version: 1, theme: { ...DEFAULT_THEME, fonts: { major: "Inter", minor: "Inter" } }, slides };
}

export function movingElementIds(slide: Slide): string[] {
  return slide.elements.filter((element) => element.id.startsWith("dot")).slice(0, 12).map((element) => element.id);
}
