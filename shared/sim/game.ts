// The authoritative simulation of the one room: players, air drops, movement, shots, bullets, damage,
// deaths, respawn delays, scores. The server steps it 60 times a second; tests drive it directly.

import { DT, MAX_PLAYERS, RULES, TICK_HZ, type WeaponId, type Zone } from '../constants';
import type { Shape, Vec3 } from '../map/geom';
import { EXPLOSIVES, EXPLOSIVE_BY_SHAPE, PACK_SPOTS, blastOf } from '../map/items';
import { MAP_HALF, SHAPES, inHole } from '../map/layout';
import { fits, floorAt, rayWorld } from './collide';
import { hitBody, type Body } from './hitbox';
import { cloneMove, eyeOf, lookDir, newMoveState, stepMove, type MoveInput, type MoveState } from './move';
import { angleBetween, canFire, damageOf, fire, newWeapons, spreadOf, startReload, switchTo, tickWeapons, type WeaponState } from './weapons';

/** Is the body running at sprint speed (sprint asked for, standing, moving)? Spread uses this. */
export function isSprinting(move: MoveState, sprintAsked: boolean): boolean {
  return sprintAsked && !move.crouch && Math.hypot(move.vx, move.vz) > RULES.move.walk + 0.2;
}

/**
 * One input step for one player: movement, weapon timers, switching, reloading and firing. The server and
 * the client's prediction both call this, so a shot the client shows is a shot the server accepts.
 */
export function simulateInput(move: MoveState, w: WeaponState, inp: PlayerInput): { scoped: boolean; fired: boolean; weapon: WeaponId; spread: number; healed: boolean } {
  const pitch = Math.max(-1.5, Math.min(1.5, inp.pitch));
  if (inp.weapon && inp.weapon !== w.cur) switchTo(w, inp.weapon);
  // a health pack: used up as it starts; for a second the body is slow and cannot fire or scope
  if (inp.use && w.packs > 0 && w.heal <= 0) {
    w.packs--;
    w.heal = RULES.pack.use;
  }
  const healing = w.heal > 0;
  const scoped = inp.scope && w.cur === 'sniper' && w.switching <= 0 && !healing;
  const sprinting = inp.sprint && !scoped && inp.mz > 0 && !healing;
  const mi: MoveInput = { mx: inp.mx, mz: inp.mz, yaw: inp.yaw, pitch, jump: inp.jump, crouch: inp.crouch, sprint: sprinting, scoped, slow: healing };
  // spread is judged on the state the shot leaves from
  const moving = Math.hypot(move.vx, move.vz) > 0.5;
  const spread = spreadOf(w, { moving, sprint: isSprinting(move, sprinting), air: !move.ground, crouch: move.crouch, scoped });
  stepMove(move, mi, DT);
  const healed = tickWeapons(w, DT, scoped && inp.breath);
  if (inp.reload) startReload(w);
  const weapon = w.cur;
  let fired = false;
  // firing while sprinting is allowed, with a wide spread (the user's decision, 2026-10-29)
  if (inp.fire && !move.mantle && !move.ladder && canFire(w)) {
    fire(w);
    fired = true;
  }
  return { scoped, fired, weapon, spread, healed };
}

export type Phase = 'waiting' | 'dropping' | 'alive' | 'dead';

/** One fixed-step input from a client (or a bot). */
export interface PlayerInput {
  seq: number;
  mx: number;
  mz: number;
  yaw: number;
  pitch: number;
  jump: boolean;
  crouch: boolean;
  sprint: boolean;
  scope: boolean;
  breath: boolean;
  reload: boolean;
  weapon?: WeaponId;
  /** Use the carried health pack. */
  use?: boolean;
  /** Held to pick up a health pack (or open the cabinet it is in). */
  interact?: boolean;
  /** A shot in this step: the direction (with spread already applied) and the server tick the shooter's view showed. */
  fire?: { x: number; y: number; z: number; rt: number };
}

export interface Stats {
  score: number;
  kills: number;
  botKills: number;
  deaths: number;
  headshots: number;
}

export interface Player {
  id: number;
  name: string;
  bot: boolean;
  phase: Phase;
  move: MoveState;
  yaw: number;
  pitch: number;
  scoped: boolean;
  hp: number;
  weapons: WeaponState;
  /** Last input processed (the client replays the ones after it). */
  lastSeq: number;
  inputs: PlayerInput[];
  drop: { x: number; z: number; start: number } | null;
  /** Tick until which a freshly landed player cannot be hurt (cancelled by firing). */
  shieldUntil: number;
  /** Tick from which a dead player may drop again. */
  respawnAt: number;
  stats: Stats;
  joinedAt: number;
  /** Opening a cabinet with a health pack in it: which pack, and for how long so far. */
  opening: { pack: number; t: number } | null;
}

/** What killed someone: a gun, an explosion, or the fire one leaves. */
export type KillCause = WeaponId | 'blast' | 'fire';

export interface PackState {
  id: number;
  x: number;
  y: number;
  z: number;
  cabinet: boolean;
}

export interface BurnState {
  x: number;
  z: number;
  r: number;
  /** Tick the fire goes out. */
  until: number;
  /** Who set it (gets the kills). */
  by: number;
}

/** What a late joiner needs to know about the map's changeable things. */
export interface ItemsState {
  /** Explosives already blown up. */
  gone: number[];
  /** Hits taken so far by each explosive (by id). */
  hits: number[];
  burns: { x: number; z: number; r: number; left: number }[];
  packs: PackState[];
}

/**
 * Light props simulated by the server's physics (attached by the server; tests and the client run
 * without). The game asks it about shots and blasts and moves it each step.
 */
export interface PropWorld {
  /** The first light prop on the segment a→b: where (0..1), which, and whether it stops a bullet. */
  ray(a: Vec3, b: Vec3): { t: number; id: number; stops: boolean } | null;
  push(id: number, at: Vec3, impulse: Vec3): void;
  blast(at: Vec3, radius: number, strength: number): void;
  /** One step; bodies push the props they walk into. */
  step(bodies: { x: number; y: number; z: number; vx: number; vz: number; crouch: boolean }[]): void;
}

export type GameEvent =
  | { e: 'shot'; id: number; w: WeaponId; o: Vec3; d: Vec3 }
  | { e: 'impact'; p: Vec3; body: boolean }
  | { e: 'hit'; by: number; to: number; zone: Zone; dmg: number; from: Vec3 }
  | { e: 'kill'; by: number; to: number; w: KillCause; zone: Zone; dist: number }
  /** An explosive took its n-th hit (it hisses or leaks before the last one). */
  | { e: 'boomhit'; i: number; n: number }
  | { e: 'explode'; i: number; p: Vec3; r: number; fire: number }
  /** A health pack appeared (dropped by the dead) or was taken. */
  | { e: 'pack'; id: number; taken: boolean; x: number; y: number; z: number; cabinet: boolean; by: number }
  | { e: 'heal'; id: number; hp: number }
  | { e: 'drop'; id: number; x: number; z: number }
  | { e: 'landed'; id: number };

interface Bullet {
  owner: number;
  p: Vec3;
  v: Vec3;
  /** Ticks the targets are rewound by (what the shooter saw). */
  rewind: number;
  life: number;
}

const HISTORY = 64;
const SHAPE_BY_ID = new Map(SHAPES.map((s) => [s.id, s]));
const MAX_INPUTS_PER_TICK = 4;
const AIM_TOLERANCE = 1.5; // degrees on top of the spread, for rounding and sway

interface Frame {
  tick: number;
  bodies: Map<number, Body & { alive: boolean }>;
}

export class Game {
  tick = 0;
  readonly players = new Map<number, Player>();
  events: GameEvent[] = [];
  /** Set when scores or the player list change, so the server re-sends the ranking. */
  rankDirty = true;
  private bullets: Bullet[] = [];
  private history: Frame[] = [];
  private nextId = 1;
  // the map's changeable things (企劃 七)
  private readonly boom = EXPLOSIVES.map(() => ({ hits: 0, by: 0, gone: false }));
  private pendingBlasts: { i: number; by: number; at: number }[] = [];
  burns: BurnState[] = [];
  packs: PackState[] = PACK_SPOTS.map((s, id) => ({ id, ...s }));
  private nextPack = PACK_SPOTS.length;
  /** Light props (server physics), when the server attaches them. */
  props: PropWorld | null = null;

  get humans(): Player[] {
    return [...this.players.values()].filter((p) => !p.bot);
  }

  get full(): boolean {
    return this.humans.length >= MAX_PLAYERS;
  }

  addPlayer(name: string, bot = false, now = Date.now()): Player {
    const p: Player = {
      id: this.nextId++,
      name,
      bot,
      phase: 'waiting',
      move: newMoveState(0, 0, 0),
      yaw: 0,
      pitch: 0,
      scoped: false,
      hp: RULES.hp,
      weapons: newWeapons(),
      lastSeq: 0,
      inputs: [],
      drop: null,
      shieldUntil: 0,
      respawnAt: 0,
      stats: { score: 0, kills: 0, botKills: 0, deaths: 0, headshots: 0 },
      joinedAt: now,
      opening: null,
    };
    if (this.nextId > 250) this.nextId = 1; // ids fit in a byte; old ones are long gone by then
    while (this.players.has(this.nextId)) this.nextId++;
    this.players.set(p.id, p);
    this.rankDirty = true;
    return p;
  }

  removePlayer(id: number): Player | undefined {
    const p = this.players.get(id);
    this.players.delete(id);
    this.rankDirty = true;
    return p;
  }

  /** Can this player pick a drop point now? */
  canDrop(p: Player): boolean {
    return p.phase === 'waiting' || (p.phase === 'dead' && this.tick >= p.respawnAt);
  }

  /** Where a drop aimed at (x, z) lands: the nearest open ground (企劃 三: never inside a building). */
  landingSpot(x: number, z: number): { x: number; z: number } {
    const lim = MAP_HALF - 2;
    x = Math.max(-lim, Math.min(lim, x));
    z = Math.max(-lim, Math.min(lim, z));
    const ok = (cx: number, cz: number) => fits(cx, cz, 0, RULES.move.standHeight) && !inHole(cx, cz) && floorAt(cx, cz, 0) === 0;
    if (ok(x, z)) return { x, z };
    for (let r = 1; r < 60; r += 1) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const cx = x + Math.cos(a) * r;
        const cz = z + Math.sin(a) * r;
        if (Math.abs(cx) < lim && Math.abs(cz) < lim && ok(cx, cz)) return { x: cx, z: cz };
      }
    }
    return { x: 0, z: 40 };
  }

  /** Starts an air drop; returns false if the player may not drop now. Once chosen, the point cannot change. */
  requestDrop(p: Player, x: number, z: number): boolean {
    if (!this.canDrop(p)) return false;
    const spot = this.landingSpot(x, z);
    p.drop = { ...spot, start: this.tick };
    p.phase = 'dropping';
    p.hp = RULES.hp;
    p.weapons = newWeapons();
    p.move = newMoveState(spot.x, RULES.drop.height, spot.z);
    p.scoped = false;
    p.inputs = [];
    this.events.push({ e: 'drop', id: p.id, x: spot.x, z: spot.z });
    return true;
  }

  /** Puts a computer enemy straight on the ground (they do not air-drop), full health and ammo. */
  spawnAt(p: Player, x: number, z: number, yaw: number): void {
    p.phase = 'alive';
    p.hp = RULES.hp;
    p.weapons = newWeapons();
    p.move = newMoveState(x, 0, z);
    p.yaw = yaw;
    p.pitch = 0;
    p.scoped = false;
    p.inputs = [];
    p.drop = null;
    p.shieldUntil = 0;
  }

  invulnerable(p: Player): boolean {
    return p.phase !== 'alive' || this.tick < p.shieldUntil;
  }

  queueInput(p: Player, inp: PlayerInput): void {
    if (inp.seq <= p.lastSeq) return;
    if (p.inputs.length > 30) p.inputs.shift(); // a client far ahead gets trimmed
    p.inputs.push(inp);
  }

  step(): void {
    this.tick++;
    for (const p of this.players.values()) this.stepPlayer(p);
    this.stepBullets();
    this.stepBlasts();
    this.props?.step([...this.players.values()].filter((p) => p.phase === 'alive').map((p) => ({ x: p.move.x, y: p.move.y, z: p.move.z, vx: p.move.vx, vz: p.move.vz, crouch: p.move.crouch })));
    this.record();
  }

  itemsState(): ItemsState {
    return {
      gone: this.boom.flatMap((b, i) => (b.gone ? [i] : [])),
      hits: this.boom.map((b) => b.hits),
      burns: this.burns.map((b) => ({ x: b.x, z: b.z, r: b.r, left: (b.until - this.tick) / TICK_HZ })),
      packs: this.packs.map((p) => ({ ...p })),
    };
  }

  /** Is this explosive still there? */
  explosiveAlive(i: number): boolean {
    return !this.boom[i]!.gone;
  }

  /** Takes and clears the events of the last steps. */
  drainEvents(): GameEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  // ---- players ----------------------------------------------------------------------------

  private stepPlayer(p: Player): void {
    if (p.phase === 'dropping' && p.drop) {
      const k = Math.min(1, (this.tick - p.drop.start) / (RULES.drop.duration * TICK_HZ));
      const ease = 1 - (1 - k) * (1 - k);
      p.move.x = p.drop.x;
      p.move.z = p.drop.z;
      p.move.y = RULES.drop.height * (1 - ease);
      // look around while falling (the latest input's view), but nothing else
      const last = p.inputs.at(-1);
      if (last) {
        p.yaw = last.yaw;
        p.pitch = last.pitch;
        p.lastSeq = last.seq;
      }
      p.inputs = [];
      if (k >= 1) {
        p.phase = 'alive';
        p.move = newMoveState(p.drop.x, 0, p.drop.z);
        p.shieldUntil = this.tick + RULES.drop.landingShield * TICK_HZ;
        p.drop = null;
        this.events.push({ e: 'landed', id: p.id });
      }
      return;
    }
    if (p.phase !== 'alive') {
      const last = p.inputs.at(-1);
      if (last) p.lastSeq = last.seq;
      p.inputs = [];
      return;
    }
    const n = Math.min(MAX_INPUTS_PER_TICK, p.inputs.length);
    for (let i = 0; i < n; i++) this.applyInput(p, p.inputs.shift()!);
  }

  private applyInput(p: Player, inp: PlayerInput): void {
    p.lastSeq = inp.seq;
    p.yaw = inp.yaw;
    p.pitch = Math.max(-1.5, Math.min(1.5, inp.pitch));
    // a pack is not wasted on full health (the client does not ask then either)
    if (inp.use && p.hp >= RULES.hp) inp = { ...inp, use: false };
    const r = simulateInput(p.move, p.weapons, inp);
    p.scoped = r.scoped;
    if (r.fired) this.fireShot(p, inp, r.weapon, r.spread);
    if (r.healed) {
      p.hp = Math.min(RULES.hp, p.hp + RULES.pack.heal);
      this.events.push({ e: 'heal', id: p.id, hp: p.hp });
    }
    this.interact(p, !!inp.interact);
  }

  /** Holding the interact key by a health pack: picks it up, or opens its cabinet first. */
  private interact(p: Player, held: boolean): void {
    const near = held && p.weapons.packs < RULES.pack.carry ? this.packNear(p) : null;
    if (!near) {
      p.opening = null;
      return;
    }
    if (near.cabinet) {
      if (p.opening?.pack !== near.id) p.opening = { pack: near.id, t: 0 };
      p.opening.t += DT;
      if (p.opening.t < RULES.pack.openCabinet) return;
    }
    p.opening = null;
    this.packs = this.packs.filter((k) => k !== near);
    p.weapons.packs++;
    this.events.push({ e: 'pack', id: near.id, taken: true, x: near.x, y: near.y, z: near.z, cabinet: near.cabinet, by: p.id });
  }

  /** The health pack within reach of the player, if any. */
  packNear(p: Player): PackState | null {
    let best: PackState | null = null;
    let bd: number = RULES.pack.reach;
    for (const k of this.packs) {
      const d = Math.hypot(k.x - p.move.x, k.z - p.move.z);
      if (d <= bd && Math.abs(k.y - p.move.y) < 2) {
        bd = d;
        best = k;
      }
    }
    return best;
  }

  private eye(p: Player): Vec3 {
    return { x: p.move.x, y: p.move.y + eyeOf(p.move), z: p.move.z };
  }

  private fireShot(p: Player, inp: PlayerInput, weapon: WeaponId, spread: number): void {
    const f = inp.fire!;
    const aim = lookDir(p.yaw, p.pitch);
    let d = { x: f.x, y: f.y, z: f.z };
    const len = Math.hypot(d.x, d.y, d.z);
    d = len > 1e-6 ? { x: d.x / len, y: d.y / len, z: d.z / len } : aim;
    const W = RULES.weapons;
    const sway = weapon === 'sniper' ? (p.scoped ? W.sniper.sway : 0) : W.pistol.sway * W.pistol.swayMove;
    if (angleBetween(d, aim) > spread + sway + AIM_TOLERANCE) d = aim; // out of the cone: not believed
    p.shieldUntil = 0; // firing ends the landing shield
    const rewind = Math.max(0, Math.min(Math.round(RULES.maxRewind * TICK_HZ), this.tick - f.rt));
    const o = this.eye(p);
    this.events.push({ e: 'shot', id: p.id, w: weapon, o, d });
    if (weapon === 'pistol') {
      const range = 200;
      this.trace(p, o, { x: o.x + d.x * range, y: o.y + d.y * range, z: o.z + d.z * range }, rewind, weapon, o);
    } else {
      const v = RULES.weapons.sniper.muzzleSpeed;
      this.bullets.push({ owner: p.id, p: o, v: { x: d.x * v, y: d.y * v, z: d.z * v }, rewind, life: RULES.weapons.sniper.maxRange / v });
    }
  }

  /** Follows a segment of a shot: hits the first body or wall. Returns true when the shot stopped. */
  private trace(shooter: Player, a: Vec3, b: Vec3, rewind: number, weapon: WeaponId, origin: Vec3): boolean {
    let wall: { t: number; shape: Shape | null; prop?: number } | null = rayWorld(a, b);
    // a light prop in the way: it gets a knock; wooden ones and barrels stop the bullet
    const prop = this.props?.ray(a, b);
    if (prop && (!wall || prop.t < wall.t)) {
      const at = { x: a.x + (b.x - a.x) * prop.t, y: a.y + (b.y - a.y) * prop.t, z: a.z + (b.z - a.z) * prop.t };
      const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) || 1;
      const k = weapon === 'sniper' ? 6 : 2;
      this.props!.push(prop.id, at, { x: ((b.x - a.x) / len) * k, y: ((b.y - a.y) / len) * k, z: ((b.z - a.z) / len) * k });
      if (prop.stops) wall = { t: prop.t, shape: null, prop: prop.id };
    }
    const frame = this.frameAt(this.tick - rewind);
    let best: { t: number; zone: Zone; target: Player } | null = null;
    for (const target of this.players.values()) {
      if (target === shooter || target.phase !== 'alive') continue;
      const body = frame.bodies.get(target.id);
      if (!body || !body.alive) continue;
      const h = hitBody(a, b, body);
      if (h && (!wall || h.t < wall.t) && (!best || h.t < best.t)) best = { ...h, target };
    }
    if (best) {
      const p = { x: a.x + (b.x - a.x) * best.t, y: a.y + (b.y - a.y) * best.t, z: a.z + (b.z - a.z) * best.t };
      this.events.push({ e: 'impact', p, body: true });
      this.damage(shooter, best.target, weapon, best.zone, Math.hypot(p.x - origin.x, p.y - origin.y, p.z - origin.z), origin);
      return true;
    }
    if (wall) {
      const p = { x: a.x + (b.x - a.x) * wall.t, y: a.y + (b.y - a.y) * wall.t, z: a.z + (b.z - a.z) * wall.t };
      this.events.push({ e: 'impact', p, body: false });
      const ex = wall.shape ? EXPLOSIVE_BY_SHAPE.get(wall.shape.id) : undefined;
      if (ex) this.hitExplosive(ex.id, shooter.id);
      return true;
    }
    return false;
  }

  // ---- explosives (企劃 七) -----------------------------------------------------------------

  private hitExplosive(i: number, by: number): void {
    const st = this.boom[i]!;
    if (st.gone) return;
    st.hits++;
    st.by = by;
    this.events.push({ e: 'boomhit', i, n: st.hits });
    if (st.hits >= RULES.blastHits) this.queueBlast(i, by, 0);
  }

  private queueBlast(i: number, by: number, delay: number): void {
    if (this.boom[i]!.gone || this.pendingBlasts.some((b) => b.i === i)) return;
    this.pendingBlasts.push({ i, by, at: this.tick + Math.round(delay * TICK_HZ) });
  }

  private stepBlasts(): void {
    if (this.pendingBlasts.length) {
      const due = this.pendingBlasts.filter((b) => b.at <= this.tick);
      this.pendingBlasts = this.pendingBlasts.filter((b) => b.at > this.tick);
      for (const b of due) this.explode(b.i, b.by);
    }
    // fires: 10 damage a second, dealt every half second to anyone standing in them
    if (this.burns.length && this.tick % (TICK_HZ / 2) === 0) {
      for (const f of this.burns) {
        for (const p of this.players.values()) {
          if (p.phase !== 'alive' || p.move.y > 1.5 || Math.hypot(p.move.x - f.x, p.move.z - f.z) > f.r) continue;
          this.harm(f.by, p, RULES.burn.perSecond / 2, { x: f.x, y: 0.5, z: f.z }, 'fire');
        }
      }
    }
    this.burns = this.burns.filter((f) => f.until > this.tick);
  }

  /** Horizontal radius of an explosive's body (blasts and chains are measured from its surface). */
  private bodyRadius(i: number): number {
    const s = SHAPE_BY_ID.get(EXPLOSIVES[i]!.shape);
    if (!s) return 0.3;
    return s.shape === 'cyl' ? s.r : Math.max(s.w, s.d) / 2;
  }

  private explode(i: number, by: number): void {
    const st = this.boom[i]!;
    if (st.gone) return;
    st.gone = true;
    const ex = EXPLOSIVES[i]!;
    const b = blastOf(ex);
    const r0 = this.bodyRadius(i);
    const y0 = ex.top - (SHAPE_BY_ID.get(ex.shape)?.h ?? 1);
    const centre = { x: ex.x, y: Math.min(ex.top, y0 + 1.5), z: ex.z };
    this.events.push({ e: 'explode', i, p: centre, r: b.radius, fire: b.fire });
    for (const p of this.players.values()) {
      if (p.phase !== 'alive') continue;
      const chest = { x: p.move.x, y: p.move.y + (p.move.crouch ? 0.7 : 1.0), z: p.move.z };
      const dx = chest.x - ex.x;
      const dz = chest.z - ex.z;
      const flat = Math.hypot(dx, dz);
      const dy = chest.y - Math.max(y0, Math.min(ex.top, chest.y));
      const d = Math.hypot(Math.max(0, flat - r0), dy);
      if (d > b.radius) continue;
      let dmg = b.centre - (b.centre - b.edge) * (d / b.radius);
      // from just outside the body towards the victim: a wall in between soaks most of it
      const k = (r0 + 0.15) / (flat || 1);
      const from = { x: ex.x + dx * k, y: Math.max(y0 + 0.2, Math.min(ex.top - 0.1, chest.y)), z: ex.z + dz * k };
      if (flat > r0 + 0.15 && rayWorld(from, chest)) dmg *= RULES.blastThroughWall;
      this.harm(by, p, Math.round(dmg), centre, 'blast');
    }
    // chain: explosives within reach go off one after another
    for (const other of EXPLOSIVES) {
      if (other.id === i || this.boom[other.id]!.gone) continue;
      const gap = Math.hypot(other.x - ex.x, other.z - ex.z) - this.bodyRadius(other.id) - r0;
      if (gap <= b.radius) this.queueBlast(other.id, by, RULES.chainDelay);
    }
    this.burns.push({ x: ex.x, z: ex.z, r: r0 + b.fire, until: this.tick + RULES.burn.seconds * TICK_HZ, by });
    this.props?.blast(centre, RULES.blastPush, b.centre);
  }

  /** Damage from an explosion or a fire (no hit zones, no hit score). */
  private harm(byId: number, to: Player, dmg: number, from: Vec3, cause: 'blast' | 'fire'): void {
    if (this.invulnerable(to) || dmg <= 0) return;
    to.hp -= dmg;
    this.events.push({ e: 'hit', by: byId, to: to.id, zone: 'torso', dmg, from });
    if (to.hp <= 0) this.kill(this.players.get(byId) ?? null, to, cause, 'torso', Math.hypot(from.x - to.move.x, from.z - to.move.z));
    this.rankDirty = true;
  }

  /** A death: stats, scores (none for killing yourself), the kill event, and the pack it carried. */
  private kill(by: Player | null, to: Player, cause: KillCause, zone: Zone, dist: number): void {
    to.hp = 0;
    to.phase = 'dead';
    to.scoped = false;
    to.opening = null;
    to.respawnAt = this.tick + RULES.respawnDelay * TICK_HZ;
    to.stats.deaths++;
    if (by && by !== to) {
      if (to.bot) by.stats.botKills++;
      else by.stats.kills++;
      by.stats.score += to.bot ? RULES.score.killBot : RULES.score.killPlayer;
      if (zone === 'head' && (cause === 'pistol' || cause === 'sniper')) {
        by.stats.score += RULES.score.headshotBonus;
        by.stats.headshots++;
      }
    }
    // the carried health pack falls where its owner died, for anyone to take (企劃 七)
    if (to.weapons.packs > 0) {
      to.weapons.packs = 0;
      const k: PackState = { id: this.nextPack++, x: to.move.x, y: to.move.y, z: to.move.z, cabinet: false };
      this.packs.push(k);
      this.events.push({ e: 'pack', id: k.id, taken: false, x: k.x, y: k.y, z: k.z, cabinet: false, by: to.id });
    }
    this.events.push({ e: 'kill', by: by?.id ?? 0, to: to.id, w: cause, zone, dist: Math.round(dist) });
  }

  private stepBullets(): void {
    const g = RULES.weapons.sniper.gravity;
    this.bullets = this.bullets.filter((bl) => {
      const shooter = this.players.get(bl.owner);
      if (!shooter) return false;
      const a = bl.p;
      bl.v.y -= g * DT;
      const b = { x: a.x + bl.v.x * DT, y: a.y + bl.v.y * DT, z: a.z + bl.v.z * DT };
      bl.p = b;
      bl.life -= DT;
      // the origin of the shot is where the shooter stood; distance counts from there
      if (this.trace(shooter, a, b, bl.rewind, 'sniper', a)) return false;
      return bl.life > 0 && Math.abs(b.x) < MAP_HALF + 50 && Math.abs(b.z) < MAP_HALF + 50 && b.y > -5;
    });
  }

  private damage(by: Player, to: Player, weapon: WeaponId, zone: Zone, dist: number, from: Vec3): void {
    if (this.invulnerable(to)) return;
    const dmg = damageOf(weapon, zone, dist);
    to.hp -= dmg;
    by.stats.score += RULES.score.hit[zone];
    this.events.push({ e: 'hit', by: by.id, to: to.id, zone, dmg, from });
    if (to.hp <= 0) this.kill(by, to, weapon, zone, dist);
    this.rankDirty = true;
  }

  // ---- lag compensation -------------------------------------------------------------------

  private bodies(): Map<number, Body & { alive: boolean }> {
    const bodies = new Map<number, Body & { alive: boolean }>();
    for (const p of this.players.values()) {
      bodies.set(p.id, { x: p.move.x, y: p.move.y, z: p.move.z, yaw: p.yaw, crouch: p.move.crouch, alive: p.phase === 'alive' });
    }
    return bodies;
  }

  private record(): void {
    this.history[this.tick % HISTORY] = { tick: this.tick, bodies: this.bodies() };
  }

  /** Where everyone was at a past tick (recorded at the end of that tick), or right now. */
  private frameAt(tick: number): Frame {
    if (tick < this.tick) {
      const f = this.history[((tick % HISTORY) + HISTORY) % HISTORY];
      if (f && f.tick === tick) return f;
    }
    return { tick: this.tick, bodies: this.bodies() };
  }

  /** Copy of a player's movement for snapshots. */
  moveOf(p: Player): MoveState {
    return cloneMove(p.move);
  }

  ranking(): { id: number; name: string; bot: boolean; stats: Stats }[] {
    return [...this.players.values()]
      .filter((p) => !p.bot)
      .map((p) => ({ id: p.id, name: p.name, bot: p.bot, stats: { ...p.stats } }))
      .sort((a, b) => b.stats.score - a.stats.score || b.stats.kills - a.stats.kills);
  }
}
