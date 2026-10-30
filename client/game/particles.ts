// Particles (企劃 八): soft round points simulated on the CPU and drawn in two batches, one glowing
// (additive: fire, sparks, flashes) and one ordinary (smoke, dust, blood, debris). Each batch is one
// draw call whatever the count. Emitters keep spawning over time (fires, smoke columns, leaks).

import * as THREE from 'three';
import type { Vec3 } from '../../shared/map/geom';

export interface Spawn {
  p: Vec3;
  v: Vec3;
  life: number;
  size: [number, number];
  color: [string, string];
  alpha: [number, number];
  gravity?: number;
  /** Fraction of speed kept per second. */
  drag?: number;
  glow?: boolean;
}

const VERT = /* glsl */ `
attribute float size;
attribute float alpha;
attribute vec3 tint;
uniform float scale;
varying float vAlpha;
varying vec3 vTint;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = size * scale / max(0.05, -mv.z);
  vAlpha = alpha;
  vTint = tint;
}`;

const FRAG = /* glsl */ `
varying float vAlpha;
varying vec3 vTint;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  float a = smoothstep(1.0, 0.2, d) * vAlpha;
  if (a < 0.01) discard;
  gl_FragColor = vec4(vTint, a);
}`;

class Pool {
  readonly points: THREE.Points;
  private readonly pos: Float32Array;
  private readonly tint: Float32Array;
  private readonly size: Float32Array;
  private readonly alpha: Float32Array;
  // per particle state
  private readonly vel: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly sz: Float32Array; // from, to
  private readonly al: Float32Array; // from, to
  private readonly col: Float32Array; // from rgb, to rgb
  private readonly grav: Float32Array;
  private readonly drag: Float32Array;
  private n = 0;
  readonly mat: THREE.ShaderMaterial;

  constructor(
    private readonly max: number,
    glow: boolean,
  ) {
    this.pos = new Float32Array(max * 3);
    this.tint = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.age = new Float32Array(max);
    this.life = new Float32Array(max);
    this.sz = new Float32Array(max * 2);
    this.al = new Float32Array(max * 2);
    this.col = new Float32Array(max * 6);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('tint', new THREE.BufferAttribute(this.tint, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { scale: { value: 500 } },
      transparent: true,
      depthWrite: false,
      blending: glow ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = glow ? 2 : 1;
  }

  add(s: Spawn): void {
    if (this.n >= this.max) return; // full: drop it (oldest effects are about to end anyway)
    const i = this.n++;
    this.pos.set([s.p.x, s.p.y, s.p.z], i * 3);
    this.vel.set([s.v.x, s.v.y, s.v.z], i * 3);
    this.age[i] = 0;
    this.life[i] = s.life;
    this.sz.set(s.size, i * 2);
    this.al.set(s.alpha, i * 2);
    const a = new THREE.Color(s.color[0]);
    const b = new THREE.Color(s.color[1]);
    this.col.set([a.r, a.g, a.b, b.r, b.g, b.b], i * 6);
    this.grav[i] = s.gravity ?? 0;
    this.drag[i] = s.drag ?? 1;
  }

  update(dt: number): void {
    let i = 0;
    while (i < this.n) {
      this.age[i]! += dt;
      if (this.age[i]! >= this.life[i]!) {
        this.moveLast(i);
        continue;
      }
      const k = this.age[i]! / this.life[i]!;
      const d = Math.pow(this.drag[i]!, dt);
      this.vel[i * 3]! *= d;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1]! * d - this.grav[i]! * dt;
      this.vel[i * 3 + 2]! *= d;
      this.pos[i * 3]! += this.vel[i * 3]! * dt;
      this.pos[i * 3 + 1]! += this.vel[i * 3 + 1]! * dt;
      this.pos[i * 3 + 2]! += this.vel[i * 3 + 2]! * dt;
      this.size[i] = this.sz[i * 2]! + (this.sz[i * 2 + 1]! - this.sz[i * 2]!) * k;
      this.alpha[i] = this.al[i * 2]! + (this.al[i * 2 + 1]! - this.al[i * 2]!) * k;
      for (let c = 0; c < 3; c++) this.tint[i * 3 + c] = this.col[i * 6 + c]! + (this.col[i * 6 + 3 + c]! - this.col[i * 6 + c]!) * k;
      i++;
    }
    const g = this.points.geometry;
    g.setDrawRange(0, this.n);
    for (const name of ['position', 'tint', 'size', 'alpha']) (g.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
  }

  /** Removes particle i by moving the last one into its place. */
  private moveLast(i: number): void {
    const j = --this.n;
    if (i === j) return;
    const copy = (a: Float32Array, w: number) => a.copyWithin(i * w, j * w, j * w + w);
    copy(this.pos, 3);
    copy(this.vel, 3);
    copy(this.tint, 3);
    copy(this.size, 1);
    copy(this.alpha, 1);
    copy(this.age, 1);
    copy(this.life, 1);
    copy(this.sz, 2);
    copy(this.al, 2);
    copy(this.col, 6);
    copy(this.grav, 1);
    copy(this.drag, 1);
  }

  get count(): number {
    return this.n;
  }
}

interface Emitter {
  until: number;
  rate: number;
  acc: number;
  spawn: () => void;
}

export class Particles {
  private readonly glow = new Pool(1500, true);
  private readonly soft = new Pool(2500, false);
  private emitters: Emitter[] = [];
  private t = 0;

  constructor(scene: THREE.Scene) {
    scene.add(this.glow.points, this.soft.points);
  }

  add(s: Spawn): void {
    (s.glow ? this.glow : this.soft).add(s);
  }

  /** Calls `spawn` `rate` times a second for `seconds`. */
  emit(seconds: number, rate: number, spawn: () => void): void {
    this.emitters.push({ until: this.t + seconds, rate, acc: 0, spawn });
  }

  /** Point size scale for this camera and canvas height (sizes are in metres). */
  setView(camera: THREE.PerspectiveCamera, heightPx: number): void {
    const scale = heightPx / (2 * Math.tan((camera.fov * Math.PI) / 360));
    this.glow.mat.uniforms.scale!.value = scale;
    this.soft.mat.uniforms.scale!.value = scale;
  }

  update(dt: number): void {
    this.t += dt;
    for (const e of this.emitters) {
      e.acc += e.rate * dt;
      while (e.acc >= 1) {
        e.acc -= 1;
        e.spawn();
      }
    }
    this.emitters = this.emitters.filter((e) => e.until > this.t);
    this.glow.update(dt);
    this.soft.update(dt);
  }

  get count(): number {
    return this.glow.count + this.soft.count;
  }
}

/** A random number in [a, b). */
export const rnd = (a: number, b: number) => a + Math.random() * (b - a);
/** A random direction-ish vector: x and z in ±h, y in [y0, y1). */
export const spray = (h: number, y0: number, y1: number): Vec3 => ({ x: rnd(-h, h), y: rnd(y0, y1), z: rnd(-h, h) });
