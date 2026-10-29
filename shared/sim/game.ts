// The authoritative simulation of the one room: players, air drops, movement, shots, bullets, damage,
// deaths, respawn delays, scores. The server steps it 60 times a second; tests drive it directly.

import { DT, MAX_PLAYERS, RULES, TICK_HZ, type WeaponId, type Zone } from '../constants';
import type { Vec3 } from '../map/geom';
import { MAP_HALF, inHole } from '../map/layout';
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
export function simulateInput(move: MoveState, w: WeaponState, inp: PlayerInput): { scoped: boolean; fired: boolean; weapon: WeaponId; spread: number } {
  const pitch = Math.max(-1.5, Math.min(1.5, inp.pitch));
  if (inp.weapon && inp.weapon !== w.cur) switchTo(w, inp.weapon);
  const scoped = inp.scope && w.cur === 'sniper' && w.switching <= 0;
  const sprinting = inp.sprint && !scoped && inp.mz > 0;
  const mi: MoveInput = { mx: inp.mx, mz: inp.mz, yaw: inp.yaw, pitch, jump: inp.jump, crouch: inp.crouch, sprint: sprinting, scoped };
  // spread is judged on the state the shot leaves from
  const moving = Math.hypot(move.vx, move.vz) > 0.5;
  const spread = spreadOf(w, { moving, sprint: isSprinting(move, sprinting), air: !move.ground, crouch: move.crouch, scoped });
  stepMove(move, mi, DT);
  tickWeapons(w, DT, scoped && inp.breath);
  if (inp.reload) startReload(w);
  const weapon = w.cur;
  let fired = false;
  // firing while sprinting is allowed, with a wide spread (the user's decision, 2026-10-29)
  if (inp.fire && !move.mantle && !move.ladder && canFire(w)) {
    fire(w);
    fired = true;
  }
  return { scoped, fired, weapon, spread };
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
}

export type GameEvent =
  | { e: 'shot'; id: number; w: WeaponId; o: Vec3; d: Vec3 }
  | { e: 'impact'; p: Vec3; body: boolean }
  | { e: 'hit'; by: number; to: number; zone: Zone; dmg: number; from: Vec3 }
  | { e: 'kill'; by: number; to: number; w: WeaponId; zone: Zone; dist: number }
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
    this.record();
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
    const r = simulateInput(p.move, p.weapons, inp);
    p.scoped = r.scoped;
    if (r.fired) this.fireShot(p, inp, r.weapon, r.spread);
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
    const wall = rayWorld(a, b);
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
      return true;
    }
    return false;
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
    if (to.hp <= 0) {
      to.hp = 0;
      to.phase = 'dead';
      to.scoped = false;
      to.respawnAt = this.tick + RULES.respawnDelay * TICK_HZ;
      to.stats.deaths++;
      if (to.bot) by.stats.botKills++;
      else by.stats.kills++;
      by.stats.score += to.bot ? RULES.score.killBot : RULES.score.killPlayer;
      if (zone === 'head') {
        by.stats.score += RULES.score.headshotBonus;
        by.stats.headshots++;
      }
      this.events.push({ e: 'kill', by: by.id, to: to.id, w: weapon, zone, dist: Math.round(dist) });
    }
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
