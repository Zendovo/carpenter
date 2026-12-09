import {
  CANVAS, deckTheme, effectiveBackground, findSlot, furnitureElements, isConnectorShape,
  isDiagram, resolveColor, resolveComposition, resolveDiagram, shapeGeometryKind, slideLayout,
} from "@carpenter/dialect";
import type { Box, Deck, Element, Run, ShapeElement, Slide, SlotStyle, TableElement, TextElement, Theme } from "@carpenter/dialect";
import type {
  CanvasKit, CanvasKitInitOptions, Image, Paragraph as SkParagraph, Path, Surface, TextStyle,
} from "canvaskit-wasm";

type FontBytes = readonly Uint8Array[];
type CanvasKitInit = (options: CanvasKitInitOptions) => Promise<CanvasKit>;

interface SkiaOptions {
  cacheLayout?: boolean;
}

interface BrowserOptions extends SkiaOptions {
  mode: "cpu" | "gpu";
  jsUrl: string;
  wasmUrl: string;
  fontUrls: string[];
  preserveDrawingBuffer?: boolean;
}

interface TextBlock {
  body: SkParagraph;
  marker?: SkParagraph;
  indent: number;
  y: number;
}

interface TextLayout {
  blocks: TextBlock[];
  height: number;
}

const CACHE_LIMIT = 512;

function keepRecent<K, V>(cache: Map<K, V>, key: K, value: V, discard: (old: V) => void): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) {
    const [oldKey, oldValue] = cache.entries().next().value!;
    cache.delete(oldKey);
    discard(oldValue);
  }
}

function releaseText(layout: TextLayout): void {
  for (const { body, marker } of layout.blocks) {
    body.delete();
    marker?.delete();
  }
}

const fontAliases: Record<string, string> = {
  Arial: "Arimo",
  Calibri: "Carlito",
  "Calibri Light": "Carlito",
  Cambria: "Caladea",
  "Courier New": "Cousine",
  Georgia: "Gelasio",
  "Times New Roman": "Tinos",
};

function fitImage(box: Box, iw: number, ih: number, fit: "fill" | "cover" | "contain") {
  let source = [0, 0, iw, ih];
  let target = [box.x, box.y, box.x + box.w, box.y + box.h];
  if (fit === "cover") {
    const scale = Math.max(box.w / iw, box.h / ih);
    const w = box.w / scale;
    const h = box.h / scale;
    source = [(iw - w) / 2, (ih - h) / 2, (iw + w) / 2, (ih + h) / 2];
  } else if (fit === "contain") {
    const scale = Math.min(box.w / iw, box.h / ih);
    const w = iw * scale;
    const h = ih * scale;
    const x = box.x + (box.w - w) / 2;
    const y = box.y + (box.h - h) / 2;
    target = [x, y, x + w, y + h];
  }
  return { source, target };
}

function shapePath(el: ShapeElement): { path: string; connector?: number[] } {
  const { w, h } = el.box;
  const polygon = (points: number[], closed = true) => ({
    path: "M" + points.join(" ") + (closed ? "Z" : ""),
    ...(!closed && { connector: points }),
  });
  switch (shapeGeometryKind(el)) {
    case "rect": return polygon([0, 0, w, 0, w, h, 0, h]);
    case "roundRect": {
      const r = Math.min(w, h) * 0.08;
      return { path: `M${r} 0H${w - r}Q${w} 0 ${w} ${r}V${h - r}Q${w} ${h} ${w - r} ${h}H${r}Q0 ${h} 0 ${h - r}V${r}Q0 0 ${r} 0Z` };
    }
    case "ellipse": return { path: `M0 ${h / 2}A${w / 2} ${h / 2} 0 1 0 ${w} ${h / 2}A${w / 2} ${h / 2} 0 1 0 0 ${h / 2}Z` };
    case "triangle": return polygon([w / 2, 0, w, h, 0, h]);
    case "diamond": return polygon([w / 2, 0, w, h / 2, w / 2, h, 0, h / 2]);
    case "hexagon": return polygon([w * 0.25, 0, w * 0.75, 0, w, h / 2, w * 0.75, h, w * 0.25, h, 0, h / 2]);
    case "star5": return polygon(Array.from({ length: 10 }, (_, i) => {
      const angle = -Math.PI / 2 + i * Math.PI / 5;
      const radius = i % 2 === 0 ? 0.5 : 0.21;
      return [w / 2 + Math.cos(angle) * w * radius, h / 2 + Math.sin(angle) * h * radius];
    }).flat());
    case "elbow": return polygon([0, 0, w / 2, 0, w / 2, h, w, h], false);
    case "curve": return {
      path: `M0 0C${w * 0.35} 0 ${w * 0.65} ${h} ${w} ${h}`,
      connector: [0, 0, w * 0.35, 0, w * 0.65, h, w, h],
    };
    case "polyline":
    case "scribble": return polygon(
      (el.points && el.points.length >= 2 ? el.points : [{ x: 0, y: 0 }, { x: 1, y: 1 }])
        .flatMap(({ x, y }) => [x * w, y * h]),
      false,
    );
    case "line":
    case "arrow": return polygon([0, 0, w, h], false);
  }
}

export function createSkiaRenderer(
  kit: CanvasKit,
  surface: Surface,
  assets: ReadonlyMap<string, Uint8Array>,
  fonts: FontBytes,
  options: SkiaOptions = {},
) {
  const canvas = surface.getCanvas();
  const provider = kit.TypefaceFontProvider.Make();
  const families = new Map<string, string>();
  const images = new Map<string, Image>();
  const textCache = new Map<TextElement, { theme: Theme; slot?: SlotStyle; layout: TextLayout }>();
  const pathCache = new Map<string, { path: Path; connector?: number[] }>();
  const fill = new kit.Paint();
  const stroke = new kit.Paint();
  fill.setAntiAlias(true);
  stroke.setAntiAlias(true);
  stroke.setStyle(kit.PaintStyle.Stroke);

  function dispose(): void {
    for (const entry of textCache.values()) releaseText(entry.layout);
    textCache.clear();
    for (const entry of pathCache.values()) entry.path.delete();
    pathCache.clear();
    for (const image of images.values()) image.delete();
    fill.delete();
    stroke.delete();
    provider.delete();
    surface.dispose();
  }

  try {
    for (const bytes of fonts) {
      const fontBuffer = Uint8Array.from(bytes).buffer;
      const face = kit.Typeface.MakeFreeTypeFaceFromData(fontBuffer);
      if (!face) throw new Error("CanvasKit could not decode a configured font");
      const family = face.getFamilyName();
      face.delete();
      families.set(family.toLowerCase(), family);
      provider.registerFont(fontBuffer, family);
    }
    if (families.size === 0) throw new Error("CanvasKit requires at least one configured font");
    for (const [src, bytes] of assets) {
      const image = kit.MakeImageFromEncoded(bytes);
      if (!image) throw new Error(`CanvasKit could not decode image '${src}'`);
      images.set(src, image);
    }
  } catch (error) {
    dispose();
    throw error;
  }
  const fallbackFamily = families.get("inter") ?? families.values().next().value!;
  const color = (value: string) => kit.parseColorString(value);

  function textStyle(run: Run, slot: SlotStyle | undefined, theme: Theme, lineHeight: number): TextStyle {
    const ref = run.font ?? slot?.font ?? "minor";
    const family = ref === "major" || ref === "minor" ? theme.fonts[ref] : ref;
    const resolved = families.get(family.toLowerCase()) ?? families.get(fontAliases[family]?.toLowerCase() ?? "");
    const bold = run.bold ?? slot?.bold;
    const italic = run.italic ?? slot?.italic;
    return new kit.TextStyle({
      color: color(resolveColor(run.color ?? slot?.color, theme, theme.colors.dk1)),
      fontFamilies: [...new Set([resolved ?? fallbackFamily, ...families.values()])],
      fontSize: run.size ?? slot?.size ?? 20,
      fontStyle: {
        weight: bold ? kit.FontWeight.Bold : kit.FontWeight.Normal,
        width: kit.FontWidth.Normal,
        slant: italic ? kit.FontSlant.Italic : kit.FontSlant.Upright,
      },
      fontVariations: resolved === "Inter" || (!resolved && fallbackFamily === "Inter")
        ? [{ axis: "wght", value: bold ? 700 : 400 }]
        : undefined,
      heightMultiplier: lineHeight,
      halfLeading: true,
      decoration: run.underline ? kit.UnderlineDecoration : undefined,
    });
  }

  function paragraph(
    runs: readonly Run[], slot: SlotStyle | undefined, theme: Theme, width: number,
    align: SlotStyle["align"], lineHeight: number, baseSize = 20,
  ): SkParagraph {
    const textAlign = {
      left: kit.TextAlign.Left,
      center: kit.TextAlign.Center,
      right: kit.TextAlign.Right,
      justify: kit.TextAlign.Justify,
    };
    const baseStyle = textStyle({ text: "", size: baseSize }, undefined, theme, lineHeight);
    const builder = kit.ParagraphBuilder.MakeFromFontProvider(new kit.ParagraphStyle({
      textStyle: baseStyle,
      textAlign: textAlign[align ?? "left"],
      strutStyle: {
        strutEnabled: true,
        fontFamilies: baseStyle.fontFamilies,
        fontSize: baseSize,
        heightMultiplier: lineHeight,
        halfLeading: true,
      },
    }), provider);
    try {
      // HTML collapses whitespace across inline runs and trims it at line boundaries.
      let lastSpace = true;
      runs.forEach((run, index) => {
        let text = run.text.replace(/[\t\n\r\f ]+/g, " ");
        if (lastSpace) text = text.replace(/^ /, "");
        if (index === runs.length - 1) text = text.replace(/ $/, "");
        if (!text) return;
        lastSpace = text.endsWith(" ");
        builder.pushStyle(textStyle(run, slot, theme, lineHeight));
        builder.addText(text);
        builder.pop();
      });
      if (!builder.getText()) builder.addText("\u00a0");
      const result = builder.build();
      result.layout(Math.max(1, width));
      return result;
    } finally {
      builder.delete();
    }
  }

  function layoutText(element: TextElement, slot: SlotStyle | undefined, theme: Theme): TextLayout {
    const { box } = element;
    let height = 0;
    let after = 0;
    const blocks = element.paragraphs.map((p) => {
      const bullet = p.bullet === "dot" ? "•" : p.bullet === "dash" ? "-" : p.bullet === "number" ? "1." : "";
      const indent = (p.level ?? 0) * 36 + (bullet ? 24 : 0);
      height += Math.max(after, p.spaceBefore ?? 0);
      const y = height;
      const body = paragraph(p.runs, slot, theme, box.w - indent, p.align ?? slot?.align, 1.25);
      const marker = bullet ? paragraph([{ text: bullet }], undefined, theme, 20, "right", 1.25) : undefined;
      height += body.getHeight();
      after = p.spaceAfter ?? 0;
      return { body, marker, indent, y };
    });
    return { blocks, height: height + after };
  }

  function drawText(element: TextElement, slot: SlotStyle | undefined, theme: Theme): void {
    const { box } = element;
    let cached = textCache.get(element);
    if (cached && (cached.theme !== theme || cached.slot !== slot)) {
      releaseText(cached.layout);
      textCache.delete(element);
      cached = undefined;
    }
    const layout = cached?.layout ?? layoutText(element, slot, theme);
    if (options.cacheLayout) {
      // Deck patches replace authored text elements, so an immutable reference invalidates layout.
      keepRecent(textCache, element, { theme, slot, layout }, (entry) => releaseText(entry.layout));
    }
    const align = element.vAlign ?? slot?.vAlign;
    const offset = align === "middle" ? (box.h - layout.height) / 2 : align === "bottom" ? box.h - layout.height : 0;
    try {
      for (const { body, marker, indent, y } of layout.blocks) {
        const left = box.x + indent;
        const top = box.y + offset + y;
        canvas.drawParagraph(body, left, top);
        if (marker) {
          canvas.drawParagraph(marker, left - 24, top + body.getAlphabeticBaseline() - marker.getAlphabeticBaseline());
        }
      }
    } finally {
      if (!options.cacheLayout) releaseText(layout);
    }
  }

  function drawImage(src: string, box: Box, fit: "fill" | "cover" | "contain" = "fill"): void {
    const image = images.get(src);
    if (!image) throw new Error(`CanvasKit image '${src}' was not prepared`);
    const { source, target } = fitImage(box, image.width(), image.height(), fit);
    canvas.drawImageRectOptions(image, source, target, kit.FilterMode.Linear, kit.MipmapMode.None);
  }

  function drawShape(element: ShapeElement, theme: Theme): void {
    const { x, y, w, h } = element.box;
    // The local-coordinate path is shared across elements and survives position/flip changes.
    const key = options.cacheLayout ? JSON.stringify([shapeGeometryKind(element), w, h, element.points]) : undefined;
    let entry = key ? pathCache.get(key) : undefined;
    if (!entry) {
      const geometry = shapePath(element);
      const path = kit.Path.MakeFromSVGString(geometry.path);
      if (!path) throw new Error(`Invalid shape geometry for '${element.id}'`);
      entry = { path, connector: geometry.connector };
    }
    if (key) keepRecent(pathCache, key, entry, (old) => old.path.delete());
    const { path, connector } = entry;
    const lineLike = isConnectorShape(element.shape) || element.shape === "polyline" || element.shape === "scribble";
    const fillRef = element.fill ?? (lineLike ? "none" : "accent1");
    const width = element.stroke?.width ?? 2;
    const strokeColor = color(resolveColor(element.stroke?.color ?? "dk1", theme));
    canvas.save();
    try {
      canvas.translate(x + (element.flipH ? w : 0), y + (element.flipV ? h : 0));
      canvas.scale(element.flipH ? -1 : 1, element.flipV ? -1 : 1);
      if (fillRef !== "none") {
        fill.setColor(color(resolveColor(fillRef, theme)));
        canvas.drawPath(path, fill);
      }
      if (width <= 0) return;
      stroke.setColor(strokeColor);
      stroke.setStrokeWidth(width);
      stroke.setStrokeCap(lineLike ? kit.StrokeCap.Round : kit.StrokeCap.Butt);
      stroke.setStrokeJoin(lineLike ? kit.StrokeJoin.Round : kit.StrokeJoin.Miter);
      const dash = element.stroke?.dash;
      const effect = dash === "dash" || dash === "dot" ? kit.PathEffect.MakeDash([
        dash === "dash" ? Math.max(4, width * 3) : Math.max(1, width),
        Math.max(3, width * 2),
      ]) : null;
      stroke.setPathEffect(effect);
      effect?.delete();
      canvas.drawPath(path, stroke);
      const arrow = element.arrow ?? (element.shape === "arrow" ? "end" : undefined);
      const points = connector;
      if (points?.length && arrow) {
        const drawArrow = (tip: number, next: number) => {
          const tx = points[tip]!;
          const ty = points[tip + 1]!;
          const dx = tx - points[next]!;
          const dy = ty - points[next + 1]!;
          if (!dx && !dy) return;
          const marker = kit.Path.MakeFromSVGString(`M0 0L${-8 * width} ${4 * width}V${-4 * width}Z`)!;
          canvas.save();
          canvas.translate(tx, ty);
          canvas.rotate(Math.atan2(dy, dx) * 180 / Math.PI, 0, 0);
          fill.setColor(strokeColor);
          canvas.drawPath(marker, fill);
          canvas.restore();
          marker.delete();
        };
        if (arrow === "start" || arrow === "both") drawArrow(0, 2);
        if (arrow === "end" || arrow === "both") drawArrow(points.length - 2, points.length - 4);
      }
    } finally {
      canvas.restore();
      if (!key) path.delete();
    }
  }

  function drawTable(element: TableElement, theme: Theme): void {
    const { box, rows, style } = element;
    const columns = Math.max(1, ...rows.map((row) => row.length));
    function spans(weights: number[] | undefined, count: number, length: number): number[] {
      const values = weights?.length === count ? weights : new Array<number>(count).fill(1);
      const sum = values.reduce((acc, value) => acc + value, 0);
      return values.map((value) => value / sum * length);
    }
    const widths = spans(element.columns, columns, box.w);
    const heights = spans(element.rowHeights, rows.length, box.h);
    const borderWidth = style?.borderWidth ?? 1;
    let y = box.y;
    rows.forEach((row, rowIndex) => {
      const header = element.header !== false && rowIndex === 0;
      const banded = element.header !== false && rowIndex !== 0 && rowIndex % 2 === 0;
      const h = heights[rowIndex]!;
      let x = box.x;
      widths.forEach((w, column) => {
        const cell = row[column] ?? { text: "" };
        const cellFill = cell.fill ?? (header ? style?.headerFill ?? "accent1" : banded ? style?.bandFill ?? "lt2" : undefined);
        const rect = [x, y, x + w, y + h];
        if (cellFill) {
          fill.setColor(color(resolveColor(cellFill, theme)));
          canvas.drawRect(rect, fill);
        }
        if (borderWidth > 0) {
          stroke.setColor(color(resolveColor(style?.borderColor ?? "dk2", theme)));
          stroke.setStrokeWidth(borderWidth);
          stroke.setPathEffect(null);
          canvas.drawRect(rect, stroke);
        }
        const size = cell.size ?? style?.size ?? 14;
        const content = paragraph([{
          ...cell, size, bold: cell.bold ?? header, font: cell.font ?? style?.font,
          color: cell.color ?? (header ? style?.headerColor ?? "lt1" : style?.color ?? "dk1"),
        }], undefined, theme, w - 16, cell.align, 1.2, size);
        const offset = cell.vAlign === "top" ? 6 : cell.vAlign === "bottom"
          ? h - content.getHeight() - 6 : (h - content.getHeight()) / 2;
        canvas.save();
        canvas.clipRect(rect, kit.ClipOp.Intersect, false);
        canvas.drawParagraph(content, x + 8, y + offset);
        canvas.restore();
        content.delete();
        x += w;
      });
      y += h;
    });
  }

  function draw(deck: Deck, slide: Slide, index: number, _timeMs?: number): void {
    const theme = deckTheme(deck);
    const layout = slideLayout(deck, slide);
    const background = effectiveBackground(deck, slide);
    function paint(element: Element): void {
      if (element.type === "text") drawText(element, findSlot(layout, element.slot)?.style, theme);
      else if (element.type === "shape") drawShape(element, theme);
      else if (element.type === "image") drawImage(element.src, element.box, element.fit);
      else if (element.type === "table") drawTable(element, theme);
      else if (element.type === "composition") {
        const result = resolveComposition(element);
        if ("error" in result) throw new Error(result.error);
        if (result.backdrop) paint(result.backdrop);
        result.children.forEach(paint);
      } else if (isDiagram(element)) {
        const result = resolveDiagram(element);
        if ("error" in result) throw new Error(result.error);
        result.elements.forEach(paint);
      } else {
        throw new Error(`CanvasKit experiment does not render '${element.type}' elements`);
      }
    }
    canvas.clear(color(background.color));
    if (background.image) drawImage(background.image, { x: 0, y: 0, ...CANVAS }, background.fit);
    slide.elements.forEach(paint);
    furnitureElements(deck, slide, index).forEach(paint);
    surface.flush();
  }

  function png(): Uint8Array {
    const snapshot = surface.makeImageSnapshot();
    try {
      const encoded = snapshot.encodeToBytes(kit.ImageFormat.PNG);
      if (!encoded) throw new Error("CanvasKit PNG encoding failed");
      return encoded;
    } finally {
      snapshot.delete();
    }
  }

  return { draw, png, dispose };
}

const browserModules = new Map<string, Promise<CanvasKit>>();

function loadBrowserKit(jsUrl: string, wasmUrl: string): Promise<CanvasKit> {
  const key = `${jsUrl} ${wasmUrl}`;
  const existing = browserModules.get(key);
  if (existing) return existing;
  const loaded = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = jsUrl;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Cannot load CanvasKit from '${jsUrl}'`));
    document.head.append(script);
  }).then(() => {
    const init = (window as Window & { CanvasKitInit?: CanvasKitInit }).CanvasKitInit;
    if (!init) throw new Error(`CanvasKit initializer unavailable after loading '${jsUrl}'`);
    return init({ locateFile: () => wasmUrl });
  });
  browserModules.set(key, loaded);
  return loaded;
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed loading '${url}': ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

export async function createSkia(host: HTMLElement, assets: ReadonlyMap<string, string>, options: BrowserOptions) {
  const [kit, fonts, encodedImages] = await Promise.all([
    loadBrowserKit(options.jsUrl, options.wasmUrl),
    Promise.all(options.fontUrls.map(fetchBytes)),
    Promise.all([...assets].map(async ([src, url]) => [src, await fetchBytes(url)] as const)),
  ]);
  const element = document.createElement("canvas");
  element.width = CANVAS.w;
  element.height = CANVAS.h;
  let surface: Surface;
  let removeContext = () => {};
  let finish = () => {};
  let metadata: Record<string, unknown> = { skiaSurface: "software", cacheLayout: options.cacheLayout ?? false };

  if (options.mode === "gpu") {
    // Do not use MakeWebGLCanvasSurface, which can silently fall back to raster.
    const context = kit.GetWebGLContext(element, {
      majorVersion: 2,
      alpha: 0,
      antialias: 1,
      stencil: 1,
      failIfMajorPerformanceCaveat: 1,
      preserveDrawingBuffer: options.preserveDrawingBuffer ? 1 : 0,
    });
    if (!context) throw new Error("CanvasKit could not create WebGL2 without a major performance caveat");
    const webgl = element.getContext("webgl2")!;
    const debugInfo = webgl.getExtension("WEBGL_debug_renderer_info");
    const renderer: unknown = webgl.getParameter(debugInfo?.UNMASKED_RENDERER_WEBGL ?? webgl.RENDERER);
    const gpuContext = kit.MakeWebGLContext(context);
    if (!gpuContext) {
      kit.deleteContext(context);
      throw new Error(`CanvasKit could not bind WebGL2 context (${String(renderer)})`);
    }
    removeContext = () => {
      gpuContext.delete();
      kit.deleteContext(context);
    };
    const target = kit.MakeOnScreenGLSurface(gpuContext, CANVAS.w, CANVAS.h, kit.ColorSpace.SRGB);
    if (!target?.reportBackendTypeIsGPU()) {
      target?.dispose();
      removeContext();
      throw new Error(`CanvasKit did not create a GPU surface (${String(renderer)})`);
    }
    surface = target;
    metadata = {
      ...metadata, skiaSurface: "gpu", renderer, samples: target.sampleCnt(),
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    };
    finish = () => webgl.finish();
  } else {
    const target = kit.MakeSWCanvasSurface(element);
    if (!target) throw new Error("CanvasKit could not create a raster canvas surface");
    surface = target;
  }

  try {
    const renderer = createSkiaRenderer(kit, surface, new Map(encodedImages), fonts, options);
    host.replaceChildren(element);
    return {
      ...renderer,
      metadata,
      finish,
      dispose() {
        renderer.dispose();
        removeContext();
        element.remove();
      },
    };
  } catch (error) {
    removeContext();
    throw error;
  }
}
