// Computer enemies (企劃 五). They play by the players' rules: the same guns, collisions and sight
// lines, inputs queued like a client's, and they only know what they have seen or heard. They patrol,
// go to look at noises, fight from cover (hide, peek and shoot, move on), pull back when hurt, search
// where they last saw someone, and aim with a human-like error so they threaten without being sure
// shots ("會威脅你、但打得贏"). Each keeps to a home zone, and the players are shared out: only a few
// go after any one player, so a lone sniper does not pull in all ten and a later player gets some.
// All their randomness comes from one seeded generator, so tests repeat.

import { DT, RULES, TICK_HZ, type WeaponId } from '../constants';
import type { Vec3 } from '../map/geom';
import { EXPLOSIVES } from '../map/items';
import { MAP_HALF, ZONES } from '../map/layout';
import { sightClear } from './collide';
import type { Game, GameEvent, Player, PlayerInput } from './game';
import { isSprinting } from './game';
import { basis, eyeOf, lookDir } from './move';
import { CELL, centreOf, coverNear, findPath, free, freeAt, N, nearestFree, type Point } from './nav';
import { spreadDir, spreadOf } from './weapons';

const B = RULES.bots;
const deg = Math.PI / 180;
/** Decisions run at 10 Hz, spread over the ticks so the bots do not all think at once. */
const THINK_EVERY = Math.round(TICK_HZ / 10);

type Mode = 'patrol' | 'alert' | 'engage' | 'search';

export function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dist2 = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const angleDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const yawTo = (dx: number, dz: number) => Math.atan2(-dx, -dz);

/** A bot's home zone: a band of the map from west to east, the whole depth north to south. */
export interface Home {
  x0: number;
  x1: number;
}
type ZoneName = keyof typeof B.home;
const HOMES: Record<ZoneName, Home> = {
  city: { x0: -MAP_HALF, x1: ZONES.cityEastX },
  yard: { x0: ZONES.cityEastX, x1: ZONES.factoryWestX },
  factory: { x0: ZONES.factoryWestX, x1: MAP_HALF },
};

/** Home zones for `n` bots: each in turn goes to the zone furthest behind its share. */
function homesFor(n: number): Home[] {
  const zones = Object.keys(B.home) as ZoneName[];
  const total = zones.reduce((s, z) => s + B.home[z], 0);
  const given = Object.fromEntries(zones.map((z) => [z, 0])) as Record<ZoneName, number>;
  const out: Home[] = [];
  for (let i = 0; i < n; i++) {
    const behind = (z: ZoneName) => (B.home[z] * (i + 1)) / total - given[z];
    const z = zones.reduce((a, b) => (behind(b) > behind(a) ? b : a));
    given[z]++;
    out.push(HOMES[z]);
  }
  return out;
}

export interface BotOptions {
  count?: number;
  seed?: number;
  /** Test switch: the bots do not walk (they still look, aim and shoot). */
  stationary?: boolean;
}

/** Keeps the computer enemies in the room: spawns, respawns, and runs their brains before each step. */
export class BotDirector {
  readonly brains: Brain[] = [];
  readonly rand: () => number;
  /** Path searches left this tick (each costs up to a few ms). */
  private pathBudget = 0;

  constructor(
    readonly game: Game,
    readonly opts: BotOptions = {},
  ) {
    this.rand = mulberry(opts.seed ?? 1208);
    const homes = homesFor(opts.count ?? B.count);
    for (const [i, home] of homes.entries()) this.brains.push(new Brain(this, game.addPlayer(B.name, true), i, home));
  }

  /** Before each game step: think, then queue this step's input for every bot. */
  update(): void {
    this.pathBudget = 1;
    for (const b of this.brains) b.tick();
  }

  /**
   * After each step: shots heard and hits taken. Of those who hear a shot, the ones already after the
   * shooter update where; the nearest free ones go to look while the shooter has room for more; the
   * rest only look that way.
   */
  hear(events: GameEvent[]): void {
    for (const e of events) {
      if (e.e === 'shot') {
        const shooter = this.game.players.get(e.id);
        if (!shooter || shooter.bot) continue;
        const range = e.w === 'sniper' ? B.hearing.sniper : B.hearing.pistol;
        const near = this.brains.filter((b) => b.alive && dist2(b.p.move, e.o) <= range).sort((a, b) => dist2(a.p.move, e.o) - dist2(b.p.move, e.o));
        let sent = 0;
        for (const b of near) {
          if (b.huntsFor(shooter.id)) b.noise(e.o, 8, shooter.id);
          else if (b.mode === 'patrol' && sent < B.hunt.perNoise && this.hunters(shooter.id) < this.huntCap() && b.withinLeash(e.o)) {
            b.noise(e.o, 8, shooter.id);
            sent++;
          } else b.glance(e.o);
        }
      } else if (e.e === 'hit') {
        const b = this.brains.find((x) => x.p.id === e.to);
        const by = this.game.players.get(e.by);
        if (b?.alive && by && !by.bot) b.shotBy(by, e.from);
      }
    }
  }

  /** Removes the bots from the game (the room is closing). */
  dispose(): void {
    for (const b of this.brains) this.game.removePlayer(b.p.id);
    this.brains.length = 0;
  }

  path(a: Point, b: Point): Point[] | null | 'later' {
    if (this.pathBudget <= 0) return 'later';
    this.pathBudget--;
    // around fires (企劃 五): a fire's cells are closed to the search while it burns
    const fires = this.game.burns;
    const avoid = fires.length ? (x: number, z: number) => fires.some((f) => Math.hypot(x - f.x, z - f.z) <= f.r + 1) : undefined;
    return findPath(a, b, 8000, avoid);
  }

  /** Players who can be fought: alive humans. */
  targets(): Player[] {
    return this.game.humans.filter((h) => h.phase === 'alive');
  }

  /** How many bots are after this player (going to a noise they made, fighting or searching for them). */
  hunters(id: number): number {
    let n = 0;
    for (const b of this.brains) if (b.huntsFor(id)) n++;
    return n;
  }

  /** How many may go after one player: the bots shared evenly among the players in the room, within limits. */
  huntCap(): number {
    const share = Math.ceil(this.brains.length / Math.max(1, this.game.humans.length));
    return Math.max(B.hunt.min, Math.min(B.hunt.max, share));
  }

  /**
   * A respawn point: open ground at least 40 m from every player and out of their sight, in the bot's
   * home zone if one there will do.
   */
  spawnPoint(home?: Home): Point {
    const people = this.game.humans.filter((h) => h.phase === 'alive' || h.phase === 'dropping');
    // the first spot that meets every rule (sight rays only for spots far enough: they are the
    // expensive part); failing that, the farthest spot nobody sees
    const seen = (p: Point) => people.some((h) => sightClear({ x: h.move.x, y: h.move.y + eyeOf(h.move), z: h.move.z }, { x: p.x, y: 1.6, z: p.z }));
    const tried: { p: Point; near: number }[] = [];
    const g0 = home ? Math.floor((home.x0 + MAP_HALF) / CELL) : 0;
    const gn = home ? Math.floor((home.x1 - home.x0) / CELL) : N;
    for (let i = 0; i < 80; i++) {
      // the first 60 tries in the home zone, the rest anywhere
      const c = home && i < 60 ? Math.floor(this.rand() * N) * N + g0 + Math.floor(this.rand() * gn) : Math.floor(this.rand() * N * N);
      if (!free(c)) continue;
      const p = centreOf(c);
      const near = people.length ? Math.min(...people.map((h) => dist2(h.move, p))) : Infinity;
      if (near >= B.spawnAway && !this.brains.some((b) => b.alive && dist2(b.p.move, p) < 8) && !seen(p)) return p;
      tried.push({ p, near });
    }
    tried.sort((a, b) => b.near - a.near);
    return tried.slice(0, 6).find((t) => !seen(t.p))?.p ?? centreOf(nearestFree(0, 40));
  }
}

export class Brain {
  mode: Mode = 'patrol';
  /** The player being fought, and when and where they were last seen. */
  target: Player | null = null;
  seenTick = -1;
  lastSeen: Vec3 | null = null;
  /** Glimpse build-up per player id (1 = confirmed). */
  readonly awareness = new Map<number, number>();
  /** Where a noise came from, when, and who made it. */
  private heard: Point | null = null;
  private heardTick = -1;
  private heardFrom = -1;
  /** Who shot it last, and when. */
  private hitBy: { id: number; tick: number } | null = null;
  /** Shot from elsewhere mid-fight: look that way until then. */
  private turnTo: { at: Point; until: number } | null = null;
  /** No stopping to look at far shots before this tick. */
  private calmUntil = 0;
  private path: Point[] = [];
  private goal: Point | null = null;
  private waitUntil = 0;
  private deadAt = -1;
  private seq = 0;
  private yaw = 0;
  private pitch = 0;
  /** Look direction wanted (smoothed towards each tick). */
  private wantYaw = 0;
  private wantPitch = 0;
  // fighting
  private reactUntil = 0;
  private nextShot = 0;
  private scopedSince = -1;
  private cover: { hide: Point; peek: Point; low: boolean } | null = null;
  private peeking = false;
  private phaseUntil = 0;
  private peeks = 0;
  private strafe = 1;
  /** Shots in a row at the same target from about the same place (each one steadier). */
  private streak: { n: number; from: Point } | null = null;
  private crouch = false;
  private reload = false;
  /** This peek it shoots the explosive by the target instead of the target (企劃 五: 20 %). */
  private aimBarrel: number | null = null;
  private weapon: WeaponId = 'pistol';
  /** Shot statistics (for the acceptance tests). */
  readonly stats = { shots: 0, confirmed: 0 };

  constructor(
    private readonly d: BotDirector,
    readonly p: Player,
    private readonly slot: number,
    readonly home: Home,
  ) {}

  get alive(): boolean {
    return this.p.phase === 'alive';
  }

  private get tickNow(): number {
    return this.d.game.tick;
  }

  private rand(): number {
    return this.d.rand();
  }

  private between([a, b]: readonly number[]): number {
    return a! + (b! - a!) * this.rand();
  }

  // ---- outside events -----------------------------------------------------------------------

  /** A shot or footsteps of player `from` from around `at` (the bot only knows roughly where). */
  noise(at: Point, blur: number, from: number): void {
    if (this.mode === 'engage' && this.target && this.tickNow - this.seenTick < TICK_HZ) return;
    this.heard = { x: at.x + (this.rand() - 0.5) * 2 * blur, z: at.z + (this.rand() - 0.5) * 2 * blur };
    this.heardTick = this.tickNow;
    this.heardFrom = from;
    if (this.mode === 'patrol' || this.mode === 'search') this.setMode('alert');
  }

  /** A shot heard but left to others: stop and look that way for a moment (at most every 8 s). */
  glance(at: Point): void {
    if (this.mode !== 'patrol' || this.tickNow < this.calmUntil) return;
    this.calmUntil = this.tickNow + 8 * TICK_HZ;
    this.path = [];
    this.goal = null;
    this.waitUntil = this.tickNow + this.between([1.5, 3]) * TICK_HZ;
    this.wantYaw = yawTo(at.x - this.p.move.x, at.z - this.p.move.z);
  }

  /** Hit by a player: turn to where it came from, half-way to spotting them. */
  shotBy(by: Player, from: Vec3): void {
    this.awareness.set(by.id, Math.max(this.awareness.get(by.id) ?? 0, 0.6));
    this.hitBy = { id: by.id, tick: this.tickNow };
    // fighting someone else: look for the new shooter for a moment (the fight would keep its eyes on the old one)
    if (this.mode === 'engage' && this.target !== by) this.turnTo = { at: { x: from.x, z: from.z }, until: this.tickNow + B.hunt.turnFor * TICK_HZ };
    this.noise(from, 3, by.id);
    this.wantYaw = yawTo(from.x - this.p.move.x, from.z - this.p.move.z);
  }

  /** Is it after this player (going to a noise they made, fighting or searching for them)? */
  huntsFor(id: number): boolean {
    if (!this.alive) return false;
    if (this.mode === 'alert') return this.heardFrom === id;
    return (this.mode === 'engage' || this.mode === 'search') && this.target?.id === id;
  }

  /** Is this spot within the leash of its home zone? */
  withinLeash(p: Point): boolean {
    return Math.max(0, this.home.x0 - p.x, p.x - this.home.x1) <= B.hunt.leash;
  }

  // ---- every tick ---------------------------------------------------------------------------

  tick(): void {
    const g = this.d.game;
    const p = this.p;
    if (p.phase !== 'alive') {
      if (p.phase === 'dead' && this.deadAt < 0) this.deadAt = g.tick;
      const ready = p.phase === 'waiting' || (p.phase === 'dead' && g.tick - this.deadAt >= B.respawn * TICK_HZ);
      if (ready) this.respawn();
      return;
    }
    if (this.seq === 0) {
      // first step alive (placed by the game, or by a test): take over its facing
      this.yaw = this.wantYaw = p.yaw;
      this.pitch = this.wantPitch = p.pitch;
    }
    if ((g.tick + this.slot) % THINK_EVERY === 0) this.think();
    this.steer();
  }

  private respawn(): void {
    const at = this.d.spawnPoint(this.home);
    const yaw = this.rand() * Math.PI * 2;
    this.d.game.spawnAt(this.p, at.x, at.z, yaw);
    this.yaw = this.wantYaw = yaw;
    this.pitch = this.wantPitch = 0;
    this.deadAt = -1;
    this.target = null;
    this.lastSeen = null;
    this.heardFrom = -1;
    this.hitBy = null;
    this.turnTo = null;
    this.awareness.clear();
    this.cover = null;
    this.path = [];
    this.goal = null;
    this.setMode('patrol');
  }

  private setMode(m: Mode): void {
    if (this.mode === m) return;
    this.mode = m;
    this.path = [];
    this.goal = null;
    this.waitUntil = 0;
    this.peeking = false;
    this.crouch = false;
    if (m !== 'engage') {
      this.cover = null;
      this.scopedSince = -1;
    }
  }

  private eye(): Vec3 {
    const m = this.p.move;
    return { x: m.x, y: m.y + eyeOf(m), z: m.z };
  }

  // ---- 10 Hz: perception and decisions -------------------------------------------------------

  /** Can the bot see this player now (field of view, range, head, chest or feet in sight)? */
  canSee(h: Player): boolean {
    const e = this.eye();
    const dx = h.move.x - e.x;
    const dz = h.move.z - e.z;
    const d = Math.hypot(dx, dz);
    if (d > B.sight.range) return false;
    if (d > 2 && Math.abs(angleDiff(yawTo(dx, dz), this.yaw)) > (B.sight.fov / 2) * deg) return false;
    const top = h.move.y + eyeOf(h.move);
    for (const y of [top + 0.1, h.move.y + (top - h.move.y) * 0.6, h.move.y + 0.3]) {
      if (sightClear(e, { x: h.move.x, y, z: h.move.z })) return true;
    }
    return false;
  }

  /** Seconds of looking it takes to be sure of what it sees. */
  private confirmTime(h: Player): number {
    const d = dist2(this.p.move, h.move);
    let t = B.confirm.near + (B.confirm.far - B.confirm.near) * Math.min(1, d / 100);
    if (h.move.crouch) t *= B.confirm.crouch;
    if (Math.hypot(h.move.vx, h.move.vz) < 0.5) t *= B.confirm.still;
    return t;
  }

  private shotByLately(h: Player): boolean {
    return this.hitBy?.id === h.id && this.tickNow - this.hitBy.tick < B.hunt.hitMemory * TICK_HZ;
  }

  /**
   * May it take this player on? Yes if it is already after them, or there is room among their hunters;
   * over that, only from close by or after being shot by them.
   */
  private mayHunt(h: Player): boolean {
    if (this.huntsFor(h.id) || this.d.hunters(h.id) < this.d.huntCap()) return true;
    return dist2(h.move, this.p.move) <= B.hunt.contact || this.shotByLately(h);
  }

  /** Lower is the better one to fight: near, few others on them, the one it fights; whoever just shot it first. */
  private targetScore(h: Player): number {
    let s = dist2(h.move, this.p.move) + B.hunt.crowd * (this.d.hunters(h.id) - (this.huntsFor(h.id) ? 1 : 0));
    if (h === this.target) s -= B.hunt.stick;
    if (this.shotByLately(h)) s -= 1e6;
    return s;
  }

  private think(): void {
    const g = this.d.game;
    const dt = THINK_EVERY / TICK_HZ;
    // sight: of the players confirmed in view it may take on, fight the best one
    let seen: Player | null = null;
    let best = Infinity;
    for (const h of this.d.targets()) {
      const sees = this.canSee(h);
      let a = this.awareness.get(h.id) ?? 0;
      a = sees ? a + dt / this.confirmTime(h) : Math.max(0, a - dt * 0.3);
      this.awareness.set(h.id, a);
      if (!sees || a < 1 || !this.mayHunt(h)) continue;
      const s = this.targetScore(h);
      if (s < best) {
        best = s;
        seen = h;
      }
    }
    const seeTarget = !!seen;
    if (seen) {
      if (seen !== this.target || this.mode !== 'engage') {
        this.target = seen;
        this.stats.confirmed++;
        this.reactUntil = g.tick + this.between(B.reaction) * TICK_HZ;
        this.streak = null;
        this.turnTo = null;
        this.setMode('engage');
      }
      this.seenTick = g.tick;
      this.lastSeen = { x: seen.move.x, y: seen.move.y, z: seen.move.z };
    }
    // footsteps
    if (this.mode !== 'engage') {
      for (const h of this.d.targets()) {
        const speed = Math.hypot(h.move.vx, h.move.vz);
        const d = dist2(h.move, this.p.move);
        const loud = speed > RULES.move.walk + 0.5 ? B.hearing.sprint : speed > 1 && !h.move.crouch ? B.hearing.walk : 0;
        if (d < loud) this.noise(h.move, 2, h.id);
      }
    }
    // forget
    for (const [id, a] of this.awareness) if (a <= 0 && id !== this.target?.id) this.awareness.delete(id);
    if (this.target && (this.target.phase !== 'alive' || !g.players.has(this.target.id))) {
      this.target = null;
      this.setMode(this.lastSeen ? 'search' : 'patrol');
    }
    const lostFor = (g.tick - this.seenTick) / TICK_HZ;
    if (this.mode === 'engage' && !seeTarget && lostFor > 1.5) this.setMode('search');
    if (this.mode === 'search' && lostFor > B.searchFor) {
      this.target = null;
      this.setMode('patrol');
    }
    if (lostFor > B.memory) this.lastSeen = null;
    if (this.mode === 'alert' && (g.tick - this.heardTick) / TICK_HZ > 12) this.setMode('patrol');
    // a noise or a last sighting too far out of its zone is left to the bots there
    const away = this.mode === 'alert' ? this.heard : this.mode === 'search' ? this.lastSeen : null;
    if (away && !this.withinLeash(away)) {
      this.target = null;
      this.setMode('patrol');
    }

    // standing in a fire comes first: straight out of it
    const exit = this.fireExit();
    if (exit && !this.d.opts.stationary) {
      this.path = [exit];
      return;
    }
    if (this.mode === 'engage') this.planFight(seeTarget);
    else this.planWalk();
  }

  /** Patrol, check a noise, or search the last place someone was seen. */
  private planWalk(): void {
    const g = this.d.game;
    this.crouch = false;
    this.weapon = 'pistol';
    this.reload = this.p.weapons.ammo[this.p.weapons.cur] < 4;
    if (this.path.length || g.tick < this.waitUntil) return;
    const here = this.p.move;
    let goal: Point | null = null;
    if (this.mode === 'alert' && this.heard) goal = dist2(here, this.heard) > 3 ? this.heard : null;
    else if (this.mode === 'search' && this.lastSeen) goal = dist2(here, this.lastSeen) > 3 ? this.lastSeen : null;
    if (!goal) {
      if (this.goal) {
        // arrived: look around for a moment
        this.goal = null;
        this.waitUntil = g.tick + this.between([1, 3]) * TICK_HZ;
        this.wantYaw = this.yaw + (this.rand() - 0.5) * Math.PI;
        if (this.mode === 'alert') this.setMode('patrol');
        return;
      }
      goal = this.patrolGoal(here);
      if (!freeAt(goal.x, goal.z)) return; // try another next time
    }
    this.go(goal);
  }

  /** A spot 15–50 m away kept inside the home zone; from outside it, any spot in it not far north or south. */
  private patrolGoal(here: Point): Point {
    const { x0, x1 } = this.home;
    if (here.x < x0 || here.x > x1) return { x: x0 + 4 + this.rand() * (x1 - x0 - 8), z: here.z + (this.rand() - 0.5) * 60 };
    const a = this.rand() * Math.PI * 2;
    const r = 15 + this.rand() * 35;
    return { x: Math.max(x0 + 2, Math.min(x1 - 2, here.x + Math.cos(a) * r)), z: here.z + Math.sin(a) * r };
  }

  private go(goal: Point): void {
    if (this.d.opts.stationary) return;
    // far goals in legs of 40 m (a long search costs several ms; a leg well under one)
    const here = this.p.move;
    const far = dist2(here, goal);
    if (far > 40) {
      const k = 40 / far;
      const c = nearestFree(here.x + (goal.x - here.x) * k, here.z + (goal.z - here.z) * k, 6);
      if (c >= 0) goal = centreOf(c);
    }
    const path = this.d.path(this.p.move, goal);
    if (path === 'later') return;
    this.path = path ?? [];
    this.goal = path ? goal : null;
    if (!path) this.waitUntil = this.d.game.tick + TICK_HZ;
  }

  /** In a fight: pick the gun, take cover, alternate hiding and peeking, move on after a few peeks. */
  private planFight(seeTarget: boolean): void {
    const g = this.d.game;
    const t = this.target!;
    const d = dist2(this.p.move, t.move);
    this.weapon = d > B.sniperFrom ? 'sniper' : 'pistol';
    const w = this.p.weapons;
    const hurt = this.p.hp < B.retreatBelow;
    // reload in the open only when empty; behind cover when low
    this.reload = w.ammo[w.cur] === 0 || (!this.peeking && w.ammo[w.cur] < (w.cur === 'sniper' ? 2 : 5));
    if (this.d.opts.stationary) {
      this.cover = null;
      this.peeking = true;
      this.crouch = false;
      return;
    }

    if (!this.cover || this.peeks >= 3) {
      if (!this.path.length) {
        this.cover = this.findCover(t, hurt);
        this.peeks = 0;
        this.peeking = false;
        if (this.cover && dist2(this.p.move, this.cover.hide) > 1) this.go(this.cover.hide);
        this.phaseUntil = g.tick + this.between(B.hide) * TICK_HZ;
      }
    }
    if (this.path.length) {
      this.crouch = false;
      return;
    }
    if (!this.cover) {
      // nowhere to hide: stand and fight, side-stepping
      this.peeking = true;
      this.crouch = false;
      if (g.tick >= this.phaseUntil) {
        this.strafe = -this.strafe;
        this.phaseUntil = g.tick + this.between([1, 2]) * TICK_HZ;
      }
      return;
    }
    // hide, then peek
    if (g.tick >= this.phaseUntil) {
      this.peeking = !this.peeking && !(hurt && this.rand() < 0.5);
      if (this.peeking) {
        this.peeks++;
        const ex = this.explosiveBy(t);
        this.aimBarrel = ex !== null && this.rand() < B.shootExplosive ? ex : null;
      }
      this.phaseUntil = g.tick + this.between(this.peeking ? B.peek : hurt ? [3, 5] : B.hide) * TICK_HZ;
    }
    const spot = this.peeking ? this.cover.peek : this.cover.hide;
    if (dist2(this.p.move, spot) > 0.6) this.path = [spot];
    this.crouch = !this.peeking;
    if (!seeTarget && this.peeking && this.lastSeen) this.lookAt(this.lastSeen);
  }

  /**
   * A cover cell near the bot that hides a crouching body from the target, with a spot within a step
   * or two from which a standing body sees the target (to peek from). Hurt bots prefer cover away from
   * the target.
   */
  private findCover(t: Player, away: boolean): { hide: Point; peek: Point; low: boolean } | null {
    const here = this.p.move;
    const te = { x: t.move.x, y: t.move.y + eyeOf(t.move), z: t.move.z };
    const cand = coverNear(here.x, here.z, this.weapon === 'sniper' ? 20 : 14)
      .map(centreOf)
      .filter((c) => dist2(c, t.move) > 6 && !this.inFire(c))
      .sort((a, b) => this.coverScore(a, t, away) - this.coverScore(b, t, away))
      .slice(0, 16);
    for (const c of cand) {
      if (sightClear(te, { x: c.x, y: 1.15, z: c.z })) continue; // a crouching head shows
      const standSees = sightClear({ x: c.x, y: RULES.move.standEye, z: c.z }, { x: te.x, y: te.y - 0.4, z: te.z });
      if (standSees) return { hide: c, peek: c, low: true };
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]] as const) {
        const q = { x: c.x + dx, z: c.z + dz };
        if (!freeAt(q.x, q.z)) continue;
        if (sightClear({ x: q.x, y: RULES.move.standEye, z: q.z }, { x: te.x, y: te.y - 0.4, z: te.z })) return { hide: c, peek: q, low: false };
      }
    }
    return null;
  }

  /** An explosive still standing within 3 m of the player, if any. */
  private explosiveBy(t: Player): number | null {
    for (const ex of EXPLOSIVES) {
      if (!this.d.game.explosiveAlive(ex.id)) continue;
      if (Math.hypot(ex.x - t.move.x, ex.z - t.move.z) <= B.explosiveNear) return ex.id;
    }
    return null;
  }

  /** Inside a fire: the way out (a free spot beyond its edge, away from its centre), else null. */
  private fireExit(): Point | null {
    const m = this.p.move;
    for (const f of this.d.game.burns) {
      const d = Math.hypot(m.x - f.x, m.z - f.z);
      if (d > f.r + 0.5) continue;
      const ux = d > 0.1 ? (m.x - f.x) / d : 1;
      const uz = d > 0.1 ? (m.z - f.z) / d : 0;
      for (const extra of [2, 4, 6]) {
        const q = { x: f.x + ux * (f.r + extra), z: f.z + uz * (f.r + extra) };
        if (freeAt(q.x, q.z)) return q;
      }
    }
    return null;
  }

  private inFire(p: Point): boolean {
    return this.d.game.burns.some((f) => Math.hypot(p.x - f.x, p.z - f.z) <= f.r + 0.5);
  }

  private coverScore(c: Point, t: Player, away: boolean): number {
    const fromMe = dist2(c, this.p.move);
    const fromT = dist2(c, t.move);
    return fromMe + (away ? -fromT * 0.5 : 0);
  }

  private lookAt(p: Vec3): void {
    const e = this.eye();
    this.wantYaw = yawTo(p.x - e.x, p.z - e.z);
    this.wantPitch = Math.atan2(p.y + 1.2 - e.y, Math.hypot(p.x - e.x, p.z - e.z));
  }

  // ---- 60 Hz: steering, aiming and the trigger ------------------------------------------------

  private steer(): void {
    const g = this.d.game;
    const m = this.p.move;
    const t = this.target;
    const fighting = this.mode === 'engage' && t && t.phase === 'alive';
    const sees = fighting && g.tick - this.seenTick <= THINK_EVERY;

    // where to go
    let wx = 0;
    let wz = 0;
    while (this.path.length && dist2(m, this.path[0]!) < 0.5) this.path.shift();
    const next = this.path[0];
    if (next) {
      const dx = next.x - m.x;
      const dz = next.z - m.z;
      const l = Math.hypot(dx, dz) || 1;
      wx = dx / l;
      wz = dz / l;
    } else if (fighting && !this.cover && !this.d.opts.stationary) {
      // side-step across the line to the target
      const dx = t.move.x - m.x;
      const dz = t.move.z - m.z;
      const l = Math.hypot(dx, dz) || 1;
      wx = (-dz / l) * this.strafe;
      wz = (dx / l) * this.strafe;
      if (!freeAt(m.x + wx, m.z + wz)) this.strafe = -this.strafe;
    }
    if (this.d.opts.stationary) wx = wz = 0;

    // where to look: whoever just shot it from elsewhere, the target while fighting, else the way it walks
    const turning = !!this.turnTo && g.tick < this.turnTo.until;
    if (turning) {
      this.wantYaw = yawTo(this.turnTo!.at.x - m.x, this.turnTo!.at.z - m.z);
      this.wantPitch = 0;
    } else if (fighting && sees) this.lookAt(t.move);
    else if (fighting && this.lastSeen) this.lookAt(this.lastSeen);
    else if (next) {
      this.wantYaw = yawTo(wx, wz);
      this.wantPitch = 0;
    }
    const turn = B.turnRate * DT;
    this.yaw += Math.max(-turn, Math.min(turn, angleDiff(this.wantYaw, this.yaw)));
    this.pitch += Math.max(-turn, Math.min(turn, this.wantPitch - this.pitch));

    const b = basis(this.yaw);
    const mz = wx * b.fx + wz * b.fz;
    const mx = wx * b.rx + wz * b.rz;
    const rushing = !!next && (this.mode === 'engage' || this.mode === 'alert') && mz > 0.8;
    const w = this.p.weapons;
    const wantScope = !!fighting && this.weapon === 'sniper' && this.peeking && !next && w.cur === 'sniper' && w.reload <= 0;
    if (wantScope) {
      if (this.scopedSince < 0) this.scopedSince = g.tick;
    } else this.scopedSince = -1;

    const inp: PlayerInput = {
      seq: ++this.seq,
      mx: next || (fighting && !this.cover) ? mx : 0,
      mz: next || (fighting && !this.cover) ? mz : 0,
      yaw: this.yaw,
      pitch: this.pitch,
      jump: false,
      crouch: this.crouch && !next,
      sprint: rushing,
      scope: wantScope,
      breath: false,
      reload: this.reload,
      weapon: w.cur !== this.weapon ? this.weapon : undefined,
    };
    if (fighting && sees && !turning && this.mayFire(wantScope)) this.fire(inp, t);
    if (inp.seq <= this.p.lastSeq) inp.seq = this.seq = this.p.lastSeq + 1;
    this.d.game.queueInput(this.p, inp);
  }

  private mayFire(scoped: boolean): boolean {
    const g = this.d.game;
    const w = this.p.weapons;
    if (g.tick < this.reactUntil || g.tick < this.nextShot || !this.peeking) return false;
    if (w.cur !== this.weapon || w.cooldown > 0 || w.reload > 0 || w.switching > 0 || w.ammo[w.cur] === 0) return false;
    if (Math.abs(angleDiff(this.wantYaw, this.yaw)) > 4 * deg) return false;
    if (w.cur === 'sniper') return scoped && this.scopedSince >= 0 && (g.tick - this.scopedSince) / TICK_HZ >= B.scopeBeforeFire;
    return true;
  }

  /** Aims at the target's chest with a human error, leads and lifts sniper shots, and fires. */
  private fire(inp: PlayerInput, t: Player): void {
    const g = this.d.game;
    const e = this.eye();
    const barrel = this.aimBarrel !== null && this.d.game.explosiveAlive(this.aimBarrel) ? EXPLOSIVES[this.aimBarrel]! : null;
    const chest = barrel ? { x: barrel.x, y: barrel.y, z: barrel.z } : { x: t.move.x, y: t.move.y + (t.move.crouch ? 0.75 : 1.2), z: t.move.z };
    let aim = { ...chest };
    const d = Math.hypot(chest.x - e.x, chest.y - e.y, chest.z - e.z);
    if (this.weapon === 'sniper' && !barrel) {
      // lead and drop from an estimated distance (±15 %)
      const est = d * (1 + (this.rand() * 2 - 1) * B.rangeError);
      const tof = est / RULES.weapons.sniper.muzzleSpeed;
      aim = { x: aim.x + t.move.vx * tof, y: aim.y + t.move.vy * tof + 0.5 * RULES.weapons.sniper.gravity * tof * tof, z: aim.z + t.move.vz * tof };
    }
    // error: normal; the base part narrows shot after shot (down to a floor), the part for a target
    // moving across the line of fire does not
    const ux = (chest.x - e.x) / (d || 1);
    const uz = (chest.z - e.z) / (d || 1);
    const along = t.move.vx * ux + t.move.vz * uz;
    const sideways = barrel ? 0 : Math.hypot(t.move.vx - along * ux, t.move.vz - along * uz);
    const k = this.weapon === 'sniper' ? B.scopedAim : 1;
    if (!this.streak || dist2(this.streak.from, t.move) > B.aim.resetMove) this.streak = { n: 0, from: { x: t.move.x, z: t.move.z } };
    // (the scope steadies the base part only: tracking a runner through it is no easier)
    const sd = Math.max(B.aim.min, B.aim.base * B.aim.shrink ** this.streak.n) * k + B.aim.perSpeed * sideways;
    this.streak.n++;
    const [n1, n2] = this.normal2();
    const yaw = yawTo(aim.x - e.x, aim.z - e.z) + n1 * sd * deg;
    const pitch = Math.atan2(aim.y - e.y, Math.hypot(aim.x - e.x, aim.z - e.z)) + n2 * sd * deg * 0.8;
    // the body turns to the shot, then the gun's own spread applies (as for a player)
    this.yaw = yaw;
    this.pitch = pitch;
    inp.yaw = yaw;
    inp.pitch = pitch;
    const m = this.p.move;
    const spread = spreadOf(this.p.weapons, {
      moving: Math.hypot(m.vx, m.vz) > 0.5,
      sprint: isSprinting(m, inp.sprint && inp.mz > 0 && !inp.scope),
      air: !m.ground,
      crouch: m.crouch,
      scoped: inp.scope,
    });
    const dir = spreadDir(lookDir(yaw, pitch), spread, this.rand(), this.rand());
    inp.fire = { ...dir, rt: g.tick };
    inp.crouch = false;
    this.stats.shots++;
    this.nextShot = g.tick + (this.weapon === 'pistol' ? this.between(B.pistolPace) : RULES.weapons.sniper.interval + 0.2) * TICK_HZ;
  }

  /** Two independent standard normal numbers (Box–Muller). */
  private normal2(): [number, number] {
    const u = Math.max(1e-9, this.rand());
    const v = this.rand();
    const r = Math.sqrt(-2 * Math.log(u));
    return [r * Math.cos(2 * Math.PI * v), r * Math.sin(2 * Math.PI * v)];
  }
}
