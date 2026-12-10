export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  size?: number;
  color?: ColorRef;
  /** "major"/"minor" resolve through the theme; any other value is a family name. */
  font?: string;
}

export type ThemeColorKey =
  | "dk1"
  | "lt1"
  | "dk2"
  | "lt2"
  | "accent1"
  | "accent2"
  | "accent3"
  | "accent4"
  | "accent5"
  | "accent6"
  | "hlink"
  | "folHlink";

/** A hex color (`#RRGGBB`) or a theme slot such as `accent1` / `dk1`. */
export type ColorRef = string;

export interface ThemeColors {
  dk1: string;
  lt1: string;
  dk2: string;
  lt2: string;
  accent1: string;
  accent2: string;
  accent3: string;
  accent4: string;
  accent5: string;
  accent6: string;
  hlink: string;
  folHlink: string;
}

export interface Theme {
  name?: string;
  description?: string;
  colors: ThemeColors;
  fonts: { major: string; minor: string };
}

export type PlaceholderType =
  | "title"
  | "body"
  | "ctrTitle"
  | "subTitle"
  | "pic"
  | "chart";

export interface SlotStyle {
  /** "major"/"minor" resolve through the theme; any other value is a family name. */
  font?: string;
  size?: number;
  color?: ColorRef;
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right" | "justify";
  vAlign?: "top" | "middle" | "bottom";
}

export interface LayoutSlot {
  id: string;
  placeholder: PlaceholderType;
  idx?: number;
  box: Box;
  style?: SlotStyle;
}

export interface Layout {
  id: string;
  name?: string;
  /** Layout backgrounds are solid colors for now (theme ref or hex). */
  background?: { color: ColorRef };
  slots: LayoutSlot[];
}

export interface Paragraph {
  runs: Run[];
  align?: "left" | "center" | "right" | "justify";
  level?: number;
  bullet?: "none" | "dot" | "dash" | "number";
  spaceBefore?: number;
  spaceAfter?: number;
}

export interface TextElement {
  id: string;
  type: "text";
  role?: string;
  slot?: string;
  box: Box;
  vAlign?: "top" | "middle" | "bottom";
  paragraphs: Paragraph[];
  ext?: Record<string, unknown>;
}

export interface ImageElement {
  id: string;
  type: "image";
  role?: string;
  slot?: string;
  box: Box;
  src: string;
  fit?: "fill" | "contain" | "cover";
  mask?: GeometryMask;
  alt?: string;
  ext?: Record<string, unknown>;
}

export type ChartKind = "column" | "bar" | "line" | "area" | "pie" | "doughnut";

export type ShapeKind =
  | "rect"
  | "roundRect"
  | "ellipse"
  | "triangle"
  | "diamond"
  | "hexagon"
  | "star5"
  | "line"
  | "arrow"
  | "elbow"
  | "curve"
  | "polyline"
  | "scribble"
  | "path";

export interface Point {
  /** Normalised to the shape box: 0..1. */
  x: number;
  y: number;
}

export type GeometryMask = { kind: "ellipse" | "diamond" } | { kind: "polygon"; points: Point[] };

export interface VectorPath {
  points: Point[];
  closed?: boolean;
}

export interface ShapeStroke {
  color?: ColorRef;
  width?: number;
  dash?: "solid" | "dash" | "dot";
}

export interface ShapeElement {
  id: string;
  type: "shape";
  role?: string;
  /** Line, arrow, elbow, and curve boxes may have one zero span. */
  box: Box;
  shape: ShapeKind;
  fill?: ColorRef | "none";
  stroke?: ShapeStroke;
  arrow?: "end" | "start" | "both";
  /** Polyline/scribble points, normalised to the box. */
  points?: Point[];
  paths?: VectorPath[];
  /** Apply an opaque silhouette to a filled preset. */
  mask?: GeometryMask;
  flipH?: boolean;
  flipV?: boolean;
  alt?: string;
  ext?: Record<string, unknown>;
}

export interface ChartSeries {
  name: string;
  values: number[];
}

export interface ChartSpec {
  kind: ChartKind;
  title?: string;
  categories: string[];
  series: ChartSeries[];
  /** Bar/column/area only: stack series instead of clustering them. */
  stacked?: boolean;
  legend?: boolean;
  dataLabels?: boolean;
  /** Series palette (pie/doughnut use it per slice). Hex or theme slot. */
  colors?: ColorRef[];
}

export interface ChartElement {
  id: string;
  type: "chart";
  role?: string;
  slot?: string;
  box: Box;
  chart: ChartSpec;
  alt?: string;
  ext?: Record<string, unknown>;
}

export interface TableCell {
  text: string;
  bold?: boolean;
  italic?: boolean;
  color?: ColorRef;
  fill?: ColorRef;
  size?: number;
  /** "major"/"minor" resolve through the theme; any other value is a family name. */
  font?: string;
  align?: "left" | "center" | "right";
  vAlign?: "top" | "middle" | "bottom";
}

export interface TableStyle {
  font?: string;
  size?: number;
  color?: ColorRef;
  borderColor?: ColorRef;
  borderWidth?: number;
  headerFill?: ColorRef;
  headerColor?: ColorRef;
  bandFill?: ColorRef;
}

export interface TableElement {
  id: string;
  type: "table";
  role?: string;
  slot?: string;
  box: Box;
  /** Relative column weights; equal widths when omitted. */
  columns?: number[];
  /** Relative row weights; equal heights when omitted. */
  rowHeights?: number[];
  rows: TableCell[][];
  /** Style the first row as a header. Defaults to true. */
  header?: boolean;
  style?: TableStyle;
  alt?: string;
  ext?: Record<string, unknown>;
}

export interface SequenceParticipant {
  id: string;
  label: string;
}

export interface SequenceMessage {
  from: string;
  to: string;
  label: string;
  /** Return messages use dashed connectors. */
  kind?: "call" | "return";
}

export interface SequenceDiagramSpec {
  /** The array order determines left-to-right placement. */
  participants: SequenceParticipant[];
  /** The array order determines top-to-bottom placement. */
  messages: SequenceMessage[];
}

export interface SequenceDiagramElement {
  id: string;
  type: "sequenceDiagram";
  role?: string;
  box: Box;
  sequence: SequenceDiagramSpec;
  alt?: string;
  ext?: Record<string, unknown>;
}

export type FlowchartSide = "top" | "right" | "bottom" | "left";

export interface FlowchartNode {
  id: string;
  label: string;
  kind?: "process" | "decision" | "terminator";
  /** Box coordinates and dimensions relative to the diagram, in 0..1. */
  box: Box;
}

export interface FlowchartEdge {
  from: string;
  to: string;
  fromSide?: FlowchartSide;
  toSide?: FlowchartSide;
  label?: string;
}

export interface FlowchartSpec {
  nodes: FlowchartNode[];
  edges: FlowchartEdge[];
}

export interface FlowchartElement {
  id: string;
  type: "flowchart";
  role?: string;
  box: Box;
  flowchart: FlowchartSpec;
  alt?: string;
  ext?: Record<string, unknown>;
}

export interface TimelineMilestone {
  /** Calendar date in YYYY-MM-DD format. */
  date: string;
  label: string;
}

export interface TimelineElement {
  id: string;
  type: "timeline";
  role?: string;
  box: Box;
  milestones: TimelineMilestone[];
  alt?: string;
  ext?: Record<string, unknown>;
}

export interface GeoCoordinate {
  longitude: number;
  latitude: number;
}

export interface MapBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

export type MapRegion = "world" | "us" | "northAmerica" | "japac" | "pins" | { bounds: MapBounds } | { country: string };
export type MapProjection = "equalEarth" | "mercator" | "equirectangular" | "orthographic";

export interface MapSpec {
  region?: MapRegion;
  projection?: MapProjection;
  /** Optional center for a world view. Latitude affects the globe projection. */
  center?: GeoCoordinate;
  style?: "political" | "land" | "elevation" | "heat";
  borders?: boolean;
  landColor?: ColorRef;
  waterColor?: ColorRef | "none";
  borderColor?: ColorRef;
  pinColor?: ColorRef;
  pins?: (GeoCoordinate & { label?: string })[];
  heat?: { points: (GeoCoordinate & { weight?: number })[]; radius?: number; landOnly?: boolean };
}

export interface MapElement {
  id: string;
  type: "map";
  role?: string;
  box: Box;
  map: MapSpec;
  mask?: GeometryMask;
  alt?: string;
  ext?: Record<string, unknown>;
}

export type DiagramElement = SequenceDiagramElement | FlowchartElement | TimelineElement | MapElement;

export type LayoutAlignment = "start" | "center" | "end" | "stretch";

export type CompositionLayout =
  | { kind: "row" | "column"; gap?: number; wrap?: boolean; align?: LayoutAlignment; justify?: "start" | "center" | "end" | "space-between" }
  | { kind: "grid"; columns: number; gap?: number; align?: LayoutAlignment }
  | { kind: "group" }
  | { kind: "container"; align?: LayoutAlignment };

export interface CompositionElement {
  id: string;
  type: "composition";
  role?: string;
  box: Box;
  layout: CompositionLayout;
  /** Uniform inset in slide pixels. */
  padding?: number;
  fill?: ColorRef | "none";
  stroke?: ShapeStroke;
  children: Element[];
  alt?: string;
  ext?: Record<string, unknown>;
}

export type Element = TextElement | ImageElement | ChartElement | ShapeElement | TableElement | DiagramElement | CompositionElement;

export type TransitionType = "none" | "fade" | "push" | "wipe" | "zoom";

export interface Transition {
  type: TransitionType;
  /** Milliseconds; OOXML speed is quantised to fast/med/slow. */
  duration?: number;
  direction?: "left" | "right" | "up" | "down";
}

export interface Background {
  color?: ColorRef;
  image?: string;
  fit?: "fill" | "cover";
}

export type FurniturePart = "header" | "footer" | "date" | "slideNumber";

export interface FurnitureText {
  /** Empty/omitted text disables the item. */
  text?: string;
  box?: Box;
  size?: number;
  color?: ColorRef;
  /** "major"/"minor" resolve through the theme; any other value is a family name. */
  font?: string;
  align?: "left" | "center" | "right";
  bold?: boolean;
}

export interface SlideNumberFurniture {
  /** `number` → 1, `number-total` → 1 / 12, `page-number` → Page 1. */
  format?: "number" | "number-total" | "page-number";
  start?: number;
  box?: Box;
  size?: number;
  color?: ColorRef;
  /** "major"/"minor" resolve through the theme; any other value is a family name. */
  font?: string;
  align?: "left" | "center" | "right";
  bold?: boolean;
}

/**
 * Deck-wide furniture (PowerPoint's Insert → Header & Footer). These are
 * rendered/exported as overlays, not stored as slide elements.
 */
export interface DeckFurniture {
  header?: FurnitureText;
  footer?: FurnitureText;
  date?: FurnitureText;
  slideNumber?: SlideNumberFurniture;
  /** Omit all furniture on the first/title slide. */
  hideOnTitle?: boolean;
}

export interface SlideFurniture {
  /** Hide individual deck furniture items on this slide. */
  hide?: FurniturePart[];
}

export interface Slide {
  id: string;
  name?: string;
  layout?: string;
  bg?: Background;
  transition?: Transition;
  notes?: string;
  furniture?: SlideFurniture;
  elements: Element[];
  ext?: Record<string, unknown>;
}

export interface Deck {
  version: 1;
  title?: string;
  author?: string;
  size?: { w: 1280; h: 720 };
  theme?: Theme;
  layouts?: Layout[];
  defaultBackground?: Background;
  furniture?: DeckFurniture;
  slides: (string | Slide)[];
  ext?: Record<string, unknown>;
}

export const CANVAS = { w: 1280, h: 720 } as const;

export type ElementDoc = { slideIndex: number; doc: Slide; pointerPrefix: string };
