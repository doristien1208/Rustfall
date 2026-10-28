// The four hit zones of a body (企劃 四): head, torso, arms, legs. Boxes are in the body's own frame
// (x right, y up from the feet, z forward) and turn with its yaw; crouching squashes them.

import { RULES, type Zone } from '../constants';
import { segmentEnter, type Box, type Vec3 } from '../map/geom';
import { basis } from './move';

export interface Body {
  x: number;
  y: number;
  z: number;
  yaw: number;
  crouch: boolean;
}

interface ZoneBox {
  zone: Zone;
  box: Box;
}

const zbox = (zone: Zone, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): ZoneBox => ({
  zone,
  box: { shape: 'box', id: zone, kind: 'building', x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0, y: y0, h: y1 - y0, opaque: true },
});

const STAND: ZoneBox[] = [
  zbox('torso', -0.2, 0.2, 0.9, 1.48, -0.13, 0.13),
  zbox('arm', -0.33, -0.2, 0.85, 1.48, -0.1, 0.28),
  zbox('arm', 0.2, 0.33, 0.85, 1.48, -0.1, 0.28),
  zbox('leg', -0.19, 0, 0, 0.9, -0.12, 0.12),
  zbox('leg', 0, 0.19, 0, 0.9, -0.12, 0.12),
];
const HEAD = { y: RULES.move.standEye, z: 0.02, r: 0.13 };

const CROUCH_K = RULES.move.crouchHeight / RULES.move.standHeight;
const CROUCH: ZoneBox[] = STAND.map(({ zone, box }) => ({ zone, box: { ...box, y: (box.y ?? 0) * CROUCH_K, h: box.h * CROUCH_K } }));
const CROUCH_HEAD = { y: RULES.move.crouchEye, z: 0.08, r: 0.13 };

/** Where along a→b (0..1) the segment enters a sphere, or null. */
function sphereEnter(a: Vec3, b: Vec3, c: Vec3, r: number): number | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const fx = a.x - c.x;
  const fy = a.y - c.y;
  const fz = a.z - c.z;
  const qa = dx * dx + dy * dy + dz * dz;
  const qb = 2 * (fx * dx + fy * dy + fz * dz);
  const qc = fx * fx + fy * fy + fz * fz - r * r;
  if (qc <= 0) return 0;
  const disc = qb * qb - 4 * qa * qc;
  if (disc < 0 || qa < 1e-12) return null;
  const t = (-qb - Math.sqrt(disc)) / (2 * qa);
  return t >= 0 && t <= 1 ? t : null;
}

/** First hit of segment a→b on the body: fraction along the segment and zone, or null. */
export function hitBody(a: Vec3, b: Vec3, body: Body): { t: number; zone: Zone } | null {
  // rough reject: distance from the body's axis
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  const k = len2 > 1e-9 ? Math.max(0, Math.min(1, ((body.x - a.x) * dx + (body.z - a.z) * dz) / len2)) : 0;
  if (Math.hypot(a.x + dx * k - body.x, a.z + dz * k - body.z) > 0.8) return null;

  // into the body's frame
  const { fx, fz, rx, rz } = basis(body.yaw);
  const local = (p: Vec3): Vec3 => {
    const px = p.x - body.x;
    const pz = p.z - body.z;
    return { x: px * rx + pz * rz, y: p.y - body.y, z: px * fx + pz * fz };
  };
  const la = local(a);
  const lb = local(b);
  let best: { t: number; zone: Zone } | null = null;
  const head = body.crouch ? CROUCH_HEAD : HEAD;
  const th = sphereEnter(la, lb, { x: 0, y: head.y, z: head.z }, head.r);
  if (th !== null) best = { t: th, zone: 'head' };
  for (const { zone, box } of body.crouch ? CROUCH : STAND) {
    const t = segmentEnter(la, lb, box);
    if (t !== null && (!best || t < best.t)) best = { t, zone };
  }
  return best;
}

/** World position of the head centre (for aim tests and bots). */
export function headOf(body: Body): Vec3 {
  const head = body.crouch ? CROUCH_HEAD : HEAD;
  const { fx, fz } = basis(body.yaw);
  return { x: body.x + fx * head.z, y: body.y + head.y, z: body.z + fz * head.z };
}
