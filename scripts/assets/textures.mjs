// World materials: each Poly Haven base-colour photo becomes three KTX2 files (colour, normal, ORM)
// in client/public/res/tex/. Run with `npm run assets`.

import path from 'node:path';
import { Cache, derive, fileSig, hashOf, readRGBA, toKTX2, writeFile } from './lib.mjs';

const SRC = 'assets-src/textures';
const OUT = 'client/public/res/tex';

/**
 * name → source and how to derive it. `tile` is the size in metres one repeat covers (used by the
 * client for UVs). Roughness and metal are guesses per surface; they are tuned by eye in M2.
 */
export const MATERIALS = {
  concrete: { src: 'concrete_wall_008_diff_2k.jpg', size: 1024, tile: 3, normal: 3.5, rough: 0.92, roughVar: 0.3, metal: 0, ao: 8 },
  asphalt: { src: 'asphalt_02_diff_2k.jpg', size: 1024, tile: 4, normal: 3, rough: 0.9, roughVar: 0.2, metal: 0, ao: 6 },
  brick: { src: 'red_brick_03_diff_2k.jpg', size: 1024, tile: 2.5, invert: true, normal: 5, rough: 0.88, roughVar: 0.3, metal: 0, ao: 10 },
  plaster: { src: 'peeling_painted_wall_diff_2k.jpg', size: 1024, tile: 3, normal: 3, rough: 0.8, roughVar: 0.4, metal: 0, ao: 8 },
  gravel: { src: 'gravel_floor_02_diff_2k.jpg', size: 1024, tile: 3, normal: 5, rough: 0.95, roughVar: 0.1, metal: 0, ao: 10 },
  grass: { src: 'sparse_grass_diff_2k.jpg', size: 1024, tile: 4, normal: 3, rough: 0.95, roughVar: 0.1, metal: 0, ao: 6 },
  corrugated: { src: 'rusty_corrugated_iron_diff_1k.jpg', size: 1024, tile: 2, normal: 4, rough: 0.75, roughVar: 0.4, metal: 0.35, ao: 6 },
  rustmetal: { src: 'rusty_metal_04_diff_1k.jpg', size: 1024, tile: 2, normal: 3, rough: 0.7, roughVar: 0.5, metal: 0.4, ao: 6 },
  planks: { src: 'weathered_planks_diff_1k.jpg', size: 1024, tile: 2, normal: 4, rough: 0.85, roughVar: 0.3, metal: 0, ao: 8 },
  grate: { src: 'metal_grate_rusty_diff_1k.jpg', size: 1024, tile: 1, normal: 5, rough: 0.7, roughVar: 0.4, metal: 0.5, ao: 10 },
  tiles: { src: 'dirty_tiles_diff_1k.jpg', size: 1024, tile: 2, normal: 3, rough: 0.55, roughVar: 0.5, metal: 0, ao: 8 },
};

export async function buildTextures(manifest, cache) {
  for (const [name, m] of Object.entries(MATERIALS)) {
    const src = path.join(SRC, m.src);
    const outs = ['c', 'n', 'orm'].map((k) => path.join(OUT, `${name}_${k}.ktx2`));
    const sig = fileSig([src], JSON.stringify(m) + 'v2');
    if (!cache.fresh(`tex:${name}`, sig, outs)) {
      const t0 = Date.now();
      const { data, width, height } = await readRGBA(src, m.size);
      const { normal, orm } = derive(data, width, height, m);
      writeFile(outs[0], await toKTX2(data, width, height, 'color'));
      writeFile(outs[1], await toKTX2(normal, width, height, 'normal'));
      writeFile(outs[2], await toKTX2(orm, width, height, 'orm'));
      cache.set(`tex:${name}`, sig);
      console.log(`  ${name}: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    }
    manifest.materials[name] = { tile: m.tile, files: outs.map((o) => `res/tex/${path.basename(o)}`) };
    for (const o of outs) manifest.files[`res/tex/${path.basename(o)}`] = hashOf(await import('node:fs').then((fs) => fs.readFileSync(o)));
  }
}

export { Cache };
