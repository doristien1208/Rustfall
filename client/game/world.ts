// Draws the map from shared/map/layout.ts with the M2 assets. Every static shape becomes textured
// geometry with world-space UVs (so a texture keeps its real size on any wall), merged into one mesh
// per surface material and tinted per shape with vertex colours (darker inside the buildings one can
// enter: the sky light does not reach in there); windows, tree canopies and props are instanced, props
// with three levels of detail (企劃 十). Lit by the sky HDRI and a sun whose shadow box follows the
// camera. Used by the game and the map viewer.

import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import * as THREE from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { bottom, subtract, type Rect, type Shape } from '../../shared/map/geom';
import { LIGHT_PROPS } from '../../shared/map/items';
import { HOLES, INTERIORS, LADDERS, MAP_HALF, PROPS, SHAPES, ZONES } from '../../shared/map/layout';
import type { Assets } from './assets';
import type { Preset } from './quality';

export const SKY = '#b9c1c4';
const LIGHT_MODELS = new Set(LIGHT_PROPS.map((p) => p.model));
const SUN_DIR = new THREE.Vector3(-0.45, 0.8, -0.38).normalize();

export interface World {
  /** Meshes a click or a ray can land on. */
  pickable: THREE.Object3D[];
  sun: THREE.DirectionalLight;
  /** Moves the sun's shadow box with the camera. */
  update(at: THREE.Vector3): void;
  /** Switches shadows on or off (automatic quality). */
  setShadows(on: boolean): void;
  /** Blackens a placed prop (an explosive that blew up: its burnt shell stays). */
  charProp(placement: number): void;
  /** Puts a light prop (by its LIGHT_PROPS id) where the server's physics has it: box centre and turn. */
  moveProp(id: number, centre: THREE.Vector3, turn: THREE.Quaternion): void;
  stats: { windows: number; props: number; trees: number };
}

export interface WorldOptions {
  preset: Preset;
  fogNear?: number;
  fogFar?: number;
  /** Called with 0..1 while textures and models load. */
  onProgress?: (done: number) => void;
}

// ---- Geometry with world-space UVs --------------------------------------------------------------

/** Growing vertex and index arrays for one material; `tint` colours the vertices added next. */
class Builder {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];
  readonly idx: number[] = [];
  private c = new THREE.Color(1, 1, 1);

  constructor(readonly tile: number) {}

  tint(hex: string): this {
    this.c.set(hex);
    return this;
  }

  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u / this.tile, v / this.tile);
    // (ceilings, facing down, get little light anyway: darker still they read as holes)
    const k = ny < -0.5 ? 1 : shadeAt(x, y, z);
    this.col.push(this.c.r * k, this.c.g * k, this.c.b * k);
    return this.pos.length / 3 - 1;
  }

  /** A flat quad; corners counter-clockwise seen from the front, UVs projected on the face's plane. */
  quad(c: number[], nx: number, ny: number, nz: number): void {
    const i = this.pos.length / 3;
    for (let k = 0; k < 4; k++) {
      const [x, y, z] = [c[k * 3]!, c[k * 3 + 1]!, c[k * 3 + 2]!];
      // u runs along the face (left to right seen from outside), v up (or north on flat faces)
      const u = ny !== 0 ? x : nx !== 0 ? -nx * z : nz * x;
      const v = ny !== 0 ? -ny * z : y;
      this.vert(x, y, z, nx, ny, nz, u, v);
    }
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, faces = { top: true, bottom: true }): void {
    this.quad([x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1], 1, 0, 0);
    this.quad([x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0], -1, 0, 0);
    this.quad([x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1], 0, 0, 1);
    this.quad([x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0], 0, 0, -1);
    if (faces.top) this.quad([x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0], 0, 1, 0);
    if (faces.bottom) this.quad([x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1], 0, -1, 0);
  }

  cylinder(cx: number, cz: number, r: number, y0: number, y1: number, withBottom: boolean): void {
    const n = Math.max(8, Math.min(48, Math.round(r * 7)));
    const base = this.pos.length / 3;
    for (let k = 0; k <= n; k++) {
      const a = (k / n) * Math.PI * 2;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      const u = -a * r;
      this.vert(cx + c * r, y0, cz + s * r, c, 0, s, u, y0);
      this.vert(cx + c * r, y1, cz + s * r, c, 0, s, u, y1);
    }
    for (let k = 0; k < n; k++) {
      const [a0, a1, b0, b1] = [base + k * 2, base + k * 2 + 1, base + k * 2 + 2, base + k * 2 + 3];
      this.idx.push(b0, a0, a1, b0, a1, b1);
    }
    const cap = (y: number, up: number) => {
      const centre = this.vert(cx, y, cz, 0, up, 0, cx, -up * cz);
      const ring = this.pos.length / 3;
      for (let k = 0; k <= n; k++) {
        const a = (k / n) * Math.PI * 2;
        const [x, z] = [cx + Math.cos(a) * r, cz + Math.sin(a) * r];
        this.vert(x, y, z, 0, up, 0, x, -up * z);
      }
      for (let k = 0; k < n; k++) {
        if (up > 0) this.idx.push(centre, ring + k + 1, ring + k);
        else this.idx.push(centre, ring + k, ring + k + 1);
      }
    };
    cap(y1, 1);
    if (withBottom) cap(y0, -1);
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/**
 * How bright a surface inside a roofed building one can enter is drawn, against one outside. With
 * shadows the roof already keeps the sun out; without them (low quality) this is all that does.
 */
const INDOORS = 0.75;

/** Brightness factor at a point: INDOORS inside the outer walls and under the roof, else 1. */
function shadeAt(x: number, y: number, z: number): number {
  const e = 1e-3;
  for (const r of INTERIORS) {
    if (r.roof === 0 || y > r.roof - 0.05) continue;
    if (x > r.x0 + r.t - e && x < r.x1 - r.t + e && z > r.z0 + r.t - e && z < r.z1 - r.t + e) return INDOORS;
  }
  return 1;
}

/** Stable small number from an id (picks a building's look). */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const PLASTER = ['#ddd5c6', '#cbc1b0', '#c3c6c2', '#d8c8b0', '#bdb6aa', '#d3cdbf'];

/** Surface material and tint of a shape; null when the shape is drawn some other way. */
export function look(s: Shape): [string, string] | null {
  if (s.hidden || s.kind === 'canopy' || s.kind === 'trunk') return null;
  const h = hash(s.id);
  if (s.mat) return [s.mat, s.tint ?? (s.kind === 'wall' ? '#bdb8ae' : '#ffffff')];
  switch (s.kind) {
    case 'building':
    case 'room':
      return h % 3 === 0 ? ['brick', '#ffffff'] : ['plaster', PLASTER[h % PLASTER.length]!];
    case 'lookout':
      if (s.shape === 'cyl') return s.id === 'cooling-tower' ? ['concrete', '#cfcbc2'] : ['rustmetal', '#ffffff'];
      return s.id === 'hotel' ? ['plaster', '#cbc1b0'] : ['concrete', '#ffffff'];
    case 'parapet':
      return ['concrete', '#e2ded6'];
    case 'access':
      return s.id === 'furnace-stairs' ? ['concrete', '#c8c4bb'] : ['rustmetal', '#ffffff'];
    case 'hall':
      return ['corrugated', '#bab4a6'];
    case 'wall':
      return s.id === 'south-fence' || s.id === 'city-north-fence' ? ['rustmetal', '#a49c90'] : ['concrete', '#bdb8ae'];
    case 'wagon':
      return ['corrugated', ['#d08a68', '#b89a80', '#9aaab0'][h % 3]!];
    case 'container':
      return ['corrugated', ['#a8512f', '#43698a', '#5a7a4c', '#8e877b'][h % 4]!];
    case 'barrier':
      return ['concrete', '#e8e4da'];
    case 'rubble':
      return ['gravel', '#b3ada2'];
    case 'tank':
      return ['rustmetal', '#e2dccb'];
    case 'column':
      return ['concrete', '#b4b0a8'];
    default:
      return ['concrete', '#ffffff'];
  }
}

// ---- Ground ---------------------------------------------------------------------------------------

const H = MAP_HALF;

/** Ground surfaces; a later one covers an earlier one where they overlap. */
const GROUND: { r: Rect; mat: string; tint: string }[] = [
  { r: [-H, -H, ZONES.cityEastX, H], mat: 'concrete', tint: '#cdc8be' }, // city pavement
  { r: [ZONES.cityEastX, -H, ZONES.factoryWestX, H], mat: 'gravel', tint: '#c9c3b6' }, // rail yard
  { r: [ZONES.factoryWestX, -H, H, H], mat: 'concrete', tint: '#aaa69d' }, // factory yard
  { r: [-117, -29, ZONES.cityEastX, -18], mat: 'asphalt', tint: '#ffffff' }, // the avenue
  { r: [-91, -66, -85, 16], mat: 'asphalt', tint: '#ffffff' }, // side streets
  { r: [-67, -66, -61, 16], mat: 'asphalt', tint: '#ffffff' },
  { r: [-43, -66, -37, 16], mat: 'asphalt', tint: '#ffffff' },
  { r: [-112, 70, -38, 102], mat: 'asphalt', tint: '#d8d4cc' }, // car park
  { r: [-92, 18, -62, 50], mat: 'grass', tint: '#c4c8a8' }, // park
  { r: [24, -47, 108, 21], mat: 'concrete', tint: '#d6d2c8' }, // hall floor
  { r: [-H, ZONES.forestNorthZ, H, H], mat: 'grass', tint: '#a3a88c' }, // forest floor
  // the ground floors of the buildings one can enter, inside their walls
  ...INTERIORS.map((b) => ({ r: [b.x0 + b.t, b.z0 + b.t, b.x1 - b.t, b.z1 - b.t] as Rect, mat: b.floor.mat, tint: b.floor.tint ?? '#ffffff' })),
];

/** The ground's surface material at (x, z) (the last patch that covers it). */
export function groundAt(x: number, z: number): string {
  let m = 'concrete';
  for (const g of GROUND) if (x >= g.r[0] && x <= g.r[2] && z >= g.r[1] && z <= g.r[3]) m = g.mat;
  return m;
}

function groundPieces(): { r: Rect; mat: string; tint: string }[] {
  const holes: Rect[] = HOLES.map((h) => [h.x0, h.z0, h.x1, h.z1]);
  const out: { r: Rect; mat: string; tint: string }[] = [];
  GROUND.forEach((g, i) => {
    let pieces: Rect[] = [g.r];
    for (const cut of [...GROUND.slice(i + 1).map((o) => o.r), ...holes]) pieces = pieces.flatMap((p) => subtract(p, cut));
    for (const r of pieces) out.push({ r, mat: g.mat, tint: g.tint });
  });
  return out;
}

// ---- Trees ------------------------------------------------------------------------------------------

/** Leaf cards (fern texture, alpha-tested) in an egg shape 2 × 2.3 units, normals pointing outward. */
function canopyCards(): THREE.BufferGeometry {
  const rand = mulberry(7);
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const centre = new THREE.Vector3(0, 1.15, 0);
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  for (let k = 0; k < 64; k++) {
    // a point inside the egg, biased outward so the outline reads leafy
    const a = rand() * Math.PI * 2;
    const rr = 0.35 + 0.55 * Math.sqrt(rand());
    const y = 0.25 + rand() * 1.85;
    const bulge = Math.sin((y / 2.3) * Math.PI) * 1.1;
    const c = new THREE.Vector3(Math.cos(a) * rr * bulge, y, Math.sin(a) * rr * bulge);
    q.setFromEuler(e.set((rand() - 0.5) * 2.6, rand() * Math.PI, (rand() - 0.5) * 2.6));
    const size = 0.36 + rand() * 0.2;
    const i = pos.length / 3;
    for (const [dx, dy, u, w] of [[-1, -1, 0, 0], [1, -1, 1, 0], [1, 1, 1, 1], [-1, 1, 0, 1]] as const) {
      v.set(dx * size, dy * size, 0).applyQuaternion(q).add(c);
      pos.push(v.x, v.y, v.z);
      const n = v.clone().sub(centre).normalize();
      nor.push(n.x, n.y, n.z);
      uv.push(u, w);
    }
    idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- The world ----------------------------------------------------------------------------------------

export async function buildWorld(scene: THREE.Scene, renderer: THREE.WebGLRenderer, assets: Assets, opts: WorldOptions): Promise<World> {
  const preset = opts.preset;
  scene.background = new THREE.Color(SKY);
  scene.fog = new THREE.Fog(SKY, opts.fogNear ?? 260, opts.fogFar ?? 520);
  scene.add(new THREE.HemisphereLight('#dfe6ea', '#5f584c', 0.5));
  const sun = new THREE.DirectionalLight('#fff1dc', 3);
  sun.castShadow = preset.shadows;
  sun.shadow.mapSize.set(preset.shadowSize, preset.shadowSize);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  const R = preset.shadowRange;
  Object.assign(sun.shadow.camera, { left: -R, right: R, top: R, bottom: -R, near: 1, far: 500 });
  scene.add(sun, sun.target);

  // work list for the loading bar
  let done = 0;
  let total = 1;
  const tick = <T>(p: Promise<T>): Promise<T> => {
    total++;
    return p.then((v) => {
      opts.onProgress?.(++done / total);
      return v;
    });
  };

  // sky light: the HDRI as environment (ambient light and reflections), not as the background
  const envReady = tick(new HDRLoader().loadAsync(assets.url('res/sky/abandoned_slipway_2k.hdr'))).then((hdr) => {
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromEquirectangular(hdr).texture;
    scene.environmentIntensity = 1;
    hdr.dispose();
    pmrem.dispose();
  });

  // static geometry, one builder per surface material
  const builders = new Map<string, Builder>();
  const builder = (mat: string): Builder => {
    let b = builders.get(mat);
    if (!b) {
      b = new Builder(assets.manifest.materials[mat]?.tile ?? 2);
      builders.set(mat, b);
    }
    return b;
  };

  for (const s of SHAPES) {
    const l = look(s);
    if (!l) continue;
    const b = builder(l[0]).tint(l[1]);
    const y0 = bottom(s);
    const y1 = y0 + s.h;
    const elevated = y0 > 0.01;
    // the tunnel roof's top is the ground itself, drawn below
    const top = !(s.kind === 'slab' && Math.abs(y1) < 1e-3);
    if (s.shape === 'box') b.box(s.x - s.w / 2, y0, s.z - s.d / 2, s.x + s.w / 2, y1, s.z + s.d / 2, { top, bottom: elevated });
    else b.cylinder(s.x, s.z, s.r, y0, y1, elevated);
  }

  // ground: the map's surfaces, open over the stairwells, and plain land round the outside
  for (const g of groundPieces()) {
    const [x0, z0, x1, z1] = g.r;
    builder(g.mat).tint(g.tint).quad([x0, 0, z1, x1, 0, z1, x1, 0, z0, x0, 0, z0], 0, 1, 0);
  }
  const outer: Rect[] = subtract([-900, -900, 900, 900], [-H, -H, H, H]).flatMap((r) => subtract(r, [-900, -900, -H, 900]));
  for (const [x0, z0, x1, z1] of outer) builder('grass').tint('#8e927c').quad([x0, -0.02, z1, x1, -0.02, z1, x1, -0.02, z0, x0, -0.02, z0], 0, 1, 0);
  // the sea beyond the sea wall
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(780, 1800).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#46565c', roughness: 0.18, metalness: 0 }));
  sea.position.set(-H - 390, -1.2, 0);
  scene.add(sea);

  // rail tracks through the yard: rails and sleepers
  for (const tx of [-7, 0, 7]) {
    const z0 = -H + 1;
    const z1 = ZONES.forestNorthZ;
    for (const side of [-0.72, 0.72]) builder('rustmetal').tint('#8d8a84').box(tx + side - 0.04, 0, z0, tx + side + 0.04, 0.17, z1, { top: true, bottom: false });
    const sl = builder('planks').tint('#7a6a5a');
    for (let z = z0 + 0.4; z < z1 - 0.3; z += 0.65) sl.box(tx - 1.3, 0, z - 0.12, tx + 1.3, 0.1, z + 0.12, { top: true, bottom: false });
  }

  // ladders: two rails and rungs
  for (const l of LADDERS) {
    const b = builder('rustmetal').tint('#c0a060');
    const [ox, oz] = [l.x + l.nx * 0.1, l.z + l.nz * 0.1];
    const [ax, az] = [-l.nz, l.nx]; // along the face
    const bar = (cx: number, cz: number, y0: number, y1: number, sx: number, sz: number) => b.box(cx - sx, y0, cz - sz, cx + sx, y1, cz + sz);
    for (const side of [-1, 1]) bar(ox + (ax * side * l.width) / 2, oz + (az * side * l.width) / 2, 0, l.top + 1, 0.03, 0.03);
    for (let y = 0.3; y < l.top + 0.5; y += 0.35) bar(ox, oz, y, y + 0.04, Math.abs(ax) * (l.width / 2) + 0.02, Math.abs(az) * (l.width / 2) + 0.02);
  }

  // tree trunks (bark: dark rusty metal reads well enough at this size)
  const canopies = SHAPES.filter((s) => s.kind === 'canopy');
  for (const s of SHAPES) if (s.kind === 'trunk' && s.shape === 'cyl') builder('rustmetal').tint('#8a7462').cylinder(s.x, s.z, s.r, 0, s.h, false);

  const pickable: THREE.Object3D[] = [];
  const meshes = [...builders.entries()].map(async ([name, b]) => {
    const { mat } = await tick(assets.surface(name));
    const m = mat.clone();
    m.vertexColors = true;
    const mesh = new THREE.Mesh(b.geometry(), m);
    mesh.name = `static:${name}`;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    scene.add(mesh);
    pickable.push(mesh);
  });

  // windows on every building face: dark glass, some panes black (broken)
  const windows: THREE.Matrix4[] = [];
  {
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    for (const s of SHAPES) {
      if (s.shape !== 'box' || !(s.kind === 'building' || (s.kind === 'lookout' && s.h > 20)) || s.h < 5) continue;
      const faces: [number, number, number, number, number][] = [
        // centre x, centre z, normal x, normal z, length
        [s.x + s.w / 2, s.z, 1, 0, s.d],
        [s.x - s.w / 2, s.z, -1, 0, s.d],
        [s.x, s.z + s.d / 2, 0, 1, s.w],
        [s.x, s.z - s.d / 2, 0, -1, s.w],
      ];
      for (const [cx, cz, nx, nz, len] of faces) {
        const n = Math.floor((len - 1.5) / 3.2);
        if (n < 1) continue;
        q.setFromAxisAngle(up, Math.atan2(nx, nz));
        for (let y = 1.3; y + 1.7 < s.h - 0.5; y += 3) {
          for (let k = 0; k < n; k++) {
            const t = (k - (n - 1) / 2) * 3.2;
            const p = new THREE.Vector3(cx + nx * 0.03 - nz * t, y + 0.85, cz + nz * 0.03 + nx * t);
            windows.push(new THREE.Matrix4().compose(p, q, one));
          }
        }
      }
    }
  }
  const glass = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.12, metalness: 0.2, envMapIntensity: 1.4 });
  const windowMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1.3, 1.7), glass, windows.length);
  {
    const rand = mulberry(11);
    const c = new THREE.Color();
    windows.forEach((w, i) => {
      windowMesh.setMatrixAt(i, w);
      const r = rand();
      windowMesh.setColorAt(i, c.set(r < 0.18 ? '#0b0c0d' : r < 0.3 ? '#4a4038' : '#2a3236'));
    });
    windowMesh.receiveShadow = true;
    windowMesh.computeBoundingSphere();
    scene.add(windowMesh);
  }

  // tree canopies: fern leaf cards round a dark core, one instanced mesh each
  const treeReady = (async () => {
    const fern = assets.manifest.models['fern_02_0']!;
    const leaf = (await tick(assets.material('tree-leaves', Object.values(fern.materials)[0]!, { alpha: true }))).clone();
    leaf.color.set('#b4c290');
    const core = (await tick(assets.surface('grass'))).mat.clone();
    core.color.set('#5d6c3e');
    const cards = new THREE.InstancedMesh(canopyCards(), leaf, canopies.length);
    const inner = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.62, 1).scale(1, 1.25, 1).translate(0, 1.15, 0), core, canopies.length);
    const rand = mulberry(3);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    canopies.forEach((s, i) => {
      if (s.shape !== 'cyl') return;
      const r = s.r / 1.1;
      q.setFromAxisAngle(up, rand() * Math.PI * 2);
      m.compose(new THREE.Vector3(s.x, bottom(s) - 0.3 * r, s.z), q, new THREE.Vector3(r, (s.h / 2.3) * 1.05, r));
      cards.setMatrixAt(i, m);
      inner.setMatrixAt(i, m);
    });
    for (const mesh of [cards, inner]) {
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      scene.add(mesh);
    }
  })();

  // props: one InstancedMesh2 per model, three levels of detail, low-detail shadows
  const byModel = new Map<string, (typeof PROPS)[number][]>();
  for (const p of PROPS) byModel.set(p.model, [...(byModel.get(p.model) ?? []), p]);
  // which mesh and instance draws each placement (by its index in PROPS)
  const instanceOf = new Map<number, { mesh: InstancedMesh2; id: number }>();
  const propsReady = [...byModel.entries()].map(async ([model, list]) => {
    const [l0, l1, l2] = await Promise.all([0, 1, 2].map((lod) => tick(assets.prop(model, lod))));
    const mesh = new InstancedMesh2(l0!.geometry, l0!.materials, { capacity: list.length });
    mesh.addLOD(l1!.geometry, l1!.materials, preset.lod[0]);
    mesh.addLOD(l2!.geometry, l2!.materials, preset.lod[1]);
    mesh.addShadowLOD(l2!.geometry);
    const up = new THREE.Vector3(0, 1, 0);
    mesh.addInstances(list.length, (o, i) => {
      const p = list[i]!;
      o.position.set(p.x, p.y, p.z);
      o.quaternion.setFromAxisAngle(up, p.rot);
      o.scale.setScalar(p.scale);
    });
    // light props move, so they keep plain per-instance culling instead of a BVH built once
    if (!LIGHT_MODELS.has(model)) mesh.computeBVH();
    list.forEach((p, id) => instanceOf.set(PROPS.indexOf(p), { mesh, id }));
    mesh.castShadow = !assets.manifest.models[model]!.alpha || model.startsWith('shrub');
    mesh.receiveShadow = true;
    mesh.name = `prop:${model}`;
    scene.add(mesh);
  });

  await Promise.all([envReady, treeReady, ...meshes, ...propsReady]);
  opts.onProgress?.(1);

  const texel = (2 * R) / preset.shadowSize;
  const snap = (v: number) => Math.round(v / texel) * texel;
  return {
    pickable,
    sun,
    update(at) {
      sun.target.position.set(snap(at.x), 0, snap(at.z));
      sun.position.copy(sun.target.position).addScaledVector(SUN_DIR, 250);
      sun.target.updateMatrixWorld();
    },
    setShadows(on) {
      sun.castShadow = on;
    },
    charProp(placement) {
      const at = instanceOf.get(placement);
      at?.mesh.setColorAt(at.id, new THREE.Color('#1c1814'));
    },
    moveProp(id, centre, turn) {
      const lp = LIGHT_PROPS[id];
      const at = lp && instanceOf.get(lp.placement);
      if (!lp || !at) return;
      // the model's origin is its bottom: half its height down from the box's centre, in its own frame
      const down = new THREE.Vector3(0, -lp.half[1], 0).applyQuaternion(turn);
      const scale = PROPS[lp.placement]!.scale;
      at.mesh.setMatrixAt(at.id, new THREE.Matrix4().compose(centre.clone().add(down), turn, new THREE.Vector3(scale, scale, scale)));
    },
    stats: { windows: windows.length, props: PROPS.length, trees: canopies.length },
  };
}
