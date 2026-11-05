import test from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import { writeDeck, type Asset } from "../src/write.js";
import { cpt, emu, esc, imageSize } from "../src/xml.js";
import {
  DEFAULT_LAYOUTS,
  DEFAULT_THEME,
  layoutPlaceholderElements,
  type DeckBundle,
  type Slide,
} from "@carpenter/dialect";

const PNG_1X1 = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

const slide1: Slide = {
  id: "s1",
  bg: { color: "#0F172A" },
  elements: [
    {
      id: "s1.title",
      type: "text",
      role: "title",
      box: { x: 60, y: 80, w: 1160, h: 120 },
      paragraphs: [
        { runs: [{ text: "A & B < C", bold: true, size: 56, color: "#EF4444" }], align: "center" },
      ],
    },
    {
      id: "hero",
      type: "image",
      box: { x: 660, y: 300, w: 560, h: 420 },
      src: "assets/hero.png",
      fit: "contain",
      alt: "a & b",
    },
  ],
};

const slide2: Slide = {
  id: "s2",
  bg: { image: "assets/hero.png", fit: "cover" },
  notes: "Speaker notes & <stuff>",
  elements: [
    {
      id: "cover",
      type: "image",
      box: { x: 100, y: 100, w: 400, h: 400 },
      src: "assets/hero.png",
      fit: "cover",
    },
  ],
};

const bundle: DeckBundle = {
  manifest: { version: 1, title: "Demo & <deck>", author: "Ada", slides: [slide1, slide2] },
  slideDocs: [{ doc: slide1 }, { doc: slide2 }],
};

const assets = new Map<string, Asset>([
  ["assets/hero.png", { bytes: PNG_1X1, mime: "image/png", w: 512, h: 256 }],
]);

function partsOf(deck = bundle, assetMap = assets): Record<string, string> {
  const zip = writeDeck(deck, assetMap);
  const entries = unzipSync(zip);
  return Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strFromU8(v)]));
}

test("units: px → EMU and px → centipoints are exact on the 1280×720 canvas", () => {
  assert.equal(emu(1280), 12192000);
  assert.equal(emu(720), 6858000);
  assert.equal(emu(1), 9525);
  assert.equal(emu(0.5), 4763);
  assert.equal(cpt(56), 4200);
  assert.equal(cpt(20), 1500);
});

test("xml: escaping covers all five entities", () => {
  assert.equal(esc(`&<>"'`), "&amp;&lt;&gt;&quot;&apos;");
});

test("imageSize: PNG dimensions are sniffed from IHDR", () => {
  assert.deepEqual(imageSize(PNG_1X1), { w: 1, h: 1 });
});

test("imageSize: SVG dimensions come from width/height or viewBox", () => {
  assert.deepEqual(
    imageSize(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"></svg>')),
    { w: 240, h: 120 },
  );
  assert.deepEqual(
    imageSize(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"></svg>')),
    { w: 320, h: 180 },
  );
});

test("writer: OPC bundle contains the required parts", () => {
  const parts = partsOf();
  for (const path of [
    "[Content_Types].xml",
    "_rels/.rels",
    "ppt/presentation.xml",
    "ppt/_rels/presentation.xml.rels",
    "ppt/slides/slide1.xml",
    "ppt/slides/slide2.xml",
    "ppt/slides/_rels/slide1.xml.rels",
    "ppt/notesSlides/notesSlide1.xml",
    "ppt/notesSlides/_rels/notesSlide1.xml.rels",
    "ppt/slideMasters/slideMaster1.xml",
    "ppt/slideLayouts/slideLayout1.xml",
    "ppt/notesMasters/notesMaster1.xml",
    "ppt/theme/theme1.xml",
    "ppt/theme/theme2.xml",
    "ppt/media/image1.png",
    "docProps/core.xml",
  ]) {
    assert.ok(parts[path] !== undefined, `missing ${path}`);
  }
  assert.match(parts["ppt/presentation.xml"]!, /<p:sldSz cx="12192000" cy="6858000"\/>/);
  assert.match(parts["[Content_Types].xml"]!, /Extension="png"/);
});

test("writer: text runs map to DrawingML with escaping and size", () => {
  const slide = partsOf()["ppt/slides/slide1.xml"]!;
  assert.match(slide, /<a:t>A &amp; B &lt; C<\/a:t>/);
  assert.match(slide, /sz="4200"/);
  assert.match(slide, /val="EF4444"/);
  assert.match(slide, /algn="ctr"/);
  assert.match(slide, /anchor="t"/);
});

test("writer: images get relationships and contain/cover geometry", () => {
  const parts = partsOf();
  const rels1 = parts["ppt/slides/_rels/slide1.xml.rels"]!;
  assert.match(rels1, /Type="[^"]*\/image" Target="\.\.\/media\/image1\.png"/);
  assert.match(parts["ppt/slides/slide1.xml"]!, /<a:blip r:embed="rId2"\/>/);
  // contain: 512×256 asset inside 560×420 → 560×280 at x=660, y=370
  assert.match(parts["ppt/slides/slide1.xml"]!, /<a:off x="6286500" y="3524250"\/>/);
  // cover: background crop + element crop
  assert.match(parts["ppt/slides/slide2.xml"]!, /<p:bg>.*<a:srcRect /);
  assert.match(parts["ppt/slides/slide2.xml"]!, /<a:srcRect l="\d+" r="\d+"\/>/);
});

test("writer: notes become a notesSlide part and core props are escaped", () => {
  const parts = partsOf();
  assert.match(parts["ppt/notesSlides/notesSlide1.xml"]!, /Speaker notes &amp; &lt;stuff&gt;/);
  assert.match(parts["docProps/core.xml"]!, /<dc:title>Demo &amp; &lt;deck&gt;<\/dc:title>/);
  assert.match(parts["docProps/core.xml"]!, /<dc:creator>Ada<\/dc:creator>/);
});

test("writer: missing image assets are skipped rather than emitting dangling rels", () => {
  const parts = partsOf(bundle, new Map());
  assert.doesNotMatch(parts["ppt/slides/slide1.xml"]!, /<p:pic>/);
  assert.doesNotMatch(parts["ppt/slides/_rels/slide1.xml.rels"]!, /\/image/);
});

const chartSlide: Slide = {
  id: "c1",
  elements: [
    {
      id: "c1.chart",
      type: "chart",
      box: { x: 80, y: 120, w: 1000, h: 500 },
      chart: {
        kind: "column",
        title: "Revenue by quarter",
        categories: ["Q1", "Q2"],
        series: [{ name: "Revenue", values: [3, 7] }],
        dataLabels: true,
      },
    },
  ],
};

const chartBundle: DeckBundle = {
  manifest: { version: 1, title: "Charts", slides: [chartSlide] },
  slideDocs: [{ doc: chartSlide }],
};

test("writer: charts are native chart parts with embedded workbook data", () => {
  const zip = writeDeck(chartBundle, new Map());
  const entries = unzipSync(zip);
  const text = (p: string) => strFromU8(entries[p]!);

  assert.ok(entries["ppt/charts/chart1.xml"], "chart part");
  assert.ok(entries["ppt/charts/_rels/chart1.xml.rels"], "chart rels");
  assert.ok(entries["ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx"], "embedded workbook");

  const slide = text("ppt/slides/slide1.xml");
  assert.match(slide, /<p:graphicFrame>/);
  assert.match(slide, /<c:chart [^>]*r:id="rId2"/);

  const chart = text("ppt/charts/chart1.xml");
  assert.match(chart, /<c:barChart>/);
  assert.match(chart, /<c:barDir val="col"\/>/);
  assert.match(chart, /<c:v>Revenue<\/c:v>/);
  assert.match(chart, /<c:v>7<\/c:v>/);
  assert.match(chart, /<c:externalData r:id="rId1">/);
  assert.match(chart, /<c:showVal val="1"\/>/);

  assert.match(text("ppt/charts/_rels/chart1.xml.rels"), /Microsoft_Excel_Worksheet1\.xlsx/);
  assert.match(text("[Content_Types].xml"), /drawingml\.chart\+xml/);
  assert.match(text("[Content_Types].xml"), /Extension="xlsx"/);

  const workbook = unzipSync(entries["ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx"]!);
  const sheet = strFromU8(workbook["xl/worksheets/sheet1.xml"]!);
  assert.match(sheet, /<t>Q1<\/t>/);
  assert.match(sheet, /<c r="B2"><v>3<\/v><\/c>/);
});

test("writer: dark slides get light chart text", () => {
  const dark: Slide = {
    id: "d1",
    bg: { color: "#0F172A" },
    elements: chartSlide.elements,
  };
  const parts = partsOf(
    { manifest: { version: 1, slides: [dark] }, slideDocs: [{ doc: dark }] },
    new Map(),
  );
  assert.match(parts["ppt/charts/chart1.xml"]!, /val="F8FAFC"/);
});

test("writer: absent backgrounds export white explicitly", () => {
  const plain: Slide = {
    id: "p1",
    elements: [
      {
        id: "p1.t",
        type: "text",
        box: { x: 0, y: 0, w: 200, h: 80 },
        paragraphs: [{ runs: [{ text: "hi" }] }],
      },
    ],
  };
  const parts = partsOf(
    { manifest: { version: 1, slides: [plain] }, slideDocs: [{ doc: plain }] },
    new Map(),
  );
  assert.match(
    parts["ppt/slides/slide1.xml"]!,
    /<p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"\/><\/a:solidFill><a:effectLst\/><\/p:bgPr><\/p:bg>/,
  );
  assert.match(parts["ppt/slideMasters/slideMaster1.xml"]!, /<p:bg>.*<a:schemeClr val="bg1"\/>/);
});

test("writer: manifest defaultBackground applies to slides without bg", () => {
  const plain: Slide = {
    id: "p1",
    elements: [
      {
        id: "p1.t",
        type: "text",
        box: { x: 0, y: 0, w: 200, h: 80 },
        paragraphs: [{ runs: [{ text: "hi" }] }],
      },
    ],
  };
  const parts = partsOf(
    {
      manifest: { version: 1, defaultBackground: { color: "#123456" }, slides: [plain] },
      slideDocs: [{ doc: plain }],
    },
    new Map(),
  );
  assert.match(parts["ppt/slides/slide1.xml"]!, /<a:srgbClr val="123456"\/>/);
});

test("writer: themes and layouts are emitted as real OOXML parts", () => {
  const layout = DEFAULT_LAYOUTS.find((l) => l.id === "title-body")!;
  const slide: Slide = {
    id: "s1",
    layout: layout.id,
    elements: layoutPlaceholderElements(layout, "s1"),
  };
  const parts = partsOf(
    {
      manifest: {
        version: 1,
        theme: DEFAULT_THEME,
        layouts: DEFAULT_LAYOUTS,
        slides: [slide],
      },
      slideDocs: [{ doc: slide }],
    },
    new Map(),
  );

  assert.match(parts["ppt/theme/theme1.xml"]!, /typeface="Arial"/);
  assert.match(parts["ppt/theme/theme1.xml"]!, /val="6366F1"/);

  assert.match(parts["ppt/slideMasters/_rels/slideMaster1.xml.rels"]!, /slideLayout5\.xml/);
  assert.match(parts["ppt/slideMasters/_rels/slideMaster1.xml.rels"]!, /theme\/theme1\.xml/);
  assert.match(parts["ppt/slides/_rels/slide1.xml.rels"]!, /slideLayout2\.xml/);

  const layoutXml = parts["ppt/slideLayouts/slideLayout2.xml"]!;
  assert.match(layoutXml, /<p:ph type="title"\/>/);
  assert.match(layoutXml, /<p:ph type="body" idx="1"\/>/);
  assert.match(layoutXml, /<a:off x="571500" y="457200"\/>/);

  const slideXml = parts["ppt/slides/slide1.xml"]!;
  assert.match(slideXml, /<p:ph type="title"\/>/);
  assert.match(slideXml, /<p:ph type="body" idx="1"\/>/);
  assert.match(slideXml, /<a:p\/>/);

  assert.match(parts["[Content_Types].xml"]!, /slideLayout5\.xml/);
});

test("writer: theme color refs become scheme colors", () => {
  const slide: Slide = {
    id: "s1",
    elements: [
      {
        id: "s1.t",
        type: "text",
        box: { x: 0, y: 0, w: 300, h: 80 },
        paragraphs: [{ runs: [{ text: "themed", color: "accent1", font: "major" }] }],
      },
    ],
  };
  const parts = partsOf(
    {
      manifest: { version: 1, theme: DEFAULT_THEME, slides: [slide] },
      slideDocs: [{ doc: slide }],
    },
    new Map(),
  );
  assert.match(parts["ppt/slides/slide1.xml"]!, /<a:schemeClr val="accent1"\/>/);
  assert.match(parts["ppt/slides/slide1.xml"]!, /typeface="\+mj-lt"/);
});

test("writer: shapes, connectors, freeforms and transitions are native OOXML", () => {
  const slide: Slide = {
    id: "s1",
    transition: { type: "push", duration: 700, direction: "right" },
    elements: [
      {
        id: "s1.box",
        type: "shape",
        shape: "roundRect",
        box: { x: 80, y: 120, w: 320, h: 200 },
        fill: "accent1",
        stroke: { color: "dk1", width: 2 },
      },
      {
        id: "s1.arrow",
        type: "shape",
        shape: "arrow",
        box: { x: 440, y: 200, w: 360, h: 160 },
        flipH: true,
        stroke: { color: "accent2", width: 4, dash: "dash" },
        arrow: "both",
      },
      {
        id: "s1.line",
        type: "shape",
        shape: "polyline",
        box: { x: 200, y: 400, w: 500, h: 180 },
        points: [{ x: 0, y: 0.8 }, { x: 0.4, y: 0.1 }, { x: 1, y: 0.5 }],
      },
      {
        id: "s1.elbow",
        type: "shape",
        shape: "elbow",
        box: { x: 300, y: 500, w: 240, h: 100 },
        stroke: { color: "accent3", width: 3 },
        arrow: "end",
      },
      {
        id: "s1.curve",
        type: "shape",
        shape: "curve",
        box: { x: 600, y: 500, w: 240, h: 100 },
        stroke: { color: "accent4", width: 3, dash: "dot" },
      },
    ],
  };
  const parts = partsOf(
    {
      manifest: { version: 1, theme: DEFAULT_THEME, slides: [slide] },
      slideDocs: [{ doc: slide }],
    },
    new Map(),
  );
  const xml = parts["ppt/slides/slide1.xml"]!;
  assert.match(xml, /<a:prstGeom prst="roundRect">/);
  assert.match(xml, /<p:cxnSp>/);
  assert.match(xml, /<a:prstGeom prst="line">/);
  assert.match(xml, /<a:prstGeom prst="bentConnector3">/);
  assert.match(xml, /<a:prstGeom prst="curvedConnector3">/);
  assert.match(xml, /<a:xfrm flipH="1">/);
  assert.match(xml, /<a:headEnd type="triangle"/);
  assert.match(xml, /<a:tailEnd type="triangle"/);
  assert.match(xml, /<a:custGeom>/);
  assert.match(xml, /<a:path w="4762500" h="1714500">/);
  assert.match(xml, /<p:transition spd="med" advClick="1"><p:push dir="r"\/><\/p:transition>/);
  assert.match(xml, /<a:schemeClr val="accent1"\/>/);
  assert.match(xml, /<a:schemeClr val="accent2"\/>/);
});

test("writer: custom run font families become latin typefaces", () => {
  const slide: Slide = {
    id: "s1",
    elements: [
      {
        id: "s1.title",
        type: "text",
        box: { x: 60, y: 60, w: 800, h: 100 },
        paragraphs: [{ runs: [{ text: "Inter title", font: "Inter" }] }],
      },
    ],
  };
  const parts = partsOf(
    { manifest: { version: 1, slides: [slide] }, slideDocs: [{ doc: slide }] },
    new Map(),
  );
  assert.match(parts["ppt/slides/slide1.xml"]!, /<a:latin typeface="Inter"\/>/);
});

test("writer: header, footer, date and slide numbers export as slide text boxes", () => {
  const first: Slide = { id: "s1", elements: [] };
  const second: Slide = { id: "s2", elements: [] };
  const parts = partsOf(
    {
      manifest: {
        version: 1,
        furniture: {
          header: { text: "Q3 review" },
          footer: { text: "Confidential" },
          date: { text: "Nov 2026" },
          slideNumber: { format: "number-total" },
          hideOnTitle: true,
        },
        slides: [first, second],
      },
      slideDocs: [{ doc: first }, { doc: second }],
    },
    new Map(),
  );

  assert.doesNotMatch(parts["ppt/slides/slide1.xml"]!, /Q3 review/);
  const xml = parts["ppt/slides/slide2.xml"]!;
  assert.match(xml, /Q3 review/);
  assert.match(xml, /Confidential/);
  assert.match(xml, /Nov 2026/);
  assert.match(xml, /2 \/ 2/);
});

test("writer: tables export as native DrawingML tables", () => {
  const slide: Slide = {
    id: "s1",
    elements: [
      {
        id: "s1.table",
        type: "table",
        box: { x: 80, y: 160, w: 800, h: 240 },
        columns: [2, 1, 1],
        rowHeights: [1, 1, 1],
        header: true,
        rows: [
          [{ text: "Model" }, { text: "nDCG" }, { text: "Memory" }],
          [{ text: "Sparse" }, { text: "42.1" }, { text: "38%" }],
          [{ text: "Dense" }, { text: "37.4" }, { text: "61%" }],
        ],
      },
    ],
  };
  const parts = partsOf(
    { manifest: { version: 1, slides: [slide] }, slideDocs: [{ doc: slide }] },
    new Map(),
  );
  const xml = parts["ppt/slides/slide1.xml"]!;
  assert.match(xml, /<a:graphicData uri="http:\/\/schemas\.openxmlformats\.org\/drawingml\/2006\/table">/);
  assert.match(xml, /<a:tbl>/);
  assert.match(xml, /<a:gridCol w="/);
  assert.match(xml, /<a:t>Model<\/a:t>/);
  assert.match(xml, /<a:t>42\.1<\/a:t>/);
  assert.match(xml, /firstRow="1"/);
});

test("writer: SVG assets are written as native media with the SVG content type", () => {
  const svg = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#2563eb"/></svg>',
  );
  const slide: Slide = {
    id: "s1",
    elements: [
      {
        id: "diagram",
        type: "image",
        box: { x: 100, y: 100, w: 400, h: 200 },
        src: "assets/diagram.svg",
        fit: "contain",
      },
    ],
  };
  const parts = partsOf(
    { manifest: { version: 1, slides: [slide] }, slideDocs: [{ doc: slide }] },
    new Map([["assets/diagram.svg", { bytes: svg, mime: "image/svg+xml", w: 240, h: 120 }]]),
  );
  assert.ok(parts["ppt/media/image1.svg"]);
  assert.match(parts["ppt/slides/slide1.xml"]!, /r:embed="rId2"/);
  assert.match(parts["[Content_Types].xml"]!, /Extension="svg" ContentType="image\/svg\+xml"/);
});
