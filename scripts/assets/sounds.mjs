// Sounds (企劃 八): the Freesound CC0 originals are decoded with macOS `afconvert`, cut (leading
// silence, one shot, or several footsteps split at their onsets), faded, normalised and mixed to mono,
// then written as AAC (.m4a, small and decoded by Chrome on Windows and Mac). The CC0 "100 SFX" pack
// is Ogg Vorbis, which afconvert cannot read: the files used are copied as they are.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileSig, hashOf, writeFile } from './lib.mjs';

const SRC = 'assets-src/sounds';
const OGG = 'assets-src/sounds/sfx100/x';
const OUT = 'client/public/res/snd';
const TMP = 'assets-src/.cache/snd';
const RATE = 44100;
const rel = (f) => path.relative('client/public', f).split(path.sep).join('/');

/**
 * name → source and cut. `dur`: seconds kept after the start; `split`: cut that many hits at their
 * onsets, each `len` long; `loop`: crossfade the end into the start so it repeats without a seam.
 */
const CUTS = {
  pistol: { src: '427592__michorvath__9mm-pistol-shot.wav', dur: 1.2 },
  sniper: { src: '450854__kyles__gun-lee-enfield-303-rifle-fire-shot.wav', dur: 2.0 },
  sniper_far: { src: '815476__qubodup__sniper-shot-echoey.wav', dur: 1.55 },
  reload_pistol: { src: '396331__nioczkus__1911-reload.aiff', dur: 1.0 },
  bolt: { src: '370345__zott820__mosin-nagant-bolt-action-cycle.wav', dur: 1.3 },
  ricochet: { src: '30932__aust_paul__bullet-ricochet.wav', dur: 1.4 },
  whizz: { src: '505238__daleonfire__whizzby.wav', dur: 1.0 },
  explosion: { src: '235968__tommccann__explosion_01.wav', dur: 5.0 },
  crate: { src: '667655__deltacode__wooden-crate-impact1.wav', dur: 0.39 },
  barrel: { src: '212463__unfa__barrel-bangs.flac', split: 3, len: 0.7 },
  chute: { src: '221090__alaskarobotics__waving-flag.wav', dur: 1.6 },
  bush: { src: '106114__j1987__bushmovement.wav', dur: 2.9 },
  wind: { src: '697217__dhallcomposer__looping-gentle-wind-ambience-on-an-open-desert-plain.wav', dur: 24, loop: true, peak: 0.7 },
  step_concrete: { src: '459964__florianreichelt__footsteps-on-concrete.mp3', split: 4, len: 0.32 },
  step_gravel: { src: '352870__potatokingxii__footsteps-dirt-gravel.wav', split: 4, len: 0.36 },
  step_grass: { src: '521587__fission9__hiking-boot-footsteps-on-grass.wav', split: 4, len: 0.36 },
  step_metal: { src: '208101__phil25__metal-steps.wav', split: 4, len: 0.32 },
  step_wood: { src: '19292__martian__footstep-on-wood-foley.wav', split: 4, len: 0.32 },
};

/** name → Ogg files from the 100 SFX pack (variants picked at random when played). */
const OGGS = {
  impact_metal: ['sfx100v2_metal_hit_01.ogg', 'sfx100v2_metal_hit_02.ogg'],
  impact_wood: ['sfx100v2_wood_hit_01.ogg', 'sfx100v2_wood_hit_02.ogg', 'sfx100v2_wood_hit_03.ogg'],
  impact_stone: ['sfx100v2_stones_01.ogg', 'sfx100v2_stones_02.ogg', 'sfx100v2_stones_03.ogg'],
  impact_body: ['sfx100v2_hit_01.ogg', 'sfx100v2_hit_02.ogg', 'sfx100v2_hit_03.ogg'],
  machine: ['sfx100v2_loop_machine_01.ogg'],
  thunder: ['sfx100v2_thunder_01.ogg'],
  whoosh: ['sfx100v2_air_01.ogg'],
  click: ['sfx100v2_switch_01.ogg'],
  box: ['sfx100v2_items_01.ogg'],
  clank: ['sfx100v2_metal_01.ogg', 'sfx100v2_metal_03.ogg'],
};

function decode(src) {
  const tmp = path.join(TMP, `${path.basename(src)}.wav`);
  fs.mkdirSync(TMP, { recursive: true });
  // keep the source's channels (afconvert's --mix refuses mono sources); mixed down below
  execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${RATE}`, src, tmp]);
  const buf = fs.readFileSync(tmp);
  let ch = 1;
  let o = 12;
  while (o < buf.length - 8) {
    const id = buf.toString('ascii', o, o + 4);
    const size = buf.readUInt32LE(o + 4);
    if (id === 'fmt ') ch = buf.readUInt16LE(o + 10);
    if (id === 'data') {
      const n = Math.floor(size / 2 / ch);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let v = 0;
        for (let c = 0; c < ch; c++) v += buf.readInt16LE(o + 8 + (i * ch + c) * 2);
        out[i] = v / ch / 32768;
      }
      return out;
    }
    o += 8 + size + (size % 2);
  }
  throw new Error(`no data in ${src}`);
}

function wav(samples) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write('WAVEfmt ', 8, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return buf;
}

/** Index of the first sample louder than `th` (skips leading silence). */
const firstLoud = (s, th = 0.02, from = 0) => {
  for (let i = from; i < s.length; i++) if (Math.abs(s[i]) > th) return i;
  return from;
};

function finish(s, peak = 0.9, fade = 0.02) {
  let m = 0;
  for (const x of s) m = Math.max(m, Math.abs(x));
  const k = m > 0 ? peak / m : 1;
  const f = Math.floor(fade * RATE);
  return s.map((x, i) => x * k * Math.min(1, (s.length - 1 - i) / f, i / 64));
}

/** Onsets: where a 10 ms envelope jumps above a threshold, at least `gap` seconds apart. */
function onsets(s, gap = 0.25) {
  const w = Math.floor(0.01 * RATE);
  const env = [];
  for (let i = 0; i < s.length; i += w) {
    let e = 0;
    for (let j = i; j < Math.min(s.length, i + w); j++) e = Math.max(e, Math.abs(s[j]));
    env.push(e);
  }
  const peak = Math.max(...env);
  const th = peak * 0.3;
  const out = [];
  let last = -Infinity;
  for (let k = 1; k < env.length; k++) {
    if (env[k] > th && env[k - 1] <= th && (k - last) * w > gap * RATE) {
      out.push(Math.max(0, k * w - Math.floor(0.008 * RATE)));
      last = k;
    }
  }
  return out;
}

function cut(name, c) {
  const s = decode(path.join(SRC, c.src));
  if (c.split) {
    // the clearest hits: onsets with the loudest following 100 ms
    const loud = (i) => {
      let e = 0;
      for (let j = i; j < Math.min(s.length, i + 0.1 * RATE); j++) e += s[j] * s[j];
      return e;
    };
    const picks = onsets(s)
      .map((i) => ({ i, e: loud(i) }))
      .sort((a, b) => b.e - a.e)
      .slice(0, c.split)
      .sort((a, b) => a.i - b.i);
    return picks.map((p) => finish(s.slice(p.i, p.i + Math.floor(c.len * RATE)), 0.9, 0.06));
  }
  const start = firstLoud(s);
  let part = s.slice(start, start + Math.floor(c.dur * RATE));
  if (c.loop) {
    // crossfade the last second into the first, then drop that second
    const x = RATE;
    const out = part.slice(0, part.length - x);
    for (let i = 0; i < x; i++) out[i] = out[i] * (i / x) + part[part.length - x + i] * (1 - i / x);
    return [finish(out, c.peak ?? 0.9, 0.001)];
  }
  return [finish(part, c.peak ?? 0.9)];
}

export async function buildSounds(manifest, cache) {
  manifest.sounds ??= {};
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, c] of Object.entries(CUTS)) {
    const sig = fileSig([path.join(SRC, c.src)], JSON.stringify(c) + 'v1');
    const key = `snd:${name}`;
    const prev = cache.data[`${key}:files`];
    if (!(prev && cache.fresh(key, sig, prev))) {
      const files = [];
      for (const [i, part] of cut(name, c).entries()) {
        const tmp = path.join(TMP, `${name}_${i}.wav`);
        const out = path.join(OUT, `${name}_${i}.m4a`);
        fs.writeFileSync(tmp, wav(part));
        execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', c.loop ? '96000' : '80000', tmp, out]);
        files.push(out);
      }
      cache.data[`${key}:files`] = files;
      cache.set(key, sig);
      console.log(`  ${name}: ${files.length} file(s)`);
    }
    manifest.sounds[name] = cache.data[`${key}:files`].map(rel);
  }
  for (const [name, list] of Object.entries(OGGS)) {
    manifest.sounds[name] = list.map((f) => {
      const out = path.join(OUT, f.replace('sfx100v2_', ''));
      if (!fs.existsSync(out) || fs.statSync(out).size !== fs.statSync(path.join(OGG, f)).size) fs.copyFileSync(path.join(OGG, f), out);
      return rel(out);
    });
  }
  for (const list of Object.values(manifest.sounds)) for (const f of list) manifest.files[f] = hashOf(fs.readFileSync(path.join('client/public', f)));
}
