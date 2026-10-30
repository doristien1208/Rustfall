// Sound (企劃 八): Web Audio with HRTF panning and distance fall-off, a low-pass when a wall stands
// between the sound and the ear, far sounds late by the speed of sound, an echo indoors and for far
// shots, at most 24 voices at once. Ambient beds (wind stronger up high and while falling, the
// factory's hum, rustling and clanking now and then), a heartbeat at low health instead of a health
// bar, and synthesized hit ticks. No music.

import * as THREE from 'three';
import type { Vec3 } from '../../shared/map/geom';
import { zoneAt } from '../../shared/map/layout';
import { sightClear } from '../../shared/sim/collide';
import type { Assets } from './assets';

const MAX_VOICES = 24;
const SOUND_SPEED = 343;

export interface PlayOptions {
  /** World position (none: plays in the head, like the player's own gun). */
  at?: Vec3;
  volume?: number;
  /** Playback speed (pitch) — a little variety keeps repeats from sounding canned. */
  rate?: number;
  /** Distance at which it starts to fall off (loud things carry further). */
  ref?: number;
  /** Arrives late by the distance (thunder-like for far blasts and shots). */
  late?: boolean;
  /** Echo amount 0..1. */
  echo?: number;
  /** Skip the wall check (cheap sounds such as footsteps far away). */
  noOcclusion?: boolean;
}

interface Voice {
  src: AudioBufferSourceNode;
  gain: GainNode;
  ends: number;
  priority: number;
}

export class Sound {
  readonly ctx = new AudioContext();
  private readonly master = this.ctx.createGain();
  private readonly reverb = this.ctx.createConvolver();
  private readonly reverbIn = this.ctx.createGain();
  private readonly buffers = new Map<string, AudioBuffer[]>();
  private voices: Voice[] = [];
  private readonly ear = new THREE.Vector3();
  private beds: { wind?: { src: AudioBufferSourceNode; gain: GainNode }; hum?: { src: AudioBufferSourceNode; gain: GainNode } } = {};
  private nextAmbient = 0;
  private nextBeat = 0;
  /** Inside the hall or the culvert: more echo, less wind. */
  private indoor = false;

  constructor(private readonly assets: Assets) {
    this.master.connect(this.ctx.destination);
    this.reverb.buffer = impulse(this.ctx, 1.6);
    this.reverbIn.connect(this.reverb);
    this.reverb.connect(this.master);
    this.reverbIn.gain.value = 0.5;
    // browsers start audio only after a click or key press
    addEventListener('pointerdown', this.wake);
    addEventListener('keydown', this.wake);
  }

  private readonly wake = () => {
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  };

  /** Silences everything for good (leaving the game): the beds would otherwise loop on. */
  dispose(): void {
    removeEventListener('pointerdown', this.wake);
    removeEventListener('keydown', this.wake);
    void this.ctx.close();
  }

  setVolume(v: number): void {
    this.master.gain.value = v;
  }

  async load(): Promise<void> {
    const list = this.assets.manifest.sounds ?? {};
    await Promise.all(
      Object.entries(list).map(async ([name, files]) => {
        const bufs = await Promise.all(
          files.map(async (f) => {
            const data = await (await fetch(this.assets.url(f))).arrayBuffer();
            return this.ctx.decodeAudioData(data);
          }),
        );
        this.buffers.set(name, bufs);
      }),
    );
    this.startBeds();
  }

  /** Moves the ears to the camera. */
  listen(camera: THREE.Camera): void {
    const l = this.ctx.listener;
    camera.getWorldPosition(this.ear);
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const u = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    const t = this.ctx.currentTime;
    if (l.positionX) {
      l.positionX.setTargetAtTime(this.ear.x, t, 0.01);
      l.positionY.setTargetAtTime(this.ear.y, t, 0.01);
      l.positionZ.setTargetAtTime(this.ear.z, t, 0.01);
      l.forwardX.setTargetAtTime(f.x, t, 0.01);
      l.forwardY.setTargetAtTime(f.y, t, 0.01);
      l.forwardZ.setTargetAtTime(f.z, t, 0.01);
      l.upX.setTargetAtTime(u.x, t, 0.01);
      l.upY.setTargetAtTime(u.y, t, 0.01);
      l.upZ.setTargetAtTime(u.z, t, 0.01);
    } else {
      l.setPosition(this.ear.x, this.ear.y, this.ear.z);
      l.setOrientation(f.x, f.y, f.z, u.x, u.y, u.z);
    }
  }

  get earAt(): Vec3 {
    return { x: this.ear.x, y: this.ear.y, z: this.ear.z };
  }

  /** Plays one of a sound's variants. Returns false when it was not played (unknown, or too quiet to bother). */
  play(name: string, o: PlayOptions = {}): boolean {
    const bufs = this.buffers.get(name);
    if (!bufs?.length || this.ctx.state !== 'running') return false;
    const buf = bufs[Math.floor(Math.random() * bufs.length)]!;
    let volume = o.volume ?? 1;
    const d = o.at ? Math.hypot(o.at.x - this.ear.x, o.at.y - this.ear.y, o.at.z - this.ear.z) : 0;
    const ref = o.ref ?? 3;
    // a rough loudness for picking which voices to keep
    const priority = volume * (o.at ? ref / Math.max(ref, d) : 1);
    if (priority < 0.01) return false;
    if (!this.makeRoom(priority)) return false;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = o.rate ?? 1;
    const gain = this.ctx.createGain();
    let node: AudioNode = src;
    if (o.at) {
      // a wall in between: muffled and quieter
      if (!o.noOcclusion && d > 2 && !sightClear(this.ear, { x: o.at.x, y: o.at.y + 0.3, z: o.at.z })) {
        const lp = this.ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 700;
        node.connect(lp);
        node = lp;
        volume *= 0.55;
      }
      const pan = new PannerNode(this.ctx, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: ref, maxDistance: 600, rolloffFactor: 1.1, positionX: o.at.x, positionY: o.at.y, positionZ: o.at.z });
      node.connect(pan);
      node = pan;
    }
    gain.gain.value = volume;
    node.connect(gain);
    gain.connect(this.master);
    const echo = (o.echo ?? 0) + (this.indoor ? 0.35 : 0);
    if (echo > 0) {
      const send = this.ctx.createGain();
      send.gain.value = Math.min(1, echo) * volume;
      node.connect(send);
      send.connect(this.reverbIn);
    }
    const delay = o.late && d > 30 ? d / SOUND_SPEED : 0;
    const start = this.ctx.currentTime + delay;
    src.start(start);
    const v: Voice = { src, gain, ends: start + buf.duration / (o.rate ?? 1), priority };
    this.voices.push(v);
    src.onended = () => {
      this.voices = this.voices.filter((x) => x !== v);
      gain.disconnect();
    };
    return true;
  }

  /** At the voice limit, the quietest voice gives way to a louder newcomer. */
  private makeRoom(priority: number): boolean {
    const now = this.ctx.currentTime;
    this.voices = this.voices.filter((v) => v.ends > now);
    if (this.voices.length < MAX_VOICES) return true;
    let low = this.voices[0]!;
    for (const v of this.voices) if (v.priority < low.priority) low = v;
    if (low.priority >= priority) return false;
    low.gain.gain.setTargetAtTime(0, now, 0.02);
    low.src.stop(now + 0.08);
    this.voices = this.voices.filter((v) => v !== low);
    return true;
  }

  /** A short synthesized tone: the hit tick, or a brighter ding for a head shot. */
  tick(head: boolean): void {
    if (this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = head ? 'triangle' : 'square';
    osc.frequency.setValueAtTime(head ? 1760 : 1200, t);
    if (head) osc.frequency.exponentialRampToValueAtTime(2400, t + 0.08);
    g.gain.setValueAtTime(head ? 0.18 : 0.08, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + (head ? 0.18 : 0.06));
    osc.connect(g);
    g.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.2);
  }

  /** Two low thumps, the heartbeat played while health is low. */
  private beat(strength: number): void {
    const t = this.ctx.currentTime;
    for (const [at, f] of [
      [0, 62],
      [0.18, 54],
    ] as const) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.frequency.setValueAtTime(f, t + at);
      g.gain.setValueAtTime(0, t + at);
      g.gain.linearRampToValueAtTime(0.5 * strength, t + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + at + 0.16);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t + at);
      osc.stop(t + at + 0.2);
    }
  }

  private startBeds(): void {
    const loop = (name: string) => {
      const buf = this.buffers.get(name)?.[0];
      if (!buf) return undefined;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      // AAC pads the edges: loop the inside of the file
      src.loopStart = Math.min(0.1, buf.duration / 4);
      src.loopEnd = buf.duration - Math.min(0.1, buf.duration / 4);
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain);
      gain.connect(this.master);
      src.start(0, src.loopStart);
      return { src, gain };
    };
    this.beds = { wind: loop('wind'), hum: loop('machine') };
  }

  /**
   * Once a frame: the ambient beds for where the ears are, the odd rustle or clank, and the heartbeat.
   * `hp` is the player's health (null when not playing), `falling` while air-dropping.
   */
  update(hp: number | null, falling: boolean): void {
    if (this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    const e = this.ear;
    const zone = zoneAt(e.x, e.z);
    this.indoor = e.y < -1 || (e.x > 24 && e.x < 108 && e.z > -47 && e.z < 21 && e.y < 13);
    const high = Math.min(1, Math.max(0, e.y / 30));
    const wind = falling ? 0.9 : (0.18 + 0.4 * high) * (this.indoor ? 0.35 : 1);
    this.beds.wind?.gain.gain.setTargetAtTime(wind, t, 0.5);
    const hum = zone === 'factory' ? (this.indoor ? 0.16 : 0.07) : 0;
    this.beds.hum?.gain.gain.setTargetAtTime(hum, t, 0.8);
    if (t > this.nextAmbient) {
      this.nextAmbient = t + 5 + Math.random() * 8;
      const a = Math.random() * Math.PI * 2;
      const r = 15 + Math.random() * 25;
      const at = { x: e.x + Math.cos(a) * r, y: 2, z: e.z + Math.sin(a) * r };
      if (zone === 'forest' || zone === 'city') this.play('bush', { at, volume: 0.35, rate: 0.9 + Math.random() * 0.2, noOcclusion: true });
      else this.play('clank', { at, volume: 0.25, rate: 0.8 + Math.random() * 0.3, ref: 6, echo: 0.4, noOcclusion: true });
    }
    // the heart: faster and louder the lower the health (企劃 八: instead of a health bar)
    if (hp !== null && hp > 0 && hp < 35 && t > this.nextBeat) {
      const k = 1 - hp / 35;
      this.nextBeat = t + 1.1 - 0.45 * k;
      this.beat(0.35 + 0.65 * k);
    }
  }
}

/** A decaying burst of noise: the echo's impulse response. */
function impulse(ctx: AudioContext, seconds: number): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
  }
  return buf;
}
