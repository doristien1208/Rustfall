// Character collision against the grey-box map: a player is a vertical cylinder (radius RULES.move.radius)
// standing on the highest surface under it. Shared by the server and the client's prediction, so both
// must give the same answer for the same input.

import { RULES } from '../constants';
import { bottom, footprint, segmentEnter, type Shape, type Vec3 } from '../map/geom';
import { MAP_HALF, SHAPES, inHole } from '../map/layout';

const M = RULES.move;

interface Solid {
  s: Shape;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  y0: number;
  y1: number;
}

/** Everything a body bumps into: all shapes except foliage. */
export const SOLIDS: readonly Solid[] = SHAPES.filter((s) => !s.soft).map((s) => {
  const [minX, minZ, maxX, maxZ] = footprint(s);
  const y0 = bottom(s);
  return { s, minX, minZ, maxX, maxZ, y0, y1: y0 + s.h };
});

/** Bullets stop at everything but foliage too (企劃 七: 草叢擋視線不擋子彈). */
export const BULLET_BLOCKERS = SOLIDS;

/** Does a circle at (x, z) with radius r overlap the shape's footprint? */
function circleOverlaps(sol: Solid, x: number, z: number, r: number): boolean {
  if (x + r < sol.minX || x - r > sol.maxX || z + r < sol.minZ || z - r > sol.maxZ) return false;
  const s = sol.s;
  if (s.shape === 'cyl') return Math.hypot(x - s.x, z - s.z) < s.r + r;
  const cx = Math.max(sol.minX, Math.min(x, sol.maxX));
  const cz = Math.max(sol.minZ, Math.min(z, sol.maxZ));
  return (x - cx) ** 2 + (z - cz) ** 2 < r * r;
}

/**
 * Height of the floor under a body standing at (x, z) with its feet at `feet`: the highest top it may
 * stand on (at most a step above the feet). The ground (y = 0) counts unless the spot is over a
 * stairwell or the body is below it (in the tunnel).
 */
export function floorAt(x: number, z: number, feet: number, r = M.radius * 0.6): number {
  let floor = inHole(x, z) || feet + M.step < 0 ? -50 : 0;
  for (const sol of SOLIDS) {
    if (sol.y1 > feet + M.step + 1e-6 || sol.y1 <= floor) continue;
    if (circleOverlaps(sol, x, z, r)) floor = sol.y1;
  }
  return floor;
}

/** Is a body of the given height at this spot free of solids (used to stand up and to check landing spots)? */
export function fits(x: number, z: number, feet: number, height: number, r = M.radius): boolean {
  if (Math.abs(x) > MAP_HALF - r || Math.abs(z) > MAP_HALF - r) return false;
  for (const sol of SOLIDS) {
    if (sol.y1 <= feet + 1e-3 || sol.y0 >= feet + height) continue;
    if (circleOverlaps(sol, x, z, r * 0.95)) return false;
  }
  return true;
}

/**
 * Pushes the body out of every solid it overlaps sideways. Solids whose top is within a step of the feet
 * are left to `floorAt` (the body steps onto them).
 */
export function pushOut(p: { x: number; z: number }, feet: number, height: number): void {
  const r = M.radius;
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const sol of SOLIDS) {
      if (sol.y1 <= feet + M.step + 1e-6 || sol.y0 >= feet + height) continue;
      if (!circleOverlaps(sol, p.x, p.z, r)) continue;
      const s = sol.s;
      if (s.shape === 'cyl') {
        const dx = p.x - s.x;
        const dz = p.z - s.z;
        const d = Math.hypot(dx, dz) || 1e-6;
        const k = (s.r + r) / d;
        p.x = s.x + dx * k;
        p.z = s.z + dz * k;
      } else {
        const cx = Math.max(sol.minX, Math.min(p.x, sol.maxX));
        const cz = Math.max(sol.minZ, Math.min(p.z, sol.maxZ));
        let dx = p.x - cx;
        let dz = p.z - cz;
        const d = Math.hypot(dx, dz);
        if (d > 1e-6) {
          p.x = cx + (dx / d) * r;
          p.z = cz + (dz / d) * r;
        } else {
          // centre inside the box: leave by the nearest side
          const out = [p.x - sol.minX, sol.maxX - p.x, p.z - sol.minZ, sol.maxZ - p.z];
          const i = out.indexOf(Math.min(...out));
          dx = i === 0 ? -1 : i === 1 ? 1 : 0;
          dz = i === 2 ? -1 : i === 3 ? 1 : 0;
          if (dx) p.x = (dx < 0 ? sol.minX : sol.maxX) + dx * r;
          else p.z = (dz < 0 ? sol.minZ : sol.maxZ) + dz * r;
        }
      }
      moved = true;
    }
    if (!moved) break;
  }
  const lim = MAP_HALF - r;
  p.x = Math.max(-lim, Math.min(lim, p.x));
  p.z = Math.max(-lim, Math.min(lim, p.z));
}

/** Lowest solid bottom above `head` at this spot (a ceiling), or Infinity. */
export function ceilingAt(x: number, z: number, head: number): number {
  let c = Infinity;
  for (const sol of SOLIDS) {
    if (sol.y0 < head - 1e-3 || sol.y0 >= c) continue;
    if (circleOverlaps(sol, x, z, M.radius * 0.95)) c = sol.y0;
  }
  return c;
}

/** First solid the segment a→b hits: fraction along the way and the shape, or null. */
export function rayWorld(a: Vec3, b: Vec3): { t: number; shape: Shape } | null {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minZ = Math.min(a.z, b.z);
  const maxZ = Math.max(a.z, b.z);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  let best: { t: number; shape: Shape } | null = null;
  for (const sol of BULLET_BLOCKERS) {
    if (sol.maxX < minX || sol.minX > maxX || sol.maxZ < minZ || sol.minZ > maxZ || sol.y1 < minY || sol.y0 > maxY) continue;
    const t = segmentEnter(a, b, sol.s);
    if (t !== null && (!best || t < best.t)) best = { t, shape: sol.s };
  }
  // the ground (open over the stairwells)
  if (b.y < 0 && a.y >= 0) {
    const t = a.y / (a.y - b.y);
    if ((!best || t < best.t) && !inHole(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)) best = { t, shape: GROUND };
  }
  return best;
}

/** Foliage: blocks sight, not bullets. */
const SIGHT_ONLY = SHAPES.filter((s) => s.soft && s.opaque).map((s) => {
  const [minX, minZ, maxX, maxZ] = footprint(s);
  const y0 = bottom(s);
  return { s, minX, minZ, maxX, maxZ, y0, y1: y0 + s.h };
});

/** Can an eye at a see the point b (walls, props and foliage block it)? */
export function sightClear(a: Vec3, b: Vec3): boolean {
  if (rayWorld(a, b)) return false;
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minZ = Math.min(a.z, b.z);
  const maxZ = Math.max(a.z, b.z);
  for (const sol of SIGHT_ONLY) {
    if (sol.maxX < minX || sol.minX > maxX || sol.maxZ < minZ || sol.minZ > maxZ) continue;
    if (segmentEnter(a, b, sol.s) !== null) return false;
  }
  return true;
}

/** Stand-in shape for hits on the ground plane. */
export const GROUND: Shape = { shape: 'box', id: 'ground', kind: 'rubble', x: 0, z: 0, w: MAP_HALF * 2, d: MAP_HALF * 2, h: 0, opaque: true };
