// Loads what `npm run assets` built into client/public/res/: KTX2 textures (kept compressed on the
// GPU), meshopt-compressed GLB geometry, characters and weapons. Every material is made once and
// shared, so instanced copies cost no extra texture memory.

import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface ModelEntry {
  lods: string[];
  tris: number[];
  materials: Record<string, string[]>;
  bounds: { min: number[]; max: number[] };
  alpha: boolean;
}

export interface AnimatedEntry {
  glb: string;
  materials: Record<string, string[]>;
  clips: string[];
}

export interface Manifest {
  materials: Record<string, { tile: number; files: string[] }>;
  models: Record<string, ModelEntry>;
  characters: Record<string, AnimatedEntry>;
  weapons: Record<string, AnimatedEntry>;
  /** Sound name → its variants. */
  sounds?: Record<string, string[]>;
  files: Record<string, string>;
}

const BASE = new URL('.', location.href);

export class Assets {
  manifest!: Manifest;
  readonly ktx2 = new KTX2Loader();
  readonly gltf = new GLTFLoader();
  private textures = new Map<string, Promise<THREE.Texture>>();
  private materials = new Map<string, THREE.MeshStandardMaterial>();
  private glbs = new Map<string, Promise<GLTF>>();

  constructor(renderer: THREE.WebGLRenderer) {
    this.ktx2.setTranscoderPath(new URL('res/basis/', BASE).href).detectSupport(renderer);
    this.gltf.setMeshoptDecoder(MeshoptDecoder);
    this.gltf.setKTX2Loader(this.ktx2);
  }

  async init(): Promise<void> {
    this.manifest = (await (await fetch(new URL('res/manifest.json', BASE), { cache: 'no-cache' })).json()) as Manifest;
  }

  /** Bytes of res/ files fetched so far (Resource Timing), for the 60 MB first-load budget (企劃 十一). */
  bytes(): number {
    let n = 0;
    for (const e of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) if (e.name.includes('/res/')) n += e.encodedBodySize || e.transferSize || 0;
    return n;
  }

  /** URL with the content hash, so a rebuilt file is never served stale. */
  url(file: string): string {
    const u = new URL(file, BASE);
    const h = this.manifest.files[file];
    if (h) u.searchParams.set('v', h);
    return u.href;
  }

  texture(file: string, colour: boolean): Promise<THREE.Texture> {
    let t = this.textures.get(file);
    if (!t) {
      t = this.ktx2.loadAsync(this.url(file)).then((tex) => {
        tex.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.anisotropy = 4;
        return tex;
      });
      this.textures.set(file, t);
    }
    return t;
  }

  /** A PBR material from [colour, normal, ORM] KTX2 files. `repeat`: tiling for world surfaces. */
  async material(key: string, files: string[], opts: { repeat?: boolean; alpha?: boolean; side?: THREE.Side } = {}): Promise<THREE.MeshStandardMaterial> {
    const cached = this.materials.get(key);
    if (cached) return cached;
    const [c, n, orm] = await Promise.all([this.texture(files[0]!, true), this.texture(files[1]!, false), this.texture(files[2]!, false)]);
    for (const t of [c, n, orm]) {
      if (opts.repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    }
    const m = new THREE.MeshStandardMaterial({
      map: c,
      normalMap: n,
      aoMap: orm,
      roughnessMap: orm,
      metalnessMap: orm,
      roughness: 1,
      metalness: 1,
      side: opts.side ?? THREE.FrontSide,
    });
    if (opts.alpha) {
      m.alphaTest = 0.5;
      m.side = THREE.DoubleSide;
    }
    this.materials.set(key, m);
    return m;
  }

  /** A world surface material (concrete, brick, …) with its tile size in metres. */
  async surface(name: string): Promise<{ mat: THREE.MeshStandardMaterial; tile: number }> {
    const s = this.manifest.materials[name];
    if (!s) throw new Error(`no material ${name}`);
    return { mat: await this.material(`surface:${name}`, s.files, { repeat: true }), tile: s.tile };
  }

  glb(file: string): Promise<GLTF> {
    let g = this.glbs.get(file);
    if (!g) {
      g = this.gltf.loadAsync(this.url(file));
      this.glbs.set(file, g);
    }
    return g;
  }

  /**
   * One level of detail of a prop, ready for instancing: all its meshes in one geometry (node
   * transforms baked in, one group per material) and the materials in group order.
   */
  async prop(id: string, lod = 0): Promise<{ geometry: THREE.BufferGeometry; materials: THREE.Material[] }> {
    const e = this.manifest.models[id];
    if (!e) throw new Error(`no model ${id}`);
    const g = await this.glb(e.lods[Math.min(lod, e.lods.length - 1)]!);
    g.scene.updateMatrixWorld(true);
    const byMat = new Map<string, THREE.BufferGeometry[]>();
    g.scene.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      // positions are quantized: the node's scale and offset turn them back into metres
      const geo = toFloat(o.geometry as THREE.BufferGeometry).applyMatrix4(o.matrixWorld);
      const name = (o.material as THREE.Material).name;
      byMat.set(name, [...(byMat.get(name) ?? []), geo]);
    });
    const names = [...byMat.keys()];
    const geometry = mergeGeometries(names.map((n) => mergeGeometries(byMat.get(n)!, false)!), true);
    const materials = await Promise.all(names.map((n) => this.material(`model:${id}:${n}`, e.materials[n] ?? Object.values(e.materials)[0]!, { alpha: e.alpha })));
    return { geometry, materials };
  }

  /** An animated asset (character or weapon) with its materials replaced by ours. */
  async animated(kind: 'characters' | 'weapons', name: string): Promise<GLTF> {
    const e = this.manifest[kind][name];
    if (!e) throw new Error(`no ${kind} ${name}`);
    const g = await this.glb(e.glb);
    const waits: Promise<void>[] = [];
    g.scene.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const src = o.material as THREE.Material;
      const files = e.materials[src.name];
      if (!files) return;
      waits.push(
        this.material(`${kind}:${name}:${src.name}`, files).then((m) => {
          o.material = m;
        }),
      );
    });
    await Promise.all(waits);
    return g;
  }
}

/** A copy of the geometry with every attribute as plain floats (quantized ones decoded). */
function toFloat(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(src.attributes)) {
    const n = a.itemSize;
    const out = new Float32Array(a.count * n);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < n; k++) out[i * n + k] = a.getComponent(i, k);
    g.setAttribute(name, new THREE.BufferAttribute(out, n));
  }
  if (src.index) g.setIndex(src.index.clone());
  return g;
}
