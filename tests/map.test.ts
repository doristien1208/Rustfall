import { describe, expect, it } from 'vitest';
import { DT } from '../shared/constants';
import { footprint, segmentHits, type Box, type Cyl } from '../shared/map/geom';
import { INTERIORS, LOOKOUTS, MAP_HALF, SHAPES } from '../shared/map/layout';
import { groundCells, share, visibleCells } from '../shared/map/analysis';
import { newMoveState, stepMove, type MoveState } from '../shared/sim/move';
import { findPath, freeAt, walkable, type Point } from '../shared/sim/nav';

/** Walks a body through the points in turn, facing each, for at most 20 s a point. */
function walk(s: MoveState, points: [number, number][]): MoveState {
  for (const [x, z] of points) {
    for (let i = 0; i < 20 / DT && Math.hypot(x - s.x, z - s.z) > 0.25; i++) {
      stepMove(s, { mx: 0, mz: 1, yaw: Math.atan2(s.x - x, s.z - z), pitch: 0, jump: false, crouch: false, sprint: false, scoped: false }, DT);
    }
  }
  return s;
}

const length = (from: Point, path: Point[]) => path.reduce((sum, p, i) => sum + Math.hypot(p.x - (i ? path[i - 1]! : from).x, p.z - (i ? path[i - 1]! : from).z), 0);

describe('segment tests', () => {
  const b: Box = { shape: 'box', id: 'b', kind: 'building', x: 0, z: 0, w: 2, d: 2, h: 2, opaque: true };
  const c: Cyl = { shape: 'cyl', id: 'c', kind: 'tank', x: 0, z: 0, r: 1, h: 2, y: 1, opaque: true };

  it('box: through, over and beside', () => {
    expect(segmentHits({ x: -5, y: 1, z: 0 }, { x: 5, y: 1, z: 0 }, b)).toBe(true);
    expect(segmentHits({ x: -5, y: 3, z: 0 }, { x: 5, y: 3, z: 0 }, b)).toBe(false);
    expect(segmentHits({ x: -5, y: 1, z: 2 }, { x: 5, y: 1, z: 2 }, b)).toBe(false);
    expect(segmentHits({ x: -5, y: 1, z: 0 }, { x: -2, y: 1, z: 0 }, b)).toBe(false);
  });

  it('cylinder: respects its raised bottom', () => {
    expect(segmentHits({ x: -5, y: 2, z: 0 }, { x: 5, y: 2, z: 0 }, c)).toBe(true);
    expect(segmentHits({ x: -5, y: 0.5, z: 0 }, { x: 5, y: 0.5, z: 0 }, c)).toBe(false);
    expect(segmentHits({ x: -5, y: 2, z: 1.5 }, { x: 5, y: 2, z: 1.5 }, c)).toBe(false);
  });
});

describe('map layout', () => {
  it('ids are unique', () => {
    const ids = SHAPES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('everything but tree canopies stays inside the map', () => {
    for (const s of SHAPES) {
      if (s.kind === 'canopy') continue;
      const [x0, z0, x1, z1] = footprint(s);
      expect(Math.min(x0, z0), s.id).toBeGreaterThanOrEqual(-MAP_HALF);
      expect(Math.max(x1, z1), s.id).toBeLessThanOrEqual(MAP_HALF);
    }
  });

  it('solid ground blocks do not overlap', () => {
    const solid = SHAPES.filter((s) => !s.soft && (s.y ?? 0) === 0 && s.kind !== 'trunk');
    for (let i = 0; i < solid.length; i++) {
      const [ax0, az0, ax1, az1] = footprint(solid[i]!);
      for (let j = i + 1; j < solid.length; j++) {
        const [bx0, bz0, bx1, bz1] = footprint(solid[j]!);
        const e = 1e-6; // touching pieces (steps, wall corners) meet within rounding
        const overlap = ax0 < bx1 - e && bx0 < ax1 - e && az0 < bz1 - e && bz0 < az1 - e;
        expect(overlap, `${solid[i]!.id} / ${solid[j]!.id}`).toBe(false);
      }
    }
  });
});

describe('buildings one can enter', () => {
  it('every ground-floor door lets a computer enemy in, and each leads to the rooms inside', () => {
    expect(INTERIORS.map((r) => r.id)).toEqual(['block-1c', 'ruin-3b', 'warehouse', 'office']);
    for (const r of INTERIORS) {
      expect(freeAt(r.inside.x, r.inside.z), `${r.id} inside`).toBe(true);
      expect(r.doors.length, r.id).toBeGreaterThanOrEqual(3);
      for (const d of r.doors) {
        // just inside the wall the door is in: reached straight through it, not round by another door
        const past = 1.5 + r.t;
        const inner = d.z > r.z1 ? { x: d.x, z: r.z1 - past } : d.z < r.z0 ? { x: d.x, z: r.z0 + past } : d.x < r.x0 ? { x: r.x0 + past, z: d.z } : { x: r.x1 - past, z: d.z };
        const through = findPath(d, inner, 30000);
        expect(through, `${r.id} door at ${d.x}, ${d.z}`).not.toBeNull();
        expect(length(d, through!), `${r.id} door at ${d.x}, ${d.z}`).toBeLessThan(5);
        const path = findPath(d, r.inside, 30000)!;
        expect(path, `${r.id} from ${d.x}, ${d.z}`).not.toBeNull();
        let at: Point = d;
        for (const p of path) {
          expect(walkable(at, p)).toBe(true);
          at = p;
        }
      }
    }
  });

  it('the stairs lead up to every floor', () => {
    // corner shop: up the switchback in the back room to the flat at 4.5 m
    const shop = walk(newMoveState(-58.5, 0, -49.8), [[-59.1, -51], [-59.1, -55], [-57.9, -55], [-57.9, -51], [-57.9, -49]]);
    expect(shop.y).toBeCloseTo(4.5, 3);
    // office block: two floors up the stairwell, then out onto the top floor at 8 m
    const flight = (): [number, number][] => [[64.9, 38.9], [64.9, 34.8], [66.1, 34.8], [66.1, 38.9]];
    const first = walk(newMoveState(64.9, 0, 40.5), [...flight(), [69, 39]]);
    expect(first.y).toBeCloseTo(4, 3);
    const top = walk(newMoveState(64.9, 0, 40.5), [...flight(), ...flight(), [69, 39]]);
    expect(top.y).toBeCloseTo(8, 3);
  });
});

describe('lookouts and parapets', () => {
  it('each lookout stands on a shape of the map', () => {
    expect(LOOKOUTS).toHaveLength(6);
    for (const l of LOOKOUTS) expect(SHAPES.some((s) => s.id === l.structure && s.kind === 'lookout'), l.id).toBe(true);
  });

  it('roof parapets leave openings', () => {
    for (const roof of ['tower-roof', 'hotel']) {
      const r = SHAPES.find((s) => s.id === roof)!;
      if (r.shape !== 'box') throw new Error(roof);
      const pieces = SHAPES.filter((s) => s.id.startsWith(`${roof}-parapet-`));
      const length = pieces.reduce((sum, p) => sum + (p.shape === 'box' ? Math.max(p.w, p.d) : 0), 0);
      expect(pieces.length, roof).toBeGreaterThan(4);
      expect(length, roof).toBeLessThan(2 * (r.w + r.d) * 0.85);
    }
  });

  it('a lookout sees more ground than a spot on the avenue', () => {
    const cells = groundCells();
    const street = share(visibleCells([{ x: -64, y: 1.6, z: -23.5 }], cells));
    const report = LOOKOUTS.map((l) => ({ lookout: l.name, sees: share(visibleCells(l.eyes, cells)) }));
    console.table(report.map((r) => ({ ...r, sees: `${(r.sees * 100).toFixed(1)}%` })), ['lookout', 'sees']);
    for (const r of report) expect(r.sees, r.lookout).toBeGreaterThan(street);
  });
});
