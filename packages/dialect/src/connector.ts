import type { ShapeElement, ShapeKind } from "./types.js";

export function isConnectorShape(kind: ShapeKind): boolean {
  return kind === "line" || kind === "arrow" || kind === "elbow" || kind === "curve";
}

/** A connector with a zero span follows a straight path on the remaining axis. */
export function shapeGeometryKind(el: ShapeElement): ShapeKind {
  return isConnectorShape(el.shape) && (el.box.w === 0 || el.box.h === 0) ? "line" : el.shape;
}

/** Convert directed slide coordinates to the native connector transform. */
export function connectorGeometry(
  from: { x: number; y: number },
  to: { x: number; y: number },
): Pick<ShapeElement, "box" | "flipH" | "flipV"> {
  return {
    box: {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      w: Math.abs(to.x - from.x),
      h: Math.abs(to.y - from.y),
    },
    ...(from.x > to.x ? { flipH: true } : {}),
    ...(from.y > to.y ? { flipV: true } : {}),
  };
}
