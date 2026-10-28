// Writes a PNG grid (base colour | derived normal | derived ORM, one row per material) to check the
// derivation by eye: `node scripts/assets/preview.mjs out.png brick concrete rustmetal`.
import sharp from 'sharp';
import { derive, readRGBA } from './lib.mjs';
import { MATERIALS } from './textures.mjs';

const [out, ...names] = process.argv.slice(2);
const list = names.length ? names : Object.keys(MATERIALS);
const S = 256;
const tiles = [];
for (const name of list) {
  const m = MATERIALS[name];
  const { data, width, height } = await readRGBA(`assets-src/textures/${m.src}`, S);
  const { normal, orm } = derive(data, width, height, m);
  for (const buf of [data, normal, orm]) tiles.push(await sharp(Buffer.from(buf), { raw: { width, height, channels: 4 } }).png().toBuffer());
}
await sharp({ create: { width: S * 3, height: S * list.length, channels: 4, background: '#000' } })
  .composite(tiles.map((input, i) => ({ input, left: (i % 3) * S, top: Math.floor(i / 3) * S })))
  .png()
  .toFile(out);
