// Shared steps of the asset pipeline (企劃 十): read a base-colour image, derive the other PBR channels
// from it (normal from a height guessed from brightness, roughness, ambient occlusion), and compress
// everything to KTX2 (Basis Universal) so the GPU keeps it compressed.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { encodeToKTX2 } from 'ktx2-encoder';

/** Reads an image as RGBA, resized to `size`×`size` (power of two; textures here are square). */
export async function readRGBA(input, size) {
  const img = sharp(input).ensureAlpha();
  const { data, info } = await (size ? img.resize(size, size, { fit: 'fill' }) : img).raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
}

/** Separable box blur with wrap-around (the textures tile). */
function blur(src, w, h, r) {
  if (r < 1) return src.slice();
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[y * w + ((k % w) + w) % w];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / n;
      acc += src[y * w + ((x + r + 1) % w)] - src[y * w + ((x - r) % w + w) % w];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += tmp[(((k % h) + h) % h) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n;
      acc += tmp[((y + r + 1) % h) * w + x] - tmp[(((y - r) % h) + h) % h * w + x];
    }
  }
  return out;
}

/**
 * Derives a normal map and an ORM map (R = occlusion, G = roughness, B = metalness) from a base colour.
 * `p`: { normal: strength, rough: base roughness, roughVar: how much darker spots get rougher,
 * metal: metalness, ao: occlusion strength, invert?: lighter means lower }.
 */
export function derive(rgba, w, h, p) {
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255;
  // detail height: brightness minus its large-scale average (photographed lighting is not shape)
  const low = blur(lum, w, h, Math.max(2, Math.round(w / 24)));
  let height = new Float32Array(w * h);
  // `invert`: for surfaces whose recesses are lighter than the raised parts (brick mortar)
  for (let i = 0; i < w * h; i++) height[i] = (lum[i] - low[i]) * (p.invert ? -1 : 1);
  height = blur(height, w, h, 1);
  const normal = new Uint8Array(w * h * 4);
  const s = p.normal * (w / 1024);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = (xx, yy) => height[((yy + h) % h) * w + ((xx + w) % w)];
      const dx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const dy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      // OpenGL convention (green up), as three.js expects; image y runs down, so flip dy
      let nx = -dx * s;
      let ny = dy * s;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const o = (y * w + x) * 4;
      normal[o] = Math.round((nx * 0.5 + 0.5) * 255);
      normal[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normal[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      normal[o + 3] = 255;
    }
  }
  // occlusion: crevices are darker than their surroundings
  const around = blur(height, w, h, Math.max(1, Math.round(w / 256)));
  const orm = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const ao = Math.max(0, Math.min(1, 1 - Math.max(0, around[i] - height[i]) * p.ao));
    const rough = Math.max(0.05, Math.min(1, p.rough + (0.5 - lum[i]) * p.roughVar));
    orm[i * 4] = Math.round(ao * 255);
    orm[i * 4 + 1] = Math.round(rough * 255);
    orm[i * 4 + 2] = Math.round(p.metal * 255);
    orm[i * 4 + 3] = 255;
  }
  return { normal, orm };
}

/**
 * Compresses raw RGBA to KTX2. Colour: ETC1S in sRGB. Normal maps: UASTC (keeps the detail).
 * ORM: ETC1S, linear.
 */
export async function toKTX2(rgba, w, h, kind) {
  const opts = {
    imageDecoder: async () => ({ width: w, height: h, data: rgba }),
    generateMipmap: true,
    isKTX2File: true,
    enableDebug: false,
  };
  if (kind === 'normal') Object.assign(opts, { isUASTC: true, isNormalMap: true, isSetKTX2SRGBTransferFunc: false, needSupercompression: true, uastcLDRQualityLevel: 1, enableRDO: true, rdoQualityLevel: 4 });
  else if (kind === 'color') Object.assign(opts, { isUASTC: false, isSetKTX2SRGBTransferFunc: true, qualityLevel: 160, compressionLevel: 2 });
  else Object.assign(opts, { isUASTC: false, isSetKTX2SRGBTransferFunc: false, isPerceptual: false, qualityLevel: 128, compressionLevel: 2 });
  return encodeToKTX2(new Uint8Array(1), opts);
}

export function writeFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

export const hashOf = (data) => createHash('sha1').update(data).digest('hex').slice(0, 10);

/** Skips work whose inputs have not changed since the last run (keyed by a hash of the inputs). */
export class Cache {
  constructor(file) {
    this.file = file;
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      this.data = {};
    }
  }
  fresh(key, sig, outputs) {
    return this.data[key] === sig && outputs.every((o) => fs.existsSync(o));
  }
  set(key, sig) {
    this.data[key] = sig;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 1));
  }
}

export function fileSig(files, extra = '') {
  const h = createHash('sha1');
  for (const f of files) h.update(fs.readFileSync(f));
  h.update(extra);
  return h.digest('hex');
}
