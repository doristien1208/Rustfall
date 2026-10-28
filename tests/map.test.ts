import { describe, expect, it } from 'vitest';
import { footprint, segmentHits, type Box, type Cyl } from '../shared/map/geom';
import { LOOKOUTS, MAP_HALF, SHAPES } from '../shared/map/layout';
import { groundCells, share, visibleCells } from '../shared/map/analysis';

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
