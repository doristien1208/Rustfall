// Shapes of the grey-box map and the segment tests used for sight lines.
// Metres; x east, z south (north is -z), y up, ground at y = 0. Boxes are axis-aligned.

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface ShapeBase {
  id: string;
  kind: Kind;
  /** Bottom of the shape (default 0). */
  y?: number;
  /** Height above `y`. */
  h: number;
  /** Stops sight lines (bullets too unless `soft`). */
  opaque: boolean;
  /** Blocks sight but not bullets (foliage). */
  soft?: boolean;
  /** Surface material (client/public/res manifest name); the client picks one by kind when absent. */
  mat?: string;
  /** Colour the material is tinted with (with `mat`; white when absent). */
  tint?: string;
  /** Collision only: something else draws it (a prop model). */
  hidden?: boolean;
}

export interface Box extends ShapeBase {
  shape: 'box';
  /** Centre. */
  x: number;
  z: number;
  /** Size along x and z. */
  w: number;
  d: number;
}

export interface Cyl extends ShapeBase {
  shape: 'cyl';
  x: number;
  z: number;
  r: number;
}

export type Shape = Box | Cyl;

export type Kind =
  | 'building' // ordinary building, no roof access
  | 'room' // wall, floor or roof of a building players can go into
  | 'lookout' // tall landmark players can climb
  | 'parapet' // low wall round a flat roof, with openings
  | 'access' // stair tower or ladder shaft leading to a lookout
  | 'hall' // factory hall (interior comes in M1/M2)
  | 'wall' // perimeter and sea wall
  | 'wagon' // rail wagon, high cover
  | 'container' // shipping container, high cover
  | 'car' // abandoned car, low cover
  | 'barrier' // jersey barrier, low cover
  | 'rubble' // rubble pile, low cover
  | 'tank' // chemical tank
  | 'trunk' // tree trunk
  | 'canopy' // tree canopy (soft)
  | 'slab' // floor, roof or ceiling slab
  | 'stair' // a step or a landing
  | 'column' // pillar inside a hall
  | 'prop'; // collision box of a placed model

const EPS = 1e-6;

export function bottom(s: Shape): number {
  return s.y ?? 0;
}

/** Parameter interval [t0, t1] of segment a→b inside the slab lo..hi along one axis, or null. */
function slab(a: number, b: number, lo: number, hi: number, t: [number, number]): boolean {
  const d = b - a;
  if (Math.abs(d) < EPS) return a >= lo && a <= hi;
  let t0 = (lo - a) / d;
  let t1 = (hi - a) / d;
  if (t0 > t1) [t0, t1] = [t1, t0];
  t[0] = Math.max(t[0], t0);
  t[1] = Math.min(t[1], t1);
  return t[0] <= t[1];
}

/** Does the open segment a→b pass through the shape? Touching the end points does not count. */
export function segmentHits(a: Vec3, b: Vec3, s: Shape): boolean {
  const t: [number, number] = [EPS, 1 - EPS];
  const y0 = bottom(s);
  if (!slab(a.y, b.y, y0, y0 + s.h, t)) return false;
  if (s.shape === 'box') {
    return slab(a.x, b.x, s.x - s.w / 2, s.x + s.w / 2, t) && slab(a.z, b.z, s.z - s.d / 2, s.z + s.d / 2, t);
  }
  // Vertical cylinder: solve |p(t) - c|² = r² in the xz plane.
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const fx = a.x - s.x;
  const fz = a.z - s.z;
  const qa = dx * dx + dz * dz;
  const qc = fx * fx + fz * fz - s.r * s.r;
  if (qa < EPS) return qc <= 0;
  const qb = 2 * (fx * dx + fz * dz);
  const disc = qb * qb - 4 * qa * qc;
  if (disc < 0) return false;
  const root = Math.sqrt(disc);
  const c0 = (-qb - root) / (2 * qa);
  const c1 = (-qb + root) / (2 * qa);
  return Math.max(t[0], c0) <= Math.min(t[1], c1);
}

/**
 * Where the segment a→b first enters the shape, as a fraction 0..1 of the way, or null if it misses.
 * A segment that starts inside the shape hits at 0.
 */
export function segmentEnter(a: Vec3, b: Vec3, s: Shape): number | null {
  const t: [number, number] = [0, 1];
  const y0 = bottom(s);
  if (!slab(a.y, b.y, y0, y0 + s.h, t)) return null;
  if (s.shape === 'box') {
    return slab(a.x, b.x, s.x - s.w / 2, s.x + s.w / 2, t) && slab(a.z, b.z, s.z - s.d / 2, s.z + s.d / 2, t) ? t[0] : null;
  }
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const fx = a.x - s.x;
  const fz = a.z - s.z;
  const qa = dx * dx + dz * dz;
  const qc = fx * fx + fz * fz - s.r * s.r;
  if (qa < EPS) return qc <= 0 ? t[0] : null;
  const qb = 2 * (fx * dx + fz * dz);
  const disc = qb * qb - 4 * qa * qc;
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const lo = Math.max(t[0], (-qb - root) / (2 * qa));
  const hi = Math.min(t[1], (-qb + root) / (2 * qa));
  return lo <= hi ? lo : null;
}

/** Is the point inside the shape's footprint (ignoring height)? */
export function footprintContains(s: Shape, x: number, z: number, margin = 0): boolean {
  if (s.shape === 'box') {
    return Math.abs(x - s.x) <= s.w / 2 + margin && Math.abs(z - s.z) <= s.d / 2 + margin;
  }
  const dx = x - s.x;
  const dz = z - s.z;
  return dx * dx + dz * dz <= (s.r + margin) * (s.r + margin);
}

/** An axis-aligned rectangle [minX, minZ, maxX, maxZ]. */
export type Rect = [number, number, number, number];

/** Pieces of `a` outside `cut`. */
export function subtract(a: Rect, cut: Rect): Rect[] {
  const [x0, z0, x1, z1] = a;
  const [cx0, cz0, cx1, cz1] = cut;
  if (cx0 >= x1 || cx1 <= x0 || cz0 >= z1 || cz1 <= z0) return [a];
  const out: Rect[] = [];
  if (cz0 > z0) out.push([x0, z0, x1, cz0]);
  if (cz1 < z1) out.push([x0, cz1, x1, z1]);
  const mz0 = Math.max(z0, cz0);
  const mz1 = Math.min(z1, cz1);
  if (cx0 > x0) out.push([x0, mz0, cx0, mz1]);
  if (cx1 < x1) out.push([cx1, mz0, x1, mz1]);
  return out;
}

/** Axis-aligned footprint rectangle [minX, minZ, maxX, maxZ]. */
export function footprint(s: Shape): Rect {
  if (s.shape === 'box') return [s.x - s.w / 2, s.z - s.d / 2, s.x + s.w / 2, s.z + s.d / 2];
  return [s.x - s.r, s.z - s.r, s.x + s.r, s.z + s.r];
}
