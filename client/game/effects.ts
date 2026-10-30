// What shots and blasts leave behind (企劃 八): tracers and sniper bullets in flight, impact particles
// by surface (sparks off metal and concrete, chips off wood, dust off the ground, a blood mist off
// bodies), decals (bullet holes, blood on the ground, scorch marks; at most 160, the oldest go first),
// explosions (flash, fireball, debris, shock ring, a smoke column for 15 s), fires, leaking explosives,
// muzzle smoke and landing dust, plus a little dust floating in the air and the chimney's smoke.

import * as THREE from 'three';
import { RULES } from '../../shared/constants';
import type { Vec3 } from '../../shared/map/geom';
import { Particles, rnd, spray } from './particles';
import { surfaceAt, type SurfaceKind } from './surfaces';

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
const G = RULES.weapons.sniper.gravity;
const MAX_DECALS = 160;

/** Bullet holes, blood and scorch marks: one instanced quad, a ring buffer of slots. */
class Decals {
  readonly mesh: THREE.InstancedMesh;
  private next = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly c = new THREE.Color();

  constructor(scene: THREE.Scene) {
    const tex = blobTexture();
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, MAX_DECALS);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 0;
    scene.add(this.mesh);
  }

  add(p: Vec3, n: Vec3, size: number, color: string): void {
    const i = this.next;
    this.next = (this.next + 1) % MAX_DECALS;
    this.mesh.count = Math.max(this.mesh.count, i + 1);
    const normal = new THREE.Vector3(n.x, n.y, n.z);
    this.q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    this.q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.random() * Math.PI * 2));
    this.m.compose(new THREE.Vector3(p.x + n.x * 0.01, p.y + n.y * 0.01, p.z + n.z * 0.01), this.q, new THREE.Vector3(size, size, size));
    this.mesh.setMatrixAt(i, this.m);
    this.mesh.setColorAt(i, this.c.set(color));
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

/** A soft round blot with ragged edges (alpha only; the colour comes per decal). */
function blobTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.45, 'rgba(255,255,255,0.85)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  // ragged: a few bites out of the edge
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + Math.random();
    g.beginPath();
    g.arc(32 + Math.cos(a) * 30, 32 + Math.sin(a) * 30, 6 + Math.random() * 6, 0, Math.PI * 2);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Effects {
  private tracers: Tracer[] = [];
  private flights: Flight[] = [];
  private readonly lineMat = new THREE.LineBasicMaterial({ color: '#ffe7a8', transparent: true, opacity: 0.8 });
  readonly particles: Particles;
  private readonly decals: Decals;
  private readonly rings: { mesh: THREE.Mesh; age: number; r: number }[] = [];
  private readonly ringMat = new THREE.MeshBasicMaterial({ color: '#ffd9a0', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  private readonly ringGeo = new THREE.RingGeometry(0.85, 1, 48).rotateX(-Math.PI / 2);
  /** Blood (企劃 十三: on by default, can be turned off in the settings). */
  blood = true;

  constructor(private readonly scene: THREE.Scene) {
    this.particles = new Particles(scene);
    this.decals = new Decals(scene);
  }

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

  /** Smoke at a muzzle that just fired (the flash itself is the gun's). */
  muzzle(p: Vec3): void {
    for (let i = 0; i < 3; i++) this.particles.add({ p, v: spray(0.3, 0.1, 0.5), life: rnd(0.4, 0.8), size: [0.08, 0.35], color: ['#d8d4cc', '#a9a49a'], alpha: [0.35, 0], drag: 0.3 });
    this.particles.add({ p, v: { x: 0, y: 0, z: 0 }, life: 0.05, size: [0.35, 0.2], color: ['#ffe2a0', '#ff9a40'], alpha: [1, 0], glow: true });
  }

  /** A bullet hit: particles and a mark by what it hit (`body`: a person). */
  impact(p: Vec3, body: boolean): void {
    if (body) {
      if (!this.blood) {
        for (let i = 0; i < 4; i++) this.particles.add({ p, v: spray(0.8, -0.2, 0.6), life: 0.3, size: [0.08, 0.2], color: ['#c9c2b4', '#9a948a'], alpha: [0.5, 0], drag: 0.2 });
        return;
      }
      for (let i = 0; i < 10; i++) this.particles.add({ p, v: spray(1.2, -0.3, 1), life: rnd(0.3, 0.6), size: [0.06, 0.3], color: ['#8f1d18', '#4a0c09'], alpha: [0.85, 0], gravity: 3, drag: 0.15 });
      // a few drops on the ground below
      this.decals.add({ x: p.x + rnd(-0.4, 0.4), y: 0, z: p.z + rnd(-0.4, 0.4) }, { x: 0, y: 1, z: 0 }, rnd(0.25, 0.45), '#3d0806');
      return;
    }
    const { kind, normal } = surfaceAt(p);
    this.surfaceHit(p, normal, kind);
  }

  private surfaceHit(p: Vec3, n: Vec3, kind: SurfaceKind): void {
    const out = (s: number, up: number) => ({ x: n.x * s + rnd(-s, s) * 0.6, y: n.y * s + rnd(0, up), z: n.z * s + rnd(-s, s) * 0.6 });
    if (kind === 'metal' || kind === 'concrete') {
      const sparks = kind === 'metal' ? 8 : 4;
      for (let i = 0; i < sparks; i++) this.particles.add({ p, v: out(rnd(3, 7), 3), life: rnd(0.15, 0.35), size: [0.05, 0.02], color: ['#fff2b0', '#ff8a30'], alpha: [1, 0.2], gravity: 9.8, glow: true });
    }
    const dust = kind === 'concrete' ? ['#c7c0b3', '#a39c8f'] : kind === 'dirt' ? ['#9c8a6e', '#7a6a52'] : kind === 'wood' ? ['#9a7650', '#6e5236'] : ['#9a9590', '#77726c'];
    const n2 = kind === 'metal' ? 3 : 7;
    for (let i = 0; i < n2; i++) this.particles.add({ p, v: out(rnd(0.5, 2), 1.2), life: rnd(0.4, 1), size: [0.08, kind === 'dirt' ? 0.6 : 0.4], color: dust as [string, string], alpha: [0.6, 0], gravity: kind === 'wood' ? 6 : 0.5, drag: 0.25 });
    this.decals.add(p, n, kind === 'dirt' ? 0.18 : 0.09, kind === 'wood' ? '#2a1f16' : '#1a1918');
  }

  /** Before it blows: a hiss of gas (first hit), then a stronger one with sparks (second). */
  leak(p: Vec3, n: number): void {
    const strong = n >= 2;
    this.particles.emit(strong ? 6 : 3, strong ? 40 : 18, () =>
      this.particles.add({ p: { x: p.x + rnd(-0.1, 0.1), y: p.y, z: p.z + rnd(-0.1, 0.1) }, v: spray(1.2, 1, 2.5), life: rnd(0.5, 1), size: [0.1, 0.6], color: ['#eeeeea', '#c9c7c0'], alpha: [0.5, 0], drag: 0.4 }),
    );
    if (strong) for (let i = 0; i < 10; i++) this.particles.add({ p, v: spray(3, 1, 4), life: 0.3, size: [0.05, 0.02], color: ['#fff2b0', '#ff8a30'], alpha: [1, 0], gravity: 9.8, glow: true });
  }

  /** An explosion: flash, fireball, debris, a shock ring, a scorch mark and a smoke column for 15 s. */
  explosion(p: Vec3, r: number): void {
    const big = r / 6;
    this.particles.add({ p, v: { x: 0, y: 0, z: 0 }, life: 0.12, size: [r * 1.4, r * 2], color: ['#fffbe8', '#ffd890'], alpha: [1, 0], glow: true });
    for (let i = 0; i < 28 * big; i++) this.particles.add({ p: { x: p.x + rnd(-0.5, 0.5), y: p.y + rnd(0, 0.6), z: p.z + rnd(-0.5, 0.5) }, v: spray(5 * big, 1, 7 * big), life: rnd(0.4, 0.9), size: [r * 0.25, r * 0.55], color: ['#ffcf6a', '#c2361a'], alpha: [0.95, 0], drag: 0.08, gravity: -1, glow: true });
    for (let i = 0; i < 24 * big; i++) this.particles.add({ p, v: spray(9 * big, 4, 12 * big), life: rnd(1, 2), size: [0.12, 0.1], color: ['#2c2622', '#1a1613'], alpha: [1, 0.8], gravity: 9.8, drag: 0.7 });
    for (let i = 0; i < 16 * big; i++) this.particles.add({ p, v: spray(4 * big, 0.5, 4), life: rnd(1.5, 3), size: [r * 0.3, r * 0.9], color: ['#4b4440', '#6d6863'], alpha: [0.7, 0], drag: 0.3 });
    const ring = new THREE.Mesh(this.ringGeo, this.ringMat.clone());
    ring.position.set(p.x, 0.15, p.z);
    this.scene.add(ring);
    this.rings.push({ mesh: ring, age: 0, r });
    this.decals.add({ x: p.x, y: 0, z: p.z }, { x: 0, y: 1, z: 0 }, r * 0.9, '#0d0b0a');
    // a smoke column that thins out over 15 s, a landmark for a while
    const until = performance.now() + 15000;
    this.particles.emit(15, 6 * big, () => {
      const k = Math.max(0.2, (until - performance.now()) / 15000);
      this.particles.add({ p: { x: p.x + rnd(-0.6, 0.6), y: p.y + 0.5, z: p.z + rnd(-0.6, 0.6) }, v: { x: rnd(-0.3, 0.3) + 0.4, y: rnd(2, 3.5), z: rnd(-0.3, 0.3) }, life: rnd(5, 8), size: [r * 0.3, r * 1.4], color: ['#3a3532', '#77726d'], alpha: [0.55 * k, 0], drag: 0.9 });
    });
  }

  /** A fire on the ground (left by an explosion): flames and black smoke for `seconds`. */
  fire(p: Vec3, r: number, seconds: number): void {
    this.particles.emit(seconds, 28 * Math.min(2, r / 3), () => {
      const a = Math.random() * Math.PI * 2;
      const d = Math.sqrt(Math.random()) * r * 0.8;
      this.particles.add({ p: { x: p.x + Math.cos(a) * d, y: p.y + 0.1, z: p.z + Math.sin(a) * d }, v: { x: rnd(-0.2, 0.2), y: rnd(1.2, 2.4), z: rnd(-0.2, 0.2) }, life: rnd(0.4, 0.8), size: [0.5, 0.15], color: ['#ffc45a', '#d2401a'], alpha: [0.9, 0], glow: true });
    });
    this.particles.emit(seconds, 6, () => this.particles.add({ p: { x: p.x + rnd(-r, r) * 0.5, y: p.y + 1, z: p.z + rnd(-r, r) * 0.5 }, v: { x: 0.3, y: rnd(1.5, 2.5), z: 0 }, life: rnd(3, 5), size: [0.8, 3], color: ['#1d1a19', '#4a4643'], alpha: [0.6, 0], drag: 0.9 }));
  }

  /** Dust thrown up where someone lands from an air drop. */
  landing(p: Vec3): void {
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      this.particles.add({ p: { x: p.x, y: p.y + 0.1, z: p.z }, v: { x: Math.cos(a) * rnd(2, 4), y: rnd(0.2, 0.8), z: Math.sin(a) * rnd(2, 4) }, life: rnd(0.8, 1.5), size: [0.3, 1.2], color: ['#b3aa98', '#8f8778'], alpha: [0.5, 0], drag: 0.15 });
    }
  }

  /** Ambient: specks of dust drifting around the viewer, and the chimney's smoke. */
  ambient(): void {
    this.particles.emit(1e9, 6, () =>
      this.particles.add({ p: { x: this.at.x + rnd(-12, 12), y: this.at.y + rnd(-1, 4), z: this.at.z + rnd(-12, 12) }, v: { x: rnd(0.1, 0.4), y: rnd(-0.05, 0.08), z: rnd(-0.1, 0.2) }, life: rnd(4, 8), size: [0.02, 0.03], color: ['#e8e2d4', '#e8e2d4'], alpha: [0.5, 0], drag: 1 }),
    );
    this.particles.emit(1e9, 2.5, () => this.particles.add({ p: { x: 53 + rnd(-0.8, 0.8), y: 25.5, z: 58 + rnd(-0.8, 0.8) }, v: { x: rnd(0.6, 1.2), y: rnd(1.5, 2.2), z: rnd(-0.2, 0.3) }, life: rnd(8, 12), size: [1.5, 7], color: ['#5d5853', '#9b968f'], alpha: [0.45, 0], drag: 0.95 }));
  }

  /** Keeps the floating dust round the viewer (call with the camera position). */
  follow(at: Vec3): void {
    this.at = at;
  }
  private at: Vec3 = { x: 0, y: 0, z: 0 };

  update(dt: number, camera: THREE.PerspectiveCamera, heightPx: number): void {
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
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i]!;
      r.age += dt;
      const k = r.age / 0.35;
      r.mesh.scale.setScalar(0.5 + k * r.r * 1.3);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.8 * (1 - k));
      if (k >= 1) {
        r.mesh.removeFromParent();
        this.rings.splice(i, 1);
      }
    }
    this.particles.setView(camera, heightPx);
    this.particles.update(dt);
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
