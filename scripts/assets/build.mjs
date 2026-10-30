// Builds every game asset from assets-src/ into client/public/res/ and writes res/manifest.json
// (file → content hash, used as a cache-busting query). `npm run assets`; unchanged inputs are skipped.

import fs from 'node:fs';
import { Cache, hashOf, writeFile } from './lib.mjs';
import { buildTextures } from './textures.mjs';
import { buildModels } from './models.mjs';
import { buildCharacters } from './characters.mjs';
import { buildSounds } from './sounds.mjs';

const only = process.argv.slice(2);
const cache = new Cache('assets-src/.cache/build.json');
const manifest = { materials: {}, models: {}, characters: {}, weapons: {}, sounds: {}, files: {} };

const t0 = Date.now();
if (!only.length || only.includes('textures')) {
  console.log('Textures');
  await buildTextures(manifest, cache);
}
if (!only.length || only.includes('models')) {
  console.log('Models');
  await buildModels(manifest, cache);
}
if (!only.length || only.includes('characters')) {
  console.log('Characters and weapons');
  await buildCharacters(manifest, cache);
}
if (!only.length || only.includes('sounds')) {
  console.log('Sounds');
  await buildSounds(manifest, cache);
}

// the KTX2 transcoder three.js loads at run time
for (const f of ['basis_transcoder.js', 'basis_transcoder.wasm']) {
  fs.mkdirSync('client/public/res/basis', { recursive: true });
  fs.copyFileSync(`node_modules/three/examples/jsm/libs/basis/${f}`, `client/public/res/basis/${f}`);
}

// sky light (Poly Haven HDRI, 2k): used as the environment map for reflections and ambient light
fs.mkdirSync('client/public/res/sky', { recursive: true });
fs.copyFileSync('assets-src/hdri/abandoned_slipway_2k.hdr', 'client/public/res/sky/abandoned_slipway_2k.hdr');
manifest.files['res/sky/abandoned_slipway_2k.hdr'] = hashOf(fs.readFileSync('client/public/res/sky/abandoned_slipway_2k.hdr'));

// keep entries of parts not rebuilt this time
try {
  const old = JSON.parse(fs.readFileSync('client/public/res/manifest.json', 'utf8'));
  for (const k of ['materials', 'models', 'characters', 'weapons', 'sounds', 'files']) manifest[k] = { ...old[k], ...manifest[k] };
} catch {
  // first run
}
writeFile('client/public/res/manifest.json', JSON.stringify(manifest, null, 1));
let total = 0;
for (const f of Object.keys(manifest.files)) total += fs.statSync(`client/public/${f}`).size;
console.log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${Object.keys(manifest.files).length} files, ${(total / 1e6).toFixed(1)} MB`);
