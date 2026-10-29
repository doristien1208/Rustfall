// Shot effects (grey-box level until M4's particle work): tracers, sniper bullets in flight, sparks on
// walls and a red puff on bodies. Geometry and materials are shared; only small meshes come and go.

import * as THREE from 'three';
import { RULES } from '../../shared/constants';
import type { Vec3 } from '../../shared/map/geom';

interface Tracer {
  line: THREE.Line;
  life: number;
}

interface Flight {
  p: Vec3;
  v: Vec3;
  life: number;
  age: number;
  /** Muzzle minus eye: the streak starts at the gun and joins the true path within JOIN seconds. */
  off: Vec3;
  line: THREE.Line;
}

const JOIN = 0.06;

interface Puff {
  mesh: THREE.Mesh;
  life: number;
  max: number;
}

const G = RULES.weapons.sniper.gravity;

export class Effects {
  private tracers: Tracer[] = [];
  private flights: Flight[] = [];
  private puffs: Puff[] = [];
  private readonly lineMat = new THREE.LineBasicMaterial({ color: '#ffe7a8', transparent: true, opacity: 0.8 });
  private readonly sparkMat = new THREE.MeshBasicMaterial({ color: '#ffcf6a' });
  private readonly dustMat = new THREE.MeshBasicMaterial({ color: '#b9b2a4', transparent: true, opacity: 0.8 });
  private readonly bloodMat = new THREE.MeshBasicMaterial({ color: '#8f1d18', transparent: true, opacity: 0.9 });
  private readonly puffGeo = new THREE.IcosahedronGeometry(0.12, 0);

  constructor(private readonly scene: THREE.Scene) {}

  private line(a: Vec3, b: Vec3): THREE.Line {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(a.x, a.y, a.z), new THREE.Vector3(b.x, b.y, b.z)]);
    const line = new THREE.Line(geo, this.lineMat);
    this.scene.add(line);
    return line;
  }

  /** A pistol shot: a short-lived streak from the muzzle to where it stopped. */
  tracer(from: Vec3, to: Vec3): void {
    this.tracers.push({ line: this.line(from, to), life: 0.08 });
  }

  /**
   * A sniper bullet: flies from the eye like the server's (`from`, `dir`), drawn along its falling
   * path; the streak starts at `muzzle` and slides onto the true path in the first few metres.
   */
  bullet(from: Vec3, dir: Vec3, muzzle: Vec3 = from): void {
    const v = RULES.weapons.sniper.muzzleSpeed;
    const off = { x: muzzle.x - from.x, y: muzzle.y - from.y, z: muzzle.z - from.z };
    const f: Flight = { p: { ...from }, v: { x: dir.x * v, y: dir.y * v, z: dir.z * v }, life: 1.2, age: 0, off, line: this.line(muzzle, muzzle) };
    this.flights.push(f);
  }

  impact(p: Vec3, body: boolean): void {
    const n = body ? 3 : 4;
    for (let i = 0; i < n; i++) {
      const mesh = new THREE.Mesh(this.puffGeo, body ? this.bloodMat : i === 0 ? this.sparkMat : this.dustMat);
      mesh.position.set(p.x + (Math.random() - 0.5) * 0.2, p.y + (Math.random() - 0.5) * 0.2, p.z + (Math.random() - 0.5) * 0.2);
      const max = body ? 0.35 : 0.5;
      this.puffs.push({ mesh, life: max, max });
      this.scene.add(mesh);
    }
  }

  update(dt: number): void {
    this.tracers = this.tracers.filter((t) => {
      t.life -= dt;
      if (t.life > 0) return true;
      t.line.geometry.dispose();
      t.line.removeFromParent();
      return false;
    });
    this.flights = this.flights.filter((f) => {
      f.life -= dt;
      const a = { ...f.p };
      const k0 = Math.max(0, 1 - f.age / JOIN);
      f.age += dt;
      const k1 = Math.max(0, 1 - f.age / JOIN);
      f.v.y -= G * dt;
      f.p = { x: f.p.x + f.v.x * dt, y: f.p.y + f.v.y * dt, z: f.p.z + f.v.z * dt };
      // drawn points: the true ones shifted towards the muzzle, less and less
      const tail = { x: a.x + f.off.x * k0, y: a.y + f.off.y * k0, z: a.z + f.off.z * k0 };
      const head = { x: f.p.x + f.off.x * k1, y: f.p.y + f.off.y * k1, z: f.p.z + f.off.z * k1 };
      const pos = f.line.geometry.getAttribute('position') as THREE.BufferAttribute;
      // a streak about 6 m long behind the bullet
      const k = Math.min(1, 6 / Math.max(1e-3, Math.hypot(head.x - tail.x, head.y - tail.y, head.z - tail.z)));
      pos.setXYZ(0, head.x - (head.x - tail.x) * k, head.y - (head.y - tail.y) * k, head.z - (head.z - tail.z) * k);
      pos.setXYZ(1, head.x, head.y, head.z);
      pos.needsUpdate = true;
      if (f.life > 0 && f.p.y > -1) return true;
      f.line.geometry.dispose();
      f.line.removeFromParent();
      return false;
    });
    this.puffs = this.puffs.filter((p) => {
      p.life -= dt;
      const k = 1 - p.life / p.max;
      p.mesh.scale.setScalar(1 + k * 2.5);
      p.mesh.position.y += dt * 0.4;
      if (p.life > 0) return true;
      p.mesh.removeFromParent();
      return false;
    });
  }

  /** Stops a sniper bullet's streak where the server said it hit. */
  stopNear(p: Vec3): void {
    let best: Flight | null = null;
    let bd = 8;
    for (const f of this.flights) {
      const d = Math.hypot(f.p.x - p.x, f.p.y - p.y, f.p.z - p.z);
      if (d < bd) {
        bd = d;
        best = f;
      }
    }
    if (best) best.life = 0;
  }
}
