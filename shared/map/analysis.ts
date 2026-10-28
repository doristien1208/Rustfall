// Sight lines over the grey-box map: which ground a spot sees. Sniping is free (any reachable
// spot), so this is a design aid for the viewer, not a rule the map has to pass.

import { bottom, footprint, footprintContains, segmentHits, type Shape, type Vec3 } from './geom';
import { MAP_HALF, SHAPES, inHole } from './layout';

/** Chest height of a standing player: the point a sniper has to see to take the shot. */
export const TARGET_Y = 1.2;
/** Spacing of the ground grid used for coverage. */
export const CELL = 4;

interface Blocker {
  shape: Shape;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  minY: number;
  maxY: number;
}

const blockers: Blocker[] = SHAPES.filter((s) => s.opaque).map((shape) => {
  const [minX, minZ, maxX, maxZ] = footprint(shape);
  const minY = bottom(shape);
  return { shape, minX, minZ, maxX, maxZ, minY, maxY: minY + shape.h };
});

/** Is there a clear line between a and b? Shapes in `ignore` (by id) do not block. */
export function clearLine(a: Vec3, b: Vec3, ignore?: ReadonlySet<string>): boolean {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minZ = Math.min(a.z, b.z);
  const maxZ = Math.max(a.z, b.z);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  for (const bl of blockers) {
    if (bl.maxX < minX || bl.minX > maxX || bl.maxZ < minZ || bl.minZ > maxZ || bl.maxY < minY || bl.minY > maxY) continue;
    if (ignore?.has(bl.shape.id)) continue;
    if (segmentHits(a, b, bl.shape)) return false;
  }
  return true;
}

/** Ground cells a player can stand in (outside buildings, walls, wagons and other solid blocks). */
export function groundCells(): Vec3[] {
  const solid = SHAPES.filter((s) => !s.soft && bottom(s) === 0 && s.h > TARGET_Y);
  const cells: Vec3[] = [];
  for (let x = -MAP_HALF + CELL / 2; x < MAP_HALF; x += CELL) {
    for (let z = -MAP_HALF + CELL / 2; z < MAP_HALF; z += CELL) {
      if (inHole(x, z) || solid.some((s) => footprintContains(s, x, z))) continue;
      cells.push({ x, y: TARGET_Y, z });
    }
  }
  return cells;
}

/** Which ground cells can be seen from any of the eyes (all round), in the order of `cells`. */
export function visibleCells(eyes: readonly Vec3[], cells: readonly Vec3[]): boolean[] {
  return cells.map((c) => eyes.some((e) => clearLine(e, c)));
}

/** Share of true values, 0..1. */
export function share(flags: readonly boolean[]): number {
  return flags.length ? flags.filter(Boolean).length / flags.length : 0;
}
