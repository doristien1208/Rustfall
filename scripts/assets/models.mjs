// Props (Poly Haven, CC0): each model becomes geometry-only GLBs at three levels of detail (meshopt
// compressed), plus KTX2 colour / normal / ORM maps per material derived from its base colour only.
// The client builds the materials itself (so every copy shares them) and draws copies with instancing.

import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { clearNodeTransform, cloneDocument, dedup, flatten, join, meshopt, prune, quantize, simplify, transformMesh, weld } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { derive, fileSig, hashOf, readRGBA, toKTX2, writeFile } from './lib.mjs';

const SRC = 'assets-src/models';
const OUT = 'client/public/res/models';

/** Levels of detail: share of triangles kept, and the simplifier's error budget. */
const LODS = [
  { ratio: 1, error: 0 },
  { ratio: 0.4, error: 0.01 },
  { ratio: 0.12, error: 0.04 },
];

/**
 * Per prop: texture size, derived-channel settings, `scale` for sources at an unusable size, and
 * `split` for source files that hold several separate objects (each becomes its own model).
 */
export const PROPS = {
  Barrel_01: { tex: 512, metal: 0.35, rough: 0.6 },
  barrel_03: { tex: 512, metal: 0.35, rough: 0.65 },
  propane_tank: { tex: 512, metal: 0.4, rough: 0.55 },
  small_lpg_tank: { tex: 512, metal: 0.4, rough: 0.55 },
  wooden_crate_01: { tex: 512 },
  wooden_crate_02: { tex: 512 },
  cardboard_box_01: { tex: 512, rough: 0.95 },
  plastic_crate_01: { tex: 512, rough: 0.6 },
  drawer_cabinet: { tex: 512, metal: 0.3, rough: 0.6 },
  metal_tool_chest: { tex: 512, metal: 0.4, rough: 0.55 },
  steel_frame_shelves_01: { tex: 512, metal: 0.4, rough: 0.6, scale: 0.115 }, // the source is a 21 m rack
  covered_car: { tex: 1024, rough: 0.9 },
  old_tyre: { tex: 512, rough: 0.9 },
  utility_box_01: { tex: 512, metal: 0.3, rough: 0.6 },
  metal_trash_can: { tex: 512, metal: 0.35, rough: 0.6 },
  modular_industrial_pipes_01: { tex: 512, metal: 0.4, rough: 0.6, split: true },
  shrub_sorrel_01: { tex: 512, rough: 0.9, alpha: 'shrub_sorrel_01_alpha_1k.png', scale: 8 }, // a 6 cm herb made bush-sized
  fern_02: { tex: 512, rough: 0.9, alpha: 'fern_02_alpha_1k.png', split: true },
};

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

/** Reads a Poly Haven glTF without its textures (we only keep and use the base colour). */
async function readGeometry(id) {
  const dir = path.join(SRC, id);
  const json = JSON.parse(fs.readFileSync(path.join(dir, `${id}_1k.gltf`), 'utf8'));
  const diff = {};
  for (const mat of json.materials ?? []) {
    const t = mat.pbrMetallicRoughness?.baseColorTexture;
    if (t) diff[mat.name] = path.join(dir, json.images[json.textures[t.index].source].uri);
    delete mat.normalTexture;
    delete mat.occlusionTexture;
    if (mat.pbrMetallicRoughness) {
      delete mat.pbrMetallicRoughness.baseColorTexture;
      delete mat.pbrMetallicRoughness.metallicRoughnessTexture;
    }
  }
  delete json.images;
  delete json.textures;
  delete json.samplers;
  const resources = {};
  for (const b of json.buffers) resources[b.uri] = new Uint8Array(fs.readFileSync(path.join(dir, b.uri)));
  return { doc: await io.readJSON({ json, resources }), diff };
}

function triangles(doc) {
  let n = 0;
  for (const mesh of doc.getRoot().listMeshes())
    for (const prim of mesh.listPrimitives()) n += (prim.getIndices()?.getCount() ?? prim.getAttribute('POSITION').getCount()) / 3;
  return Math.round(n);
}

async function writeLods(doc, name) {
  const files = [];
  const tris = [];
  for (const [i, lod] of LODS.entries()) {
    const d = cloneDocument(doc);
    if (lod.ratio < 1) await d.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: lod.ratio, error: lod.error }));
    tris.push(triangles(d));
    // no textures in the file: keep the UVs through prune, and keep them float (see characters.mjs)
    await d.transform(prune({ keepAttributes: true }), quantize({ pattern: /^(POSITION|NORMAL|TANGENT)$/ }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
    const file = path.join(OUT, `${name}.lod${i}.glb`);
    writeFile(file, await io.writeBinary(d));
    files.push(file);
  }
  return { files, tris };
}

/**
 * Bakes node transforms into the vertices, scales, and moves the model so its footprint is centred
 * on the origin and its lowest point sits at y = 0 (instances are then placed by their feet).
 */
function bakeAndCenter(doc, scale) {
  for (const node of doc.getRoot().listNodes()) if (node.getMesh()) clearNodeTransform(node);
  const s = [scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, 1];
  if (scale !== 1) for (const mesh of doc.getRoot().listMeshes()) transformMesh(mesh, s);
  const b = bounds(doc);
  const t = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -(b.min[0] + b.max[0]) / 2, -b.min[1], -(b.min[2] + b.max[2]) / 2, 1];
  for (const mesh of doc.getRoot().listMeshes()) transformMesh(mesh, t);
}

function bounds(doc) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const mesh of doc.getRoot().listMeshes())
    for (const prim of mesh.listPrimitives()) {
      const a = prim.getAttribute('POSITION');
      const lo = a.getMin([]);
      const hi = a.getMax([]);
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], lo[k]);
        max[k] = Math.max(max[k], hi[k]);
      }
    }
  return { min: min.map((v) => +v.toFixed(3)), max: max.map((v) => +v.toFixed(3)) };
}

async function materialTextures(id, matName, diffFile, p) {
  const base = `${id}_${matName.replace(/[^a-zA-Z0-9]+/g, '_')}`;
  const outs = ['c', 'n', 'orm'].map((k) => path.join(OUT, 'tex', `${base}_${k}.ktx2`));
  const { data, width, height } = await readRGBA(diffFile, p.tex);
  if (p.alpha) {
    // leaves: the cut-out mask comes from its own file (it cannot be derived from colour)
    const a = await sharp(path.join(SRC, id, 'textures', p.alpha)).resize(width, height, { fit: 'fill' }).greyscale().raw().toBuffer();
    for (let i = 0; i < width * height; i++) data[i * 4 + 3] = a[i];
  }
  const { normal, orm } = derive(data, width, height, { normal: 3, rough: 0.8, roughVar: 0.3, metal: 0, ao: 6, ...p });
  writeFile(outs[0], await toKTX2(data, width, height, 'color'));
  writeFile(outs[1], await toKTX2(normal, width, height, 'normal'));
  writeFile(outs[2], await toKTX2(orm, width, height, 'orm'));
  return outs;
}

const rel = (f) => path.relative('client/public', f).split(path.sep).join('/');

export async function buildModels(manifest, cache) {
  for (const [id, p] of Object.entries(PROPS)) {
    const srcFiles = fs.readdirSync(path.join(SRC, id), { recursive: true }).map((f) => path.join(SRC, id, f)).filter((f) => fs.statSync(f).isFile());
    const sig = fileSig(srcFiles.sort(), JSON.stringify(p) + JSON.stringify(LODS) + 'v3');
    const key = `model:${id}`;
    const prev = cache.data[`${key}:manifest`];
    if (prev && cache.fresh(key, sig, prev.outputs)) {
      Object.assign(manifest.models, prev.models);
      for (const o of prev.outputs) manifest.files[rel(o)] = hashOf(fs.readFileSync(o));
      continue;
    }
    const t0 = Date.now();
    const { doc, diff } = await readGeometry(id);
    const mats = {};
    const outputs = [];
    for (const [matName, file] of Object.entries(diff)) {
      const outs = await materialTextures(id, matName, file, p);
      mats[matName] = outs.map(rel);
      outputs.push(...outs);
    }
    const models = {};
    const pieces = p.split ? doc.getRoot().listNodes().filter((n) => n.getMesh()) : [null];
    for (const [i, node] of pieces.entries()) {
      const d = cloneDocument(doc);
      if (node) {
        // keep only this object
        const keep = d.getRoot().listNodes().find((n) => n.getName() === node.getName());
        for (const n of d.getRoot().listNodes()) if (n !== keep && n.getMesh()) n.dispose();
      }
      await d.transform(flatten(), join({ keepNamed: false }), dedup());
      bakeAndCenter(d, p.scale ?? 1);
      const name = node ? `${id}_${i}` : id;
      const { files, tris } = await writeLods(d, name);
      outputs.push(...files);
      models[name] = { lods: files.map(rel), tris, materials: mats, bounds: bounds(d), alpha: !!p.alpha };
    }
    Object.assign(manifest.models, models);
    for (const o of outputs) manifest.files[rel(o)] = hashOf(fs.readFileSync(o));
    cache.data[`${key}:manifest`] = { models, outputs };
    cache.set(key, sig);
    console.log(`  ${id}: ${Object.keys(models).length} model(s), ${((Date.now() - t0) / 1000).toFixed(1)} s, tris ${Object.values(models).map((m) => m.tris.join('/')).join(' ')}`);
  }
}
