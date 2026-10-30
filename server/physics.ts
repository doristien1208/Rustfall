// Light props on the server (企劃 七): Rapier rigid bodies for cardboard boxes, small crates and tyres,
// on a ground and the map's shapes as fixed colliders. Players are kinematic capsules that shove
// what they walk into (harder at a sprint); bullets knock props about and blasts throw them. Props
// sleep when still, and only the moving ones go out in snapshots (plus all of them once a second,
// for anyone who just joined). Player movement itself stays on the shared collision code.

import RAPIER from '@dimforge/rapier3d-compat';
import { DT, RULES } from '../shared/constants';
import { bottom, type Vec3 } from '../shared/map/geom';
import { LIGHT_PROPS } from '../shared/map/items';
import { SOLIDS } from '../shared/sim/collide';
import type { PropWorld } from '../shared/sim/game';
import type { PropSnap } from '../shared/net/snapshot';

let ready = false;
/** Rapier's WebAssembly is loaded once; the server waits for it before opening rooms. */
export const physicsReady: Promise<void> = RAPIER.init().then(() => {
  ready = true;
});

const M = RULES.move;

export class Physics implements PropWorld {
  private readonly world: RAPIER.World;
  private readonly bodies: RAPIER.RigidBody[] = [];
  /** Kinematic capsules standing in for the players, reused step to step. */
  private readonly people: RAPIER.RigidBody[] = [];
  /** Props that have moved since the room opened (they go out in full snapshots). */
  private readonly moved = new Set<number>();

  /** Null until Rapier is loaded (then the room simply has no light props). */
  static create(): Physics | null {
    return ready ? new Physics() : null;
  }

  private constructor() {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = DT;
    const fixed = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(130, 1, 130).setTranslation(0, -1, 0).setFriction(0.9), fixed);
    for (const sol of SOLIDS) {
      const s = sol.s;
      const y0 = bottom(s);
      if (y0 + s.h <= 0) continue; // the culvert under the ground
      const d = s.shape === 'box' ? RAPIER.ColliderDesc.cuboid(s.w / 2, s.h / 2, s.d / 2) : RAPIER.ColliderDesc.cylinder(s.h / 2, s.r);
      this.world.createCollider(d.setTranslation(s.x, y0 + s.h / 2, s.z).setFriction(0.8), fixed);
    }
    for (const p of LIGHT_PROPS) {
      const q = { x: 0, y: Math.sin(p.rot / 2), z: 0, w: Math.cos(p.rot / 2) };
      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(p.x, p.y + p.half[1] + 0.01, p.z)
          .setRotation(q)
          .setLinearDamping(0.4)
          .setAngularDamping(0.6)
          .setCanSleep(true),
      );
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(...p.half).setMass(p.mass).setFriction(0.7).setRestitution(0.15), body);
      body.sleep();
      this.bodies.push(body);
    }
    // build the broad phase now (tens of ms for ~900 colliders) rather than in the room's first tick
    this.world.step();
  }

  ray(a: Vec3, b: Vec3): { t: number; id: number; stops: boolean } | null {
    let best: { t: number; id: number; stops: boolean } | null = null;
    for (const p of LIGHT_PROPS) {
      const body = this.bodies[p.id]!;
      const c = body.translation();
      // cheap reject: far from the segment's box
      const r = Math.hypot(...p.half);
      if (Math.max(a.x, b.x) < c.x - r || Math.min(a.x, b.x) > c.x + r || Math.max(a.z, b.z) < c.z - r || Math.min(a.z, b.z) > c.z + r || Math.max(a.y, b.y) < c.y - r || Math.min(a.y, b.y) > c.y + r) continue;
      const t = segmentBox(a, b, c, body.rotation(), p.half);
      if (t !== null && (!best || t < best.t)) best = { t, id: p.id, stops: p.stops };
    }
    return best;
  }

  push(id: number, at: Vec3, impulse: Vec3): void {
    const body = this.bodies[id];
    if (!body) return;
    body.applyImpulseAtPoint(impulse, at, true);
    this.moved.add(id);
  }

  blast(at: Vec3, radius: number, strength: number): void {
    for (const p of LIGHT_PROPS) {
      const body = this.bodies[p.id]!;
      const c = body.translation();
      const dx = c.x - at.x;
      const dy = c.y - at.y;
      const dz = c.z - at.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > radius) continue;
      // a kick of up to ~14 m/s for a strong blast, outward and up, with a spin from hitting off-centre
      const dv = (strength / 120) * 14 * (1 - d / radius);
      const n = d || 1;
      const imp = { x: (dx / n) * dv * p.mass, y: (Math.max(0.3, dy / n) + 0.5) * dv * p.mass, z: (dz / n) * dv * p.mass };
      body.applyImpulseAtPoint(imp, { x: c.x - (dx / n) * 0.1, y: c.y - 0.1, z: c.z - (dz / n) * 0.1 }, true);
      this.moved.add(p.id);
    }
  }

  step(people: { x: number; y: number; z: number; vx: number; vz: number; crouch: boolean }[]): void {
    // one capsule per standing body (made as needed, parked far away when not)
    while (this.people.length < people.length) {
      const b = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -100, 0));
      this.world.createCollider(RAPIER.ColliderDesc.capsule(M.standHeight / 2 - M.radius, M.radius), b);
      this.people.push(b);
    }
    this.people.forEach((b, i) => {
      const p = people[i];
      if (!p) {
        b.setNextKinematicTranslation({ x: 0, y: -100, z: 0 });
        return;
      }
      b.setNextKinematicTranslation({ x: p.x, y: p.y + M.standHeight / 2, z: p.z });
    });
    this.world.step();
    for (const p of LIGHT_PROPS) if (!this.bodies[p.id]!.isSleeping()) this.moved.add(p.id);
  }

  /** The props to send: the moving ones, or with `all` every one that has ever moved. */
  snapshot(all: boolean): PropSnap[] {
    const out: PropSnap[] = [];
    for (const p of LIGHT_PROPS) {
      const b = this.bodies[p.id]!;
      if (all ? !this.moved.has(p.id) : b.isSleeping()) continue;
      const t = b.translation();
      const q = b.rotation();
      out.push({ id: p.id, x: t.x, y: t.y, z: t.z, qx: q.x, qy: q.y, qz: q.z, qw: q.w });
    }
    return out;
  }

  /** Where a prop is now (for tests). */
  position(id: number): Vec3 {
    const t = this.bodies[id]!.translation();
    return { x: t.x, y: t.y, z: t.z };
  }

  free(): void {
    this.world.free();
  }
}

/** Where the segment a→b enters a box (centre c, turn q, half sizes h), as a fraction, or null. */
function segmentBox(a: Vec3, b: Vec3, c: Vec3, q: { x: number; y: number; z: number; w: number }, h: [number, number, number]): number | null {
  // into the box's frame: subtract the centre, rotate by the inverse turn
  const inv = { x: -q.x, y: -q.y, z: -q.z, w: q.w };
  const la = rotate(inv, { x: a.x - c.x, y: a.y - c.y, z: a.z - c.z });
  const lb = rotate(inv, { x: b.x - c.x, y: b.y - c.y, z: b.z - c.z });
  let t0 = 0;
  let t1 = 1;
  for (const [p0, p1, e] of [
    [la.x, lb.x, h[0]],
    [la.y, lb.y, h[1]],
    [la.z, lb.z, h[2]],
  ] as const) {
    const d = p1 - p0;
    if (Math.abs(d) < 1e-9) {
      if (p0 < -e || p0 > e) return null;
      continue;
    }
    let u0 = (-e - p0) / d;
    let u1 = (e - p0) / d;
    if (u0 > u1) [u0, u1] = [u1, u0];
    t0 = Math.max(t0, u0);
    t1 = Math.min(t1, u1);
    if (t0 > t1) return null;
  }
  return t0;
}

function rotate(q: { x: number; y: number; z: number; w: number }, v: Vec3): Vec3 {
  // v' = q v q*
  const ix = q.w * v.x + q.y * v.z - q.z * v.y;
  const iy = q.w * v.y + q.z * v.x - q.x * v.z;
  const iz = q.w * v.z + q.x * v.y - q.y * v.x;
  const iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  return {
    x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
  };
}
