import {
  geoBounds, geoCircle, geoContains, geoEqualEarth, geoEquirectangular, geoMercator, geoOrthographic, geoPath, geoStream,
  type GeoPermissibleObjects, type GeoProjection, type GeoStream,
} from "d3-geo";
import { feature, mesh } from "topojson-client";
import world from "world-atlas/countries-50m.json";
import type { Feature, MultiPolygon as GeoMultiPolygon, Polygon as GeoPolygon } from "geojson";
import type { GeometryCollection, Topology } from "topojson-specification";
import type { MultiPolygon, Pair, Ring } from "polygon-clipping";
import { ringContains, signedArea } from "./mask.js";
import type { Box, GeoCoordinate, MapBounds, MapSpec } from "./types.js";

type Country = Feature<GeoPolygon | GeoMultiPolygon, { name: string }>;
const topology = world as unknown as Topology<{ countries: GeometryCollection<{ name: string }>; land: GeometryCollection }>;
const countries = feature(topology, topology.objects.countries).features as Country[];
const land = feature(topology, topology.objects.land);
const borders = mesh(topology, topology.objects.countries, (a, b) => a !== b);
const sphere = { type: "Sphere" } as const;
const presets: Record<"us" | "northAmerica" | "japac", MapBounds> = {
  us: { west: -125, south: 24, east: -66, north: 50 },
  northAmerica: { west: 168, south: 5, east: -49, north: 84 },
  japac: { west: 65, south: -50, east: -150, north: 58 },
};

const wrap = (longitude: number) => ((longitude + 180) % 360 + 360) % 360 - 180;
const span = (bounds: MapBounds) => bounds.east >= bounds.west ? bounds.east - bounds.west : bounds.east + 360 - bounds.west;
const mercatorLimit = 85.05112878;

export function boundsContain(bounds: MapBounds, [longitude, latitude]: Pair): boolean {
  const offset = ((longitude - bounds.west) % 360 + 360) % 360;
  return offset <= span(bounds) + 1e-8 && latitude >= bounds.south && latitude <= bounds.north;
}

function lookupCountry(query: string): Country | undefined {
  const key = query.trim().toLowerCase();
  const name = ({ us: "united states of america", usa: "united states of america", "united states": "united states of america",
    uk: "united kingdom" } as Record<string, string>)[key] ?? key;
  return countries.find((entry) => entry.properties.name.toLowerCase() === name || String(entry.id) === key);
}

function countryContains(country: Country, coordinate: Pair): boolean {
  if (geoContains(country, coordinate)) return true;
  // Generalized coasts omit some harbors and small islands. Keep the input coordinate
  // if it is near the published land outline, without moving the pin to that outline.
  const coastlineTolerance = geoCircle().center(coordinate).radius(0.17).precision(20)();
  return coastlineTolerance.coordinates[0]!.some(([lon, lat]) => geoContains(country, [lon!, lat!]));
}

function sampleBounds(bounds: MapBounds): { type: "MultiPoint"; coordinates: Pair[] } {
  const coordinates: Pair[] = [];
  const width = span(bounds);
  const height = bounds.north - bounds.south;
  for (let i = 0; i <= 24; i++) {
    const longitude = bounds.west + width * i / 24 - (width === 360 && i === 24 ? 1e-8 : 0);
    for (let j = 0; j <= 24; j++) {
      const latitude = bounds.south + height * j / 24;
      coordinates.push([wrap(longitude), latitude]);
    }
  }
  return { type: "MultiPoint", coordinates };
}

function fitPins(points: GeoCoordinate[]): MapBounds | undefined {
  if (!points.length) return undefined;
  const longitudes = points.map(({ longitude }) => wrap(longitude)).sort((a, b) => a - b);
  let gap = -1;
  let start = 0;
  for (const [i, longitude] of longitudes.entries()) {
    const next = longitudes[i + 1] ?? longitudes[0]! + 360;
    if (next - longitude > gap) {
      gap = next - longitude;
      start = next;
    }
  }
  const width = 360 - gap;
  const padding = Math.max(2, width * 0.1);
  const latitudes = points.map(({ latitude }) => latitude);
  const south = Math.min(...latitudes);
  const north = Math.max(...latitudes);
  const heightPadding = Math.max(2, (north - south) * 0.1);
  return {
    west: width + padding * 2 >= 360 ? -180 : wrap(start - padding),
    east: width + padding * 2 >= 360 ? 180 : wrap(start + width + padding),
    south: Math.max(-90, south - heightPadding), north: Math.min(90, north + heightPadding),
  };
}

export interface MapView {
  projection: GeoProjection;
  frame: Box;
  land: GeoPermissibleObjects;
  borders?: GeoPermissibleObjects;
  project(point: GeoCoordinate, filter?: boolean): Pair | undefined;
  surface: GeoPermissibleObjects;
  curvedRegion: boolean;
}

function regionSurface(bounds: MapBounds): GeoPolygon {
  const { west, south, north } = bounds;
  const east = west + span(bounds);
  const ring: Pair[] = [];
  const append = (from: Pair, to: Pair) => {
    const steps = Math.ceil(Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1])) / 2);
    for (let i = 0; i < steps; i++) ring.push([wrap(from[0] + i * (to[0] - from[0]) / steps), from[1] + i * (to[1] - from[1]) / steps]);
  };
  append([west, south], [west, north]);
  append([west, north], [east, north]);
  append([east, north], [east, south]);
  append([east, south], [west, south]);
  ring.push(ring[0]!);
  return { type: "Polygon", coordinates: [ring] };
}

export function createMapView(spec: MapSpec, box: Box): MapView | { error: string } {
  const region = spec.region ?? "world";
  const countryName = typeof region !== "object" ? region === "us" ? "USA" : undefined
    : "country" in region ? region.country : undefined;
  const country = countryName ? lookupCountry(countryName) : undefined;
  if (countryName && !country) return { error: `Unknown country '${countryName}'. Use the Natural Earth name or numeric ISO code.` };

  let bounds: MapBounds | undefined;
  if (region === "us" || region === "northAmerica" || region === "japac") bounds = presets[region];
  else if (region === "pins") {
    bounds = fitPins([...(spec.pins ?? []), ...(spec.heat?.points ?? [])]);
    if (!bounds) return { error: "Fitting a map to its pins needs at least one pin or heat point" };
  }
  else if (typeof region === "object" && "bounds" in region) bounds = region.bounds;
  else if (country) {
    const [[west, south], [east, north]] = geoBounds(country);
    bounds = { west, south, east, north };
  }
  if (bounds && (span(bounds) <= 0 || bounds.north <= bounds.south)) return { error: "Map bounds need a positive longitude span and south < north" };
  if (spec.center && bounds) return { error: "Map center applies to the world view. Regional views center on their bounds." };
  if (box.w < 24 || box.h < 24) return { error: "Map needs a box at least 24 × 24 pixels" };

  const kind = spec.projection ?? (bounds ? "equirectangular" : "equalEarth");
  const projection = ({
    equalEarth: geoEqualEarth, mercator: geoMercator, equirectangular: geoEquirectangular, orthographic: geoOrthographic,
  })[kind]();
  const longitude = bounds ? wrap(bounds.west + span(bounds) / 2) : spec.center?.longitude ?? 0;
  const latitude = bounds ? (bounds.south + bounds.north) / 2 : spec.center?.latitude ?? 0;
  projection.rotate([-longitude, kind === "orthographic" ? -latitude : 0]).precision(0.35);
  if (kind === "mercator" && bounds) {
    bounds = { ...bounds, south: Math.max(bounds.south, -mercatorLimit), north: Math.min(bounds.north, mercatorLimit) };
    if (bounds.north <= bounds.south) return { error: "Mercator excludes latitudes above 85.05° in either hemisphere" };
  }

  const extent: [Pair, Pair] = [[box.x + 5, box.y + 5], [box.x + box.w - 5, box.y + box.h - 5]];
  // The spherical world extent supplied by Mercator is capped at ±85.05° by D3.
  const frameShape = bounds ? sampleBounds(bounds) : sphere;
  projection.fitExtent(extent, frameShape);
  const [[left, top], [right, bottom]] = geoPath(projection).bounds(frameShape);
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) {
    return { error: "Map bounds do not produce a visible area in this projection" };
  }
  projection.clipExtent([[left, top], [right, bottom]]);
  const frame = { x: left, y: top, w: right - left, h: bottom - top };
  const curvedRegion = !!bounds && span(bounds) < 359.99 && (kind === "orthographic" || kind === "equalEarth");

  return {
    projection, frame, curvedRegion, surface: curvedRegion ? regionSurface(bounds!) : sphere, land: country ?? land,
    ...(country ? {} : { borders }),
    project({ longitude: lon, latitude: lat }, filter = true) {
      const coordinate: Pair = [lon, lat];
      if (kind === "mercator" && Math.abs(lat) > mercatorLimit) return undefined;
      if (filter && ((bounds && !boundsContain(bounds, coordinate)) || (country && !countryContains(country, coordinate)))) return undefined;
      let point: Pair | undefined;
      projection.stream({
        point(x, y) { point = [x, y]; },
        lineStart() {}, lineEnd() {}, polygonStart() {}, polygonEnd() {},
      }).point(lon, lat);
      return point;
    },
  };
}

export function projectPaths(projection: GeoProjection, geometry: GeoPermissibleObjects): { polygons: MultiPolygon; lines: Ring[] } {
  const polygons: MultiPolygon = [];
  const lines: Ring[] = [];
  let rings: Ring[] | undefined;
  let line: Ring;
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const sink: GeoStream = {
    point(x, y) {
      const next: Pair = [round(x), round(y)];
      const prev = line.at(-1);
      if (!prev || prev[0] !== next[0] || prev[1] !== next[1]) line.push(next);
    },
    lineStart() { line = []; },
    lineEnd() {
      if (rings && line.length >= 3 && Math.abs(signedArea(line)) > 0.000001) rings.push(line);
      else if (!rings && line.length >= 2) lines.push(line);
    },
    polygonStart() { rings = []; },
    polygonEnd() {
      const sorted = rings!.map((ring) => ({ ring, area: signedArea(ring) })).sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
      const sameFeature: MultiPolygon = [];
      const outerSign = Math.sign(sorted[0]?.area ?? 1);
      for (const { ring, area } of sorted) {
        const outer = Math.sign(area) !== outerSign ? sameFeature.slice().reverse().find(([edge]) => ringContains(edge!, ring[0]!)) : undefined;
        if (outer) outer.push(ring);
        else sameFeature.push([Math.sign(area) === outerSign ? ring : [...ring].reverse()]);
      }
      polygons.push(...sameFeature);
      rings = undefined;
    },
  };
  geoStream(geometry, projection.stream(sink));
  return { polygons, lines };
}
