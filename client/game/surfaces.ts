// What a bullet hit, for the right effect and sound (企劃 八): the surface kind and its normal at a
// point on the map, found from the static shapes and the ground patches.

import { bottom, type Shape, type Vec3 } from '../../shared/map/geom';
import { SOLIDS } from '../../shared/sim/collide';
import { groundAt, look } from './world';

export type SurfaceKind = 'metal' | 'concrete' | 'wood' | 'dirt';

const BY_MATERIAL: Record<string, SurfaceKind> = {
  rustmetal: 'metal',
  corrugated: 'metal',
  grate: 'metal',
  concrete: 'concrete',
  plaster: 'concrete',
  brick: 'concrete',
  asphalt: 'concrete',
  tiles: 'concrete',
  planks: 'wood',
  gravel: 'dirt',
  grass: 'dirt',
};

function kindOf(s: Shape): SurfaceKind {
  if (s.kind === 'prop') return /crate/.test(s.id) ? 'wood' : 'metal';
  if (s.kind === 'trunk') return 'wood';
  const l = look(s);
  return (l && BY_MATERIAL[l[0]]) || 'concrete';
}

/** The surface at (or within a couple of centimetres of) p, with its outward normal. */
export function surfaceAt(p: Vec3): { kind: SurfaceKind; normal: Vec3 } {
  const eps = 0.04;
  for (const sol of SOLIDS) {
    if (p.x < sol.minX - eps || p.x > sol.maxX + eps || p.z < sol.minZ - eps || p.z > sol.maxZ + eps || p.y < sol.y0 - eps || p.y > sol.y1 + eps) continue;
    const s = sol.s;
    let normal: Vec3;
    if (s.shape === 'box') {
      // the face the point is nearest to
      const faces: [number, Vec3][] = [
        [Math.abs(p.x - sol.minX), { x: -1, y: 0, z: 0 }],
        [Math.abs(p.x - sol.maxX), { x: 1, y: 0, z: 0 }],
        [Math.abs(p.z - sol.minZ), { x: 0, y: 0, z: -1 }],
        [Math.abs(p.z - sol.maxZ), { x: 0, y: 0, z: 1 }],
        [Math.abs(p.y - sol.y1), { x: 0, y: 1, z: 0 }],
        [Math.abs(p.y - bottom(s)), { x: 0, y: -1, z: 0 }],
      ];
      faces.sort((a, b) => a[0] - b[0]);
      normal = faces[0]![1];
    } else {
      const dx = p.x - s.x;
      const dz = p.z - s.z;
      const r = Math.hypot(dx, dz);
      normal = Math.abs(p.y - sol.y1) < eps && r < s.r - eps ? { x: 0, y: 1, z: 0 } : { x: dx / (r || 1), y: 0, z: dz / (r || 1) };
    }
    return { kind: kindOf(s), normal };
  }
  if (Math.abs(p.y) < 0.1) return { kind: BY_MATERIAL[groundAt(p.x, p.z)] ?? 'concrete', normal: { x: 0, y: 1, z: 0 } };
  return { kind: 'concrete', normal: { x: 0, y: 1, z: 0 } };
}

/** The footstep sound for feet at (x, y, z): by the ground patch, or by what the feet stand on. */
export function stepAt(x: number, y: number, z: number): string {
  if (Math.abs(y) < 0.05) {
    const m = groundAt(x, z);
    return m === 'grass' ? 'step_grass' : m === 'gravel' ? 'step_gravel' : 'step_concrete';
  }
  const k = surfaceAt({ x, y, z }).kind;
  return k === 'metal' ? 'step_metal' : k === 'wood' ? 'step_wood' : k === 'dirt' ? 'step_gravel' : 'step_concrete';
}
