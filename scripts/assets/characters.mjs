// Characters (Sketchfab CC BY, rigged by Mixamo) and weapons (Sketchfab CC BY): Blender merges each
// character with its Mixamo clips (blender_character.py); here every texture is replaced by maps
// derived from the base colour only, and the geometry and animation are compressed (meshopt).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, quantize, resample } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { derive, fileSig, hashOf, readRGBA, toKTX2, writeFile } from './lib.mjs';

const BLENDER = process.env.BLENDER ?? '/Applications/Blender.app/Contents/MacOS/Blender';
const OUT = 'client/public/res';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const rel = (f) => path.relative('client/public', f).split(path.sep).join('/');

const CHARACTERS = {
  'player-military1': {
    dir: 'assets-src/characters/player-military1',
    fbx: 'mixamo/military1_us.fbx',
    materials: { PackedMaterial0mat: 'original/textures/MILITARY_1_BASE_packed0_diffuse.png' },
  },
  'bot-terrorist': {
    dir: 'assets-src/characters/bot-terrorist',
    fbx: 'mixamo/thug1.fbx',
    materials: { thug1: 'original/textures/thug1Color.png', pistol3rd: 'original/textures/pistollowColor.png' },
  },
};

/** Weapons: the base colour is texture `colorTexture` of the source file (in file order). */
const WEAPONS = {
  sniper: { file: 'assets-src/weapons/sniper.glb', color: { sniper: 0 }, metal: 0.5 },
  pistol: { file: 'assets-src/weapons/animated_pistol.glb', color: { talon: 0, arms: 3 }, metal: 0.5 },
};

async function textures(name, matName, rgbaSrc, p) {
  const base = path.join(OUT, 'tex', `${name}_${matName.replace(/[^a-zA-Z0-9]+/g, '_')}`);
  const outs = ['c', 'n', 'orm'].map((k) => `${base}_${k}.ktx2`);
  const { data, width, height } = await readRGBA(rgbaSrc, 1024);
  const { normal, orm } = derive(data, width, height, { normal: 2.5, rough: 0.75, roughVar: 0.3, metal: 0, ao: 5, ...p });
  writeFile(outs[0], await toKTX2(data, width, height, 'color'));
  writeFile(outs[1], await toKTX2(normal, width, height, 'normal'));
  writeFile(outs[2], await toKTX2(orm, width, height, 'orm'));
  return outs;
}

async function compress(doc, out) {
  // dedup while the textures are still there: without them, materials that differ only by texture
  // (the pistol's gun and its gloved arms) look the same and would be merged into one
  await doc.transform(dedup());
  for (const t of doc.getRoot().listTextures()) t.dispose();
  // the textures are gone from the file, so prune must keep the UVs anyway, and UVs stay float
  // (quantizing them needs a texture transform on textures that are no longer there)
  await doc.transform(resample({ tolerance: 1e-4 }), prune({ keepAttributes: true }), quantize({ pattern: /^(POSITION|NORMAL|TANGENT)$/ }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  writeFile(out, await io.writeBinary(doc));
}

export async function buildCharacters(manifest, cache) {
  manifest.characters ??= {};
  manifest.weapons ??= {};
  for (const [name, c] of Object.entries(CHARACTERS)) {
    const anims = fs.readdirSync(path.join(c.dir, 'anims')).filter((f) => f.endsWith('.fbx')).sort().map((f) => path.join(c.dir, 'anims', f));
    const inputs = [path.join(c.dir, c.fbx), ...anims, ...Object.values(c.materials).map((m) => path.join(c.dir, m))];
    const sig = fileSig(inputs, fs.readFileSync('scripts/assets/blender_character.py', 'utf8') + 'v3');
    const key = `char:${name}`;
    const prev = cache.data[`${key}:manifest`];
    if (!(prev && cache.fresh(key, sig, prev.outputs))) {
      const t0 = Date.now();
      const merged = path.join('assets-src/.cache/chars', `${name}.glb`);
      fs.mkdirSync(path.dirname(merged), { recursive: true });
      execFileSync(BLENDER, ['--background', '--factory-startup', '--python', 'scripts/assets/blender_character.py', '--', path.join(c.dir, c.fbx), path.join(c.dir, 'anims'), merged], { stdio: 'ignore' });
      const doc = await io.read(merged);
      const glb = path.join(OUT, 'chars', `${name}.glb`);
      const clips = doc.getRoot().listAnimations().map((a) => a.getName());
      await compress(doc, glb);
      const materials = {};
      const outputs = [glb];
      for (const [mat, file] of Object.entries(c.materials)) {
        const outs = await textures(name, mat, path.join(c.dir, file), {});
        materials[mat] = outs.map(rel);
        outputs.push(...outs);
      }
      cache.data[`${key}:manifest`] = { entry: { glb: rel(glb), materials, clips }, outputs };
      cache.set(key, sig);
      console.log(`  ${name}: ${clips.length} clips, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    }
    const m = cache.data[`${key}:manifest`];
    manifest.characters[name] = m.entry;
    for (const o of m.outputs) manifest.files[rel(o)] = hashOf(fs.readFileSync(o));
  }

  for (const [name, w] of Object.entries(WEAPONS)) {
    const sig = fileSig([w.file], JSON.stringify(w) + 'v4');
    const key = `weapon:${name}`;
    const prev = cache.data[`${key}:manifest`];
    if (!(prev && cache.fresh(key, sig, prev.outputs))) {
      const doc = await io.read(w.file);
      const texList = doc.getRoot().listTextures();
      const materials = {};
      const glb = path.join(OUT, 'weapons', `${name}.glb`);
      const outputs = [glb];
      for (const [mat, idx] of Object.entries(w.color)) {
        const tmp = path.join('assets-src/.cache', `${name}_${mat}_color.png`);
        writeFile(tmp, texList[idx].getImage());
        const outs = await textures(`weapon_${name}`, mat, tmp, { metal: w.metal });
        materials[mat] = outs.map(rel);
        outputs.push(...outs);
      }
      const clips = doc.getRoot().listAnimations().map((a) => a.getName());
      await compress(doc, glb);
      cache.data[`${key}:manifest`] = { entry: { glb: rel(glb), materials, clips }, outputs };
      cache.set(key, sig);
      console.log(`  weapon ${name}: ${clips.length} clip(s)`);
    }
    const m = cache.data[`${key}:manifest`];
    manifest.weapons[name] = m.entry;
    for (const o of m.outputs) manifest.files[rel(o)] = hashOf(fs.readFileSync(o));
  }
}
