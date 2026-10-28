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
  line: THREE.Line;
}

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

  /** A sniper bullet: drawn along its falling path while it flies. */
  bullet(from: Vec3, dir: Vec3): void {
    const v = RULES.weapons.sniper.muzzleSpeed;
    const f: Flight = { p: { ...from }, v: { x: dir.x * v, y: dir.y * v, z: dir.z * v }, life: 1.2, line: this.line(from, from) };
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
      f.v.y -= G * dt;
      f.p = { x: f.p.x + f.v.x * dt, y: f.p.y + f.v.y * dt, z: f.p.z + f.v.z * dt };
      const pos = f.line.geometry.getAttribute('position') as THREE.BufferAttribute;
      // a streak about 6 m long behind the bullet
      const k = Math.min(1, 6 / Math.max(1e-3, Math.hypot(f.p.x - a.x, f.p.y - a.y, f.p.z - a.z)));
      pos.setXYZ(0, f.p.x - (f.p.x - a.x) * k, f.p.y - (f.p.y - a.y) * k, f.p.z - (f.p.z - a.z) * k);
      pos.setXYZ(1, f.p.x, f.p.y, f.p.z);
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
