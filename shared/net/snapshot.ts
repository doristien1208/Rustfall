// Binary world snapshot, sent 30 times a second. Every body in the room, plus (for the receiving player
// only) the exact state the client needs to replay its own unconfirmed inputs.

import type { WeaponId } from '../constants';
import { LADDERS } from '../map/layout';
import type { Game, Phase, Player } from '../sim/game';
import type { MoveState } from '../sim/move';
import type { Carry, WeaponState } from '../sim/weapons';

const PHASES: Phase[] = ['waiting', 'dropping', 'alive', 'dead'];
const F = { crouch: 4, scoped: 8, sniper: 16, shield: 32, reload: 64, bot: 128 } as const;
const ANGLE = 32767 / Math.PI;
/** Slot contents as two bits each: 0 empty. */
const CARRY: (Carry | null)[] = [null, 'pack', 'shield'];

export interface BodySnap {
  id: number;
  phase: Phase;
  crouch: boolean;
  scoped: boolean;
  weapon: WeaponId;
  /** The landing shield (cannot be hurt). */
  shield: boolean;
  reloading: boolean;
  bot: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  hp: number;
  /** Bullets a switched-on shield item will still stop (0: none on). */
  guard: number;
  vest: boolean;
}

export interface SelfSnap {
  id: number;
  lastSeq: number;
  move: MoveState;
  weapons: WeaponState;
  /** Seconds until a dead player may drop again (0 when they may). */
  respawnIn: number;
  /** Seconds spent opening a cabinet or a supply crate (0 when not). */
  opening: number;
}

/** A light prop's place and turn (sent while it moves, and all of them now and then). */
export interface PropSnap {
  id: number;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
}

export interface Snapshot {
  tick: number;
  bodies: BodySnap[];
  self: SelfSnap | null;
  /** Light props that moved (empty when none did). */
  props: PropSnap[];
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** The part of the snapshot every player gets the same. */
export function encodeBodies(game: Game): Uint8Array {
  const list = [...game.players.values()];
  const buf = new ArrayBuffer(6 + list.length * 22);
  const v = new DataView(buf);
  v.setUint8(0, 1);
  v.setUint32(1, game.tick, true);
  v.setUint8(5, list.length);
  let o = 6;
  for (const p of list) {
    let flags = PHASES.indexOf(p.phase);
    if (p.move.crouch) flags |= F.crouch;
    if (p.scoped) flags |= F.scoped;
    if (p.weapons.cur === 'sniper') flags |= F.sniper;
    if (p.phase === 'alive' && game.tick < p.shieldUntil) flags |= F.shield;
    if (p.weapons.reload > 0) flags |= F.reload;
    if (p.bot) flags |= F.bot;
    v.setUint8(o, p.id);
    v.setUint8(o + 1, flags);
    v.setFloat32(o + 2, p.move.x, true);
    v.setFloat32(o + 6, p.move.y, true);
    v.setFloat32(o + 10, p.move.z, true);
    v.setInt16(o + 14, Math.round(wrap(p.yaw) * ANGLE), true);
    v.setInt16(o + 16, Math.round(wrap(p.pitch) * ANGLE), true);
    v.setUint8(o + 18, Math.max(0, Math.min(255, Math.round(p.hp))));
    v.setUint8(o + 19, (p.vest ? 1 : 0) | (Math.min(7, p.guard) << 1));
    v.setUint16(o + 20, 0, true);
    o += 22;
  }
  return new Uint8Array(buf);
}

/** The receiving player's own part, appended to `encodeBodies`. */
export function encodeSelf(game: Game, p: Player | null, tickHz: number): Uint8Array {
  if (!p) return new Uint8Array([0]);
  const m = p.move;
  const w = p.weapons;
  const buf = new ArrayBuffer(1 + 4 + 12 + 12 + 1 + 28 + 1 + 1 + 2 + 20 + 1 + 4 + 4 + 4);
  const v = new DataView(buf);
  let o = 0;
  const f32 = (x: number) => {
    v.setFloat32(o, x, true);
    o += 4;
  };
  const u8 = (x: number) => v.setUint8(o++, x);
  u8(p.id);
  v.setUint32(o, p.lastSeq, true);
  o += 4;
  f32(m.x);
  f32(m.y);
  f32(m.z);
  f32(m.vx);
  f32(m.vy);
  f32(m.vz);
  u8((m.ground ? 1 : 0) | (m.crouch ? 2 : 0) | (m.mantle ? 4 : 0) | (m.ladder ? 8 : 0));
  const mt = m.mantle ?? { t: 0, fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0 };
  for (const x of [mt.t, mt.fx, mt.fy, mt.fz, mt.tx, mt.ty, mt.tz]) f32(x);
  u8(m.ladder ? LADDERS.findIndex((l) => l.id === m.ladder) + 1 : 0);
  u8(w.cur === 'sniper' ? 1 : 0);
  u8(w.ammo.pistol);
  u8(w.ammo.sniper);
  for (const x of [w.cooldown, w.reload, w.switching, w.bloom, w.breath]) f32(x);
  // the slots, two bits each, then the selected one
  u8(CARRY.indexOf(w.items[0] ?? null) | (CARRY.indexOf(w.items[1] ?? null) << 2) | (w.sel << 4));
  f32(w.heal);
  f32(p.phase === 'dead' ? Math.max(0, (p.respawnAt - game.tick) / tickHz) : 0);
  f32(p.opening?.t ?? 0);
  return new Uint8Array(buf);
}

/** Props block: count, then id, position in centimetres and the quaternion, 15 bytes each. */
export function encodeProps(list: readonly PropSnap[]): Uint8Array {
  const n = Math.min(255, list.length);
  const buf = new ArrayBuffer(1 + n * 15);
  const v = new DataView(buf);
  v.setUint8(0, n);
  let o = 1;
  const i16 = (x: number) => {
    v.setInt16(o, Math.max(-32767, Math.min(32767, Math.round(x))), true);
    o += 2;
  };
  for (let k = 0; k < n; k++) {
    const p = list[k]!;
    v.setUint8(o++, p.id);
    i16(p.x * 100);
    i16(p.y * 100);
    i16(p.z * 100);
    for (const q of [p.qx, p.qy, p.qz, p.qw]) i16(q * 32767);
  }
  return new Uint8Array(buf);
}

export function joinSnapshot(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function decodeProps(v: DataView, o: number): PropSnap[] {
  if (o >= v.byteLength) return [];
  const n = v.getUint8(o++);
  const out: PropSnap[] = [];
  const i16 = () => {
    const x = v.getInt16(o, true);
    o += 2;
    return x;
  };
  for (let k = 0; k < n; k++) {
    const id = v.getUint8(o++);
    const [x, y, z] = [i16() / 100, i16() / 100, i16() / 100];
    const [qx, qy, qz, qw] = [i16() / 32767, i16() / 32767, i16() / 32767, i16() / 32767];
    out.push({ id, x, y, z, qx, qy, qz, qw });
  }
  return out;
}

export function decodeSnapshot(buf: ArrayBuffer): Snapshot {
  const v = new DataView(buf);
  const tick = v.getUint32(1, true);
  const n = v.getUint8(5);
  let o = 6;
  const bodies: BodySnap[] = [];
  for (let i = 0; i < n; i++) {
    const flags = v.getUint8(o + 1);
    bodies.push({
      id: v.getUint8(o),
      phase: PHASES[flags & 3]!,
      crouch: !!(flags & F.crouch),
      scoped: !!(flags & F.scoped),
      weapon: flags & F.sniper ? 'sniper' : 'pistol',
      shield: !!(flags & F.shield),
      reloading: !!(flags & F.reload),
      bot: !!(flags & F.bot),
      x: v.getFloat32(o + 2, true),
      y: v.getFloat32(o + 6, true),
      z: v.getFloat32(o + 10, true),
      yaw: v.getInt16(o + 14, true) / ANGLE,
      pitch: v.getInt16(o + 16, true) / ANGLE,
      hp: v.getUint8(o + 18),
      guard: (v.getUint8(o + 19) >> 1) & 7,
      vest: !!(v.getUint8(o + 19) & 1),
    });
    o += 22;
  }
  const id = v.getUint8(o++);
  if (!id) return { tick, bodies, self: null, props: decodeProps(v, o) };
  const lastSeq = v.getUint32(o, true);
  o += 4;
  const f32 = () => {
    const x = v.getFloat32(o, true);
    o += 4;
    return x;
  };
  const x = f32();
  const y = f32();
  const z = f32();
  const vx = f32();
  const vy = f32();
  const vz = f32();
  const bits = v.getUint8(o++);
  const [t, fx, fy, fz, tx, ty, tz] = [f32(), f32(), f32(), f32(), f32(), f32(), f32()];
  const li = v.getUint8(o++);
  const cur: WeaponId = v.getUint8(o++) ? 'sniper' : 'pistol';
  const ammo = { pistol: v.getUint8(o++), sniper: v.getUint8(o++) };
  const [cooldown, reload, switching, bloom, breath] = [f32(), f32(), f32(), f32(), f32()];
  const slots = v.getUint8(o++);
  const items = [CARRY[slots & 3], CARRY[(slots >> 2) & 3]].filter((c): c is Carry => !!c);
  const sel = (slots >> 4) & 3;
  const heal = f32();
  const respawnIn = f32();
  const opening = f32();
  return {
    tick,
    bodies,
    props: decodeProps(v, o),
    self: {
      id,
      lastSeq,
      move: {
        x,
        y,
        z,
        vx,
        vy,
        vz,
        ground: !!(bits & 1),
        crouch: !!(bits & 2),
        mantle: bits & 4 ? { t: t!, fx: fx!, fy: fy!, fz: fz!, tx: tx!, ty: ty!, tz: tz! } : null,
        ladder: bits & 8 && li ? LADDERS[li - 1]!.id : null,
      },
      weapons: { cur, ammo, cooldown: cooldown!, reload: reload!, switching: switching!, bloom: bloom!, breath: breath!, items, sel, heal },
      respawnIn,
      opening,
    },
  };
}
